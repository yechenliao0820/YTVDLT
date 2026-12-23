/**
 * D-319 · 有效运行时状态（`apps/desktop/src/main/runtime-state.ts`）。
 *
 * 这一层存在的唯一理由：包内 `runtime-manifest.json` 是打包时冻结的，而应用内
 * 组件更新（D-94）会合法地换掉 `yt-dlp.exe`。没有状态文件时，启动自检（D-169）
 * 会把每一次合法更新都判成 `HASH_MISMATCH`，用户每次启动都看到「runtime
 * incomplete」，直到重装。
 *
 * 因此这里钉死三件事：
 *   1. 覆盖只作用于**清单已经描述的文件**，不能新增必需项、不能改 required/group
 *      —— 状态文件不能把「真的缺件」洗成通过；
 *   2. 状态文件缺失/损坏/版本不符/条目畸形，一律退化为「只用包内清单」（fail closed）；
 *   3. 写入是原子且尽力而为的：写不进去不能让已经装好的引擎变成一次失败的更新。
 *
 * Levels: pure-function pins + in-memory `checkRuntime()` wiring (L0).
 */
import { describe, it, expect } from 'vitest';
import { checkRuntime } from '@ytvdlt/core';
import type { CorePorts, RuntimeItem, RuntimeManifest } from '@ytvdlt/shared';
import {
  RUNTIME_STATE_SCHEMA_VERSION,
  applyRuntimeState,
  arbitrateRuntimeState,
  isPortableRuntime,
  readRuntimeState,
  recordRuntimeState,
  resolveEffectiveManifest,
  type RuntimeStateEntry,
  type RuntimeStateFile,
  type RuntimeStateIo,
} from '../../apps/desktop/src/main/runtime-state.js';
import { createInMemoryPorts, sha256Of } from './helpers/in-memory-ports.js';

// ---------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------

const RUNTIME = 'C:/runtime';
const BUNDLED = 'bundled-2026.10.26';
const UPDATED = 'updated-2026.11.23';

function item(path: string, content: string, extra: Partial<RuntimeItem> = {}): RuntimeItem {
  return {
    path,
    sha256: sha256Of(content),
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    version: '2026.10.26',
    sourceUrl: 'https://example.org/asset',
    releaseTag: '2026.10.26',
    license: 'Unlicense',
    required: true,
    kind: 'ytdlp',
    group: 'ytdlp',
    ...extra,
  };
}

/** Core validates `items.length >= 4`, so the fixture carries one item per group. */
function manifest(): RuntimeManifest {
  return {
    schemaVersion: 1,
    platform: 'win-x64',
    generatedAt: '2026-10-26T00:00:00.000Z',
    toolVersions: { node: 'v24.22.2', npm: '10.9.9', pnpm: '9.15.9' },
    items: [
      item('yt-dlp.exe', BUNDLED),
      item('node.exe', 'node-binary', { kind: 'node', group: 'node' }),
      item('ffmpeg/ffmpeg.exe', 'ffmpeg-binary', { kind: 'ffmpeg', group: 'ffmpeg' }),
      item('ffmpeg/ffprobe.exe', 'ffprobe-binary', { kind: 'ffprobe', group: 'ffmpeg' }),
    ],
  };
}

function entry(content: string, version = '2026.11.23'): RuntimeStateEntry {
  return {
    sha256: sha256Of(content),
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    version,
    source: 'component-update',
    updatedAt: '2026-12-04T00:00:00.000Z',
  };
}

function stateWith(path: string, value: RuntimeStateEntry): RuntimeStateFile {
  return { schemaVersion: RUNTIME_STATE_SCHEMA_VERSION, entries: { [path]: value } };
}

/** Map-backed IO; `failWrite` simulates a read-only / full disk. */
function fakeIo(seed: Record<string, string> = {}, failWrite = false): {
  io: RuntimeStateIo;
  files: Map<string, string>;
} {
  const files = new Map(Object.entries(seed));
  return {
    files,
    io: {
      async readText(path) {
        const text = files.get(path);
        if (text === undefined) throw new Error(`ENOENT: ${path}`);
        return text;
      },
      async writeTextAtomic(path, text) {
        if (failWrite) throw new Error('EACCES: read-only');
        files.set(path, text);
      },
    },
  };
}

describe('D-319 · applyRuntimeState', () => {
  it('replaces sha256 / sizeBytes / version for a path the manifest describes', () => {
    const applied = applyRuntimeState(manifest(), stateWith('yt-dlp.exe', entry(UPDATED)));
    const first = applied.items[0];
    expect(first?.sha256).toBe(sha256Of(UPDATED));
    expect(first?.sizeBytes).toBe(Buffer.byteLength(UPDATED, 'utf8'));
    expect(first?.version).toBe('2026.11.23');
  });

  it('never adds files, never changes required / group, never drops entries', () => {
    const applied = applyRuntimeState(manifest(), stateWith('evil.exe', entry('x')));
    expect(applied.items).toHaveLength(4);
    expect(applied.items.map((i) => i.path)).not.toContain('evil.exe');
    expect(applied.items[0]?.required).toBe(true);
    expect(applied.items[0]?.group).toBe('ytdlp');
    // Required-ness is the manifest's business: a state file cannot turn an
    // optional component into a required one (or vice versa).
    expect(applied.items.map((i) => i.required)).toEqual([true, true, true, true]);
  });

  it('returns the very same manifest object when nothing matches', () => {
    const base = manifest();
    expect(applyRuntimeState(base, { schemaVersion: 1, entries: {} })).toBe(base);
    expect(applyRuntimeState(base, stateWith('other.exe', entry(UPDATED)))).toBe(base);
  });

  it('keeps the manifest version when the recorded version is empty', () => {
    const applied = applyRuntimeState(manifest(), stateWith('yt-dlp.exe', entry(UPDATED, '')));
    expect(applied.items[0]?.version).toBe('2026.10.26');
    expect(applied.items[0]?.sha256).toBe(sha256Of(UPDATED));
  });
});

describe('D-319 · readRuntimeState', () => {
  const PATH = 'C:/data/runtime-state.json';

  it('reads a well-formed file', async () => {
    const { io } = fakeIo({
      [PATH]: JSON.stringify(stateWith('yt-dlp.exe', entry(UPDATED))),
    });
    const state = await readRuntimeState(io, PATH);
    expect(state.entries['yt-dlp.exe']?.sha256).toBe(sha256Of(UPDATED));
  });

  it('degrades to empty on a missing file, corrupt JSON, or a foreign schema', async () => {
    for (const seed of [
      {},
      { [PATH]: '{not json' },
      { [PATH]: JSON.stringify({ schemaVersion: 99, entries: { 'yt-dlp.exe': entry(UPDATED) } }) },
    ]) {
      const { io } = fakeIo(seed);
      const state = await readRuntimeState(io, PATH);
      expect(state.entries).toEqual({});
    }
  });

  it('drops ill-formed entries instead of trusting them', async () => {
    const { io } = fakeIo({
      [PATH]: JSON.stringify({
        schemaVersion: 1,
        entries: {
          'yt-dlp.exe': { sha256: 'NOT-HEX', sizeBytes: 1, version: 'x', source: 's', updatedAt: 't' },
          'node.exe': entry(UPDATED),
        },
      }),
    });
    const state = await readRuntimeState(io, PATH);
    expect(state.entries['yt-dlp.exe']).toBeUndefined();
    expect(state.entries['node.exe']?.sha256).toBe(sha256Of(UPDATED));
  });
});

describe('D-319 · recordRuntimeState', () => {
  const PATH = 'C:/data/runtime-state.json';

  it('merges into an existing file rather than replacing it wholesale', async () => {
    const { io, files } = fakeIo({
      [PATH]: JSON.stringify(stateWith('node.exe', entry('node-binary', 'v24.22.2'))),
    });
    const ok = await recordRuntimeState(io, PATH, 'yt-dlp.exe', entry(UPDATED));
    expect(ok).toBe(true);
    const written = JSON.parse(files.get(PATH) ?? '{}') as RuntimeStateFile;
    expect(Object.keys(written.entries).sort()).toEqual(['node.exe', 'yt-dlp.exe']);
    expect(written.entries['yt-dlp.exe']?.version).toBe('2026.11.23');
  });

  it('a read-only target returns false and never throws (update stays successful)', async () => {
    const { io } = fakeIo({}, true);
    await expect(recordRuntimeState(io, PATH, 'yt-dlp.exe', entry(UPDATED))).resolves.toBe(false);
  });
});

// ---------------------------------------------------------------------------
// wired into Core checkRuntime() — the exact shape checkRuntimeForApp() uses
// ---------------------------------------------------------------------------

function seededPorts(content: string) {
  const { ports, state } = createInMemoryPorts();
  state.files.set(`${RUNTIME}/yt-dlp.exe`, content);
  state.files.set(`${RUNTIME}/node.exe`, 'node-binary');
  state.files.set(`${RUNTIME}/ffmpeg/ffmpeg.exe`, 'ffmpeg-binary');
  state.files.set(`${RUNTIME}/ffmpeg/ffprobe.exe`, 'ffprobe-binary');
  state.spawnResults.set('yt-dlp.exe', {
    exitCode: 0, stdout: '2026.11.23\n', stderr: '', timedOut: false,
  });
  state.spawnResults.set('node.exe', { exitCode: 0, stdout: 'v24.22.2\n', stderr: '', timedOut: false });
  state.spawnResults.set('ffmpeg.exe', { exitCode: 0, stdout: 'ffmpeg version n9.1\n', stderr: '', timedOut: false });
  return { ports, state };
}

describe('D-333 · isPortableRuntime', () => {
  it('只认 electron-builder 为 portable 目标注入的 PORTABLE_EXECUTABLE_DIR', () => {
    expect(isPortableRuntime({})).toBe(false);
    expect(isPortableRuntime({ PORTABLE_EXECUTABLE_DIR: '   ' })).toBe(false);
    expect(isPortableRuntime({ PORTABLE_EXECUTABLE_FILE: 'D:/YTVDLT-Portable.exe' })).toBe(false);
    expect(isPortableRuntime({ PORTABLE_EXECUTABLE_DIR: 'D:/Tools/YTVDLT' })).toBe(true);
  });
});

describe('D-332 · arbitrateRuntimeState（包内清单优先）', () => {
  it('盘上文件仍是随包那份 → 旧 state 条目被忽略，原清单原样返回', async () => {
    const base = manifest();
    const applied = await arbitrateRuntimeState(
      base, stateWith('yt-dlp.exe', entry(UPDATED)),
      async (candidate) => candidate.path === 'yt-dlp.exe',
    );
    expect(applied).toBe(base);
    expect(applied.items[0]?.sha256).toBe(sha256Of(BUNDLED));
  });

  it('盘上文件已被合法替换 → state 条目照旧生效', async () => {
    const applied = await arbitrateRuntimeState(
      manifest(), stateWith('yt-dlp.exe', entry(UPDATED)), async () => false,
    );
    expect(applied.items[0]?.sha256).toBe(sha256Of(UPDATED));
    expect(applied.items[0]?.version).toBe('2026.11.23');
  });

  it('仍然不能新增路径、不能改 required / group', async () => {
    const base = manifest();
    const applied = await arbitrateRuntimeState(
      base, stateWith('evil.exe', entry(UPDATED)), async () => false,
    );
    expect(applied).toBe(base);
  });

  it('没有 state 条目时不探测任何文件', async () => {
    let probed = 0;
    const base = manifest();
    const applied = await arbitrateRuntimeState(
      base,
      { schemaVersion: RUNTIME_STATE_SCHEMA_VERSION, entries: {} },
      async () => { probed += 1; return false; },
    );
    expect(applied).toBe(base);
    expect(probed).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// D-332 · 启动自检的真实接线：resolveEffectiveManifest() → checkRuntime()
// ---------------------------------------------------------------------------

const MANIFEST_PATH = `${RUNTIME}/runtime-manifest.json`;
const STATE_PATH = 'C:/data/runtime-state.json';

/** 清单里的 yt-dlp 条目换成给定内容（其余三个组保持不变）。 */
function manifestWith(ytdlpContent: string): RuntimeManifest {
  const base = manifest();
  base.items[0] = item('yt-dlp.exe', ytdlpContent);
  return base;
}

/** 盘上放 `disk`，清单写 `bundle`，state 记 `recorded`（null = 没有 state 文件）。 */
async function effectiveFor(
  disk: string, bundle: string, recorded: RuntimeStateEntry | null,
): Promise<{ ports: CorePorts; effective: RuntimeManifest }> {
  const { ports, state } = seededPorts(disk);
  state.files.set(MANIFEST_PATH, JSON.stringify(manifestWith(bundle)));
  const io = fakeIo(recorded === null
    ? {}
    : { [STATE_PATH]: JSON.stringify(stateWith('yt-dlp.exe', recorded)) }).io;
  const effective = await resolveEffectiveManifest(ports, RUNTIME, MANIFEST_PATH, STATE_PATH, io);
  if (effective === undefined) throw new Error('statePath was provided, a manifest is expected');
  return { ports, effective };
}

describe('D-332 · resolveEffectiveManifest 接进 checkRuntime()', () => {
  it('升级后（bundle H3 / 文件 H3 / state H2）不再误报 HASH_MISMATCH', async () => {
    const NEW_BUNDLE = 'bundled-2026.12.01';
    const { ports, effective } = await effectiveFor(NEW_BUNDLE, NEW_BUNDLE, entry(UPDATED));
    const report = await checkRuntime(ports, effective);
    expect(report.items[0]?.status).toBe('OK');
    expect(report.allRequiredOk).toBe(true);
  });

  it('合法更新（bundle H1 / 文件 H2 / state H2）仍然通过', async () => {
    const { ports, effective } = await effectiveFor(UPDATED, BUNDLED, entry(UPDATED));
    const report = await checkRuntime(ports, effective);
    expect(report.items[0]?.status).toBe('OK');
    expect(report.allRequiredOk).toBe(true);
  });

  it('被篡改的文件仍然判 HASH_MISMATCH（state 洗不白）', async () => {
    const { ports, effective } = await effectiveFor('half-written-truncated', BUNDLED, entry(UPDATED));
    const report = await checkRuntime(ports, effective);
    expect(report.items[0]?.status).toBe('HASH_MISMATCH');
    expect(report.allRequiredOk).toBe(false);
  });

  it('state 文件缺失 → 只用包内清单（pre-D-319 行为）', async () => {
    const { ports, effective } = await effectiveFor(BUNDLED, BUNDLED, null);
    const report = await checkRuntime(ports, effective);
    expect(report.allRequiredOk).toBe(true);
  });
});

describe('D-319 · wired into checkRuntime()', () => {
  it('a legally updated binary passes the check once its state entry exists', async () => {
    const { ports } = seededPorts(UPDATED);
    const report = await checkRuntime(ports, applyRuntimeState(manifest(), stateWith('yt-dlp.exe', entry(UPDATED))));
    expect(report.allRequiredOk).toBe(true);
    expect(report.items[0]?.status).toBe('OK');
    expect(report.items[0]?.version).toBe('2026.11.23');
  });

  it('without the state entry the same binary is reported as HASH_MISMATCH (the D-319 bug)', async () => {
    const { ports } = seededPorts(UPDATED);
    const report = await checkRuntime(ports, manifest());
    expect(report.allRequiredOk).toBe(false);
    expect(report.items[0]?.status).toBe('HASH_MISMATCH');
  });

  it('a state entry cannot resurrect a missing file', async () => {
    const { ports } = createInMemoryPorts();
    const report = await checkRuntime(ports, applyRuntimeState(manifest(), stateWith('yt-dlp.exe', entry(UPDATED))));
    expect(report.allRequiredOk).toBe(false);
    expect(report.items[0]?.status).toBe('MISSING');
  });

  it('a tampered binary still fails even when a state entry exists', async () => {
    const { ports } = seededPorts('half-written-truncated');
    const report = await checkRuntime(ports, applyRuntimeState(manifest(), stateWith('yt-dlp.exe', entry(UPDATED))));
    expect(report.allRequiredOk).toBe(false);
    expect(report.items[0]?.status).toBe('HASH_MISMATCH');
  });
});

describe('D-366 · D-332 arbitration requires a strictly newer state version', () => {
  it('equal/older/unparsable state versions never override the bundled manifest', async () => {
    for (const version of ['2026.10.26', '2026.9.30', 'nightly', '']) {
      const base = manifest();
      const applied = await arbitrateRuntimeState(
        base,
        stateWith('yt-dlp.exe', entry(UPDATED, version)),
        async () => false,
      );
      expect(applied).toBe(base);
      expect(applied.items[0]?.version).toBe('2026.10.26');
      expect(applied.items[0]?.sha256).toBe(sha256Of(BUNDLED));
    }
  });

  it('a strictly newer state version still wins when the bundled file does not match', async () => {
    const applied = await arbitrateRuntimeState(
      manifest(),
      stateWith('yt-dlp.exe', entry(UPDATED, '2026.11.23')),
      async () => false,
    );
    expect(applied.items[0]?.version).toBe('2026.11.23');
    expect(applied.items[0]?.sha256).toBe(sha256Of(UPDATED));
  });
});

describe('D-369 · an empty recorded version is never trusted or written', () => {
  const PATH = 'C:/data/runtime-state.json';

  it('readRuntimeState drops entries whose version is empty or blank', async () => {
    const { io } = fakeIo({
      [PATH]: JSON.stringify({
        schemaVersion: 1,
        entries: {
          'yt-dlp.exe': { ...entry(UPDATED), version: '' },
          'node.exe': { ...entry(UPDATED), version: '   ' },
        },
      }),
    });
    const state = await readRuntimeState(io, PATH);
    expect(state.entries).toEqual({});
  });

  it('recordRuntimeState refuses an empty version and leaves the existing file untouched', async () => {
    const before = JSON.stringify(stateWith('yt-dlp.exe', entry(UPDATED, '2026.11.23')));
    const { io, files } = fakeIo({ [PATH]: before });
    await expect(recordRuntimeState(io, PATH, 'yt-dlp.exe', entry(UPDATED, ''))).resolves.toBe(false);
    await expect(recordRuntimeState(io, PATH, 'yt-dlp.exe', entry(UPDATED, '   '))).resolves.toBe(false);
    expect(files.get(PATH)).toBe(before);
  });
});
