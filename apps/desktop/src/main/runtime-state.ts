/**
 * runtime-state.ts — 有效运行时状态（D-319）。
 *
 * 为什么存在：应用内组件更新（D-94）会把 `<runtime>/yt-dlp.exe` 换成一个更新
 * 的版本，但包内的 `runtime-manifest.json` 是**打包时冻结**的，更新器不能安全
 * 改写只读安装目录里的它（`C:\Program Files` 下直接 EPERM）。结果是启动自检
 * （D-169）拿旧哈希比对新文件，判定 `HASH_MISMATCH`，此后每次启动都弹
 * 「runtime incomplete · yt-dlp.exe」，直到用户重装——而下载功能其实是好的。
 *
 * 这里记录「这台机器上，这个文件现在应当是什么哈希」。只记录**经过校验的安装
 * 事实**：条目只在组件更新真正成功之后写入（上游 `SHA2-256SUMS` 校验通过 +
 * 换件后复验通过），不接受渲染层输入，也不存在「用户手填期望哈希」的通道。
 *
 * 信任边界（与包内清单同级，未变化）：两者都是当前用户可写的未签名 JSON。
 * 能改这里的人同样能改包内清单，所以「以本文件为准」不引入新的攻击面；它只把
 * 「合法更新」与「意外损坏／被替换」区分开——后者哈希仍对不上，照样报错。
 *
 * 放在 dataDir（可写性已探测）而不是 runtime 目录：便携安装 dataDir 就是 exe
 * 同级目录，机器级安装在 `%APPDATA%\YTVDLT`，两种情况都可写。
 */
import { promises as fs } from 'node:fs';
import { validateManifest } from '@ytvdlt/core';
import type { RuntimeItem, RuntimeManifest } from '@ytvdlt/shared';
import { isStrictlyNewerVersion } from './runtime-overrides.js';

export const RUNTIME_STATE_FILENAME = 'runtime-state.json';
export const RUNTIME_STATE_SCHEMA_VERSION = 1;

/**
 * D-333: 便携版（electron-builder `portable` 目标）从临时解包目录运行，
 * `process.resourcesPath` 指向那个目录，退出即被清空——写进去的新引擎活不过一次重启，
 * 下一轮启动还会把旧 state 当成「当前事实」。只认 electron-builder 为 portable 注入的
 * `PORTABLE_EXECUTABLE_DIR`，不靠路径形状猜。
 */
export function isPortableRuntime(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const dir = env['PORTABLE_EXECUTABLE_DIR'];
  return typeof dir === 'string' && dir.trim() !== '';
}

/** One verified in-place replacement of a bundled runtime file. */
export interface RuntimeStateEntry {
  /** Lowercase hex SHA-256 of the file the update installed and then re-verified. */
  readonly sha256: string;
  readonly sizeBytes: number;
  /** Version the component self-reported after the swap (`--version`). */
  readonly version: string;
  /** Where it came from: `component-update` today; kept open for repair tools. */
  readonly source: string;
  /** ISO timestamp of the successful install. */
  readonly updatedAt: string;
}

export interface RuntimeStateFile {
  readonly schemaVersion: number;
  /** Keyed by manifest path (`yt-dlp.exe`), POSIX-style, as the manifest spells it. */
  readonly entries: Record<string, RuntimeStateEntry>;
}

export interface RuntimeStateIo {
  readText(path: string): Promise<string>;
  /** Must be atomic (tmp + rename): a torn write may never look like a verdict. */
  writeTextAtomic(path: string, text: string): Promise<void>;
}

export const nodeRuntimeStateIo: RuntimeStateIo = {
  readText: (path: string) => fs.readFile(path, 'utf8'),
  async writeTextAtomic(path: string, text: string): Promise<void> {
    const tmp = `${path}.tmp`;
    const handle = await fs.open(tmp, 'w');
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, path);
  },
};

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function emptyState(): RuntimeStateFile {
  return { schemaVersion: RUNTIME_STATE_SCHEMA_VERSION, entries: {} };
}

function validEntry(value: unknown): value is RuntimeStateEntry {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate['sha256'] === 'string' && SHA256_PATTERN.test(candidate['sha256'])
    && typeof candidate['sizeBytes'] === 'number' && Number.isFinite(candidate['sizeBytes'])
    && candidate['sizeBytes'] > 0
    && typeof candidate['version'] === 'string'
    && candidate['version'].trim() !== ''
    && typeof candidate['source'] === 'string'
    && typeof candidate['updatedAt'] === 'string';
}

/**
 * Read the state file. Missing / unreadable / corrupt / wrong schema all degrade
 * to "no overrides" — the check then behaves exactly as it did before D-319
 * (bundled manifest only, fail closed).
 */
export async function readRuntimeState(
  io: RuntimeStateIo,
  path: string,
): Promise<RuntimeStateFile> {
  try {
    const parsed = JSON.parse(await io.readText(path)) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return emptyState();
    if ((parsed as { schemaVersion?: unknown }).schemaVersion !== RUNTIME_STATE_SCHEMA_VERSION) {
      return emptyState();
    }
    const raw = (parsed as { entries?: unknown }).entries;
    if (typeof raw !== 'object' || raw === null) return emptyState();
    const entries: Record<string, RuntimeStateEntry> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (validEntry(value)) entries[key] = value;
    }
    return { schemaVersion: RUNTIME_STATE_SCHEMA_VERSION, entries };
  } catch {
    return emptyState();
  }
}

/**
 * Overlay verified replacements onto the bundled manifest. Pure.
 *
 * Only `sha256` / `sizeBytes` / `version` are overridden, and only for paths the
 * manifest already describes — the state file can never ADD a required file, nor
 * change `required` / `group`, so it cannot silence a genuinely missing binary.
 */
export function applyRuntimeState(
  manifest: RuntimeManifest,
  state: RuntimeStateFile,
): RuntimeManifest {
  const overrides = state.entries;
  if (Object.keys(overrides).length === 0) return manifest;
  let changed = false;
  const items = manifest.items.map((item) => {
    const entry = overrides[item.path];
    if (entry === undefined) return item;
    if (entry.sha256 === item.sha256 && entry.sizeBytes === item.sizeBytes) return item;
    changed = true;
    return {
      ...item,
      sha256: entry.sha256,
      sizeBytes: entry.sizeBytes,
      version: entry.version === '' ? item.version : entry.version,
    };
  });
  return changed ? { ...manifest, items } : manifest;
}

/**
 * D-332: 仲裁——包内清单是基线真相，state 只在「盘上文件已经不是随包那份」时生效。
 *
 * 升级 / 修复安装 / 便携版重新解包之后，随包文件与清单一起换成新版，而 dataDir 里的
 * 旧 state 仍记着上一版引擎的哈希；无条件下压（D-319 的原始实现）会让健康文件在每次
 * 启动被判 `HASH_MISMATCH`，且引擎更新器发现文件已是最新时不会重写 state，UI 无法自愈。
 * 反过来，被合法替换过的文件仍然认 state；被篡改的文件两头都对不上，照旧报错——
 * fail closed 不变，state 依旧不能新增条目、不能改 required / group。
 *
 * D-366: 合法替换还要求 state 版本**严格大于**包内清单的同项版本（逐段数字，
 * 不可解析保守回退 bundle）。升级后的新 bundle 若同版/更新，旧 state 不再压过它；
 * 只有版本确实更新的 override 仍生效。
 */
export async function arbitrateRuntimeState(
  manifest: RuntimeManifest,
  state: RuntimeStateFile,
  matchesBundled: (item: RuntimeItem) => Promise<boolean>,
): Promise<RuntimeManifest> {
  if (Object.keys(state.entries).length === 0) return manifest;
  const entries: Record<string, RuntimeStateEntry> = {};
  for (const item of manifest.items) {
    const entry = state.entries[item.path];
    if (entry === undefined) continue;
    if (!isStrictlyNewerVersion(entry.version, item.version)) continue;
    if (await matchesBundled(item)) continue;
    entries[item.path] = entry;
  }
  return applyRuntimeState(manifest, { schemaVersion: state.schemaVersion, entries });
}

/**
 * D-332: 必须与 Core 的 `joinRuntime()` 同规则——仲裁探测 stat 的路径与自检最终
 * stat 的路径必须是同一个字符串，否则会看错文件（runtimeDir 用哪种分隔符由上层决定）。
 */
function joinRuntime(runtimeDir: string, relative: string): string {
  const separator = runtimeDir.includes('\\') ? '\\' : '/';
  const clean = relative.replace(/^\/+/, '').replace(/\//g, separator);
  const root = runtimeDir.replace(/[\\/]+$/, '');
  return clean.length === 0 ? root : `${root}${separator}${clean}`;
}

/** The ports slice the arbitration probe needs — structural, so in-memory fakes satisfy it. */
export interface RuntimeManifestProbePorts {
  readonly fs: {
    readText(path: string): Promise<string>;
    stat(path: string): Promise<{ sizeBytes: number; isFile: boolean }>;
  };
  readonly hash: { sha256File(path: string): Promise<string> };
}

/**
 * D-319 / D-332: 启动自检实际比对的那份清单。`statePath` 缺席 = 只用包内清单
 * （pre-D-319 行为）；state 读不出来不是错误，退回包内清单即可保持 fail closed。
 * `io` 是测试缝，生产用 `nodeRuntimeStateIo`。
 */
export async function resolveEffectiveManifest(
  ports: RuntimeManifestProbePorts,
  runtimeDir: string,
  manifestPath: string,
  statePath: string | undefined,
  io: RuntimeStateIo = nodeRuntimeStateIo,
): Promise<RuntimeManifest | undefined> {
  if (statePath === undefined) return undefined;
  const base = validateManifest(await ports.fs.readText(manifestPath));
  const state = await readRuntimeState(io, statePath);
  return arbitrateRuntimeState(base, state, async (item) => {
    const absolute = joinRuntime(runtimeDir, item.path);
    try {
      const stat = await ports.fs.stat(absolute);
      if (!stat.isFile || stat.sizeBytes !== item.sizeBytes) return false;
      return (await ports.hash.sha256File(absolute)) === item.sha256;
    } catch {
      return false;
    }
  });
}

/**
 * Record one successful in-place install. Best effort: a read-only or full disk
 * must never turn a working engine into a failed update — the caller logs the
 * false return and the next start simply keeps reporting the bundled truth.
 *
 * D-369: an entry with an empty/blank `version` is never written — it could
 * never activate an override (`version-unparsable` in the strictly-newer gate)
 * and used to overwrite a good entry when the post-swap `--version` probe
 * failed transiently. Returns false so the caller logs the bookkeeping miss.
 */
export async function recordRuntimeState(
  io: RuntimeStateIo,
  path: string,
  fileName: string,
  entry: RuntimeStateEntry,
): Promise<boolean> {
  if (typeof entry.version !== 'string' || entry.version.trim() === '') return false;
  try {
    const current = await readRuntimeState(io, path);
    const next: RuntimeStateFile = {
      schemaVersion: RUNTIME_STATE_SCHEMA_VERSION,
      entries: { ...current.entries, [fileName]: entry },
    };
    await io.writeTextAtomic(path, JSON.stringify(next, null, 2));
    return true;
  } catch {
    return false;
  }
}
