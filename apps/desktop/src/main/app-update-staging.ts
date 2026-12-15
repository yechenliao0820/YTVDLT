/**
 * D-355 · external staging for the verified app installer.
 *
 * The old flow launched the installer straight out of `<dataDir>/updates`.
 * In portable mode that directory is `$INSTDIR\updates`, so the NEXT
 * installer's call to the PREVIOUS uninstaller (electron-builder's stock
 * `_CHECK_APP_RUNNING` matches processes by `$INSTDIR` path prefix) counted
 * the package itself as a running app and terminated it — the update
 * vanished a second after launch, and moving the same exe to the Desktop
 * made it install. Keeping the package out of the install tree is therefore
 * a cross-version compatibility requirement, not an optimisation.
 *
 * This module copies the verified installer into a fresh, validated
 * external staging directory (a real byte copy, never a rename / hardlink),
 * re-verifies the copy (size, PE, SHA-256, file identity, real path), and
 * records a pending marker so a successful next launch can clean it up.
 *
 * Fail-closed rules:
 *   - Windows path comparisons are case-insensitive, separator-bounded and
 *     resolved (`..`, trailing separators, short/long prefix) before use;
 *   - a staging root is accepted only when BOTH its lexical path and its
 *     `realpath` are outside the `realpath` of the install directory
 *     (catches junctions / reparse points pointing back inside);
 *   - copy failures try the next whitelisted temp root; verification
 *     failures abort the install immediately; no safe root = no install;
 *   - the original file is never moved or deleted here.
 */
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, win32 } from 'node:path';
import { isNewerVersion } from '@ytvdlt/core';

export const STAGING_ROOT_NAME = 'YTVDLT-update';
export const STAGED_MARKER_FILE = 'pending-staged-install.json';

/** Same installer-name whitelist as the cleanup marker (D-289/D-355). */
const INSTALLER_NAME = /^YTVDLT[ .-]Setup(?:[ .-][A-Za-z0-9._-]+)?\.exe$/i;
const UUID_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stripLongPrefix(value: string): string {
  if (value.startsWith('\\\\?\\UNC\\')) return `\\\\${value.slice(8)}`;
  if (value.startsWith('\\\\?\\')) return value.slice(4);
  return value;
}

/** Comparison key: absolute win32 path, long prefix removed, lowercase, no trailing `\`. */
export function canonicalWindowsPath(value: string): string {
  const resolved = win32.resolve(stripLongPrefix(value.trim()));
  if (/^[a-z]:\\?$/i.test(resolved)) return `${resolved.slice(0, 2).toLowerCase()}\\`;
  return resolved.replace(/\\+$/, '').toLowerCase();
}

/** True when `child` is `parent` itself or somewhere underneath it. */
export function isPathInsideDir(parent: string, child: string): boolean {
  const p = canonicalWindowsPath(parent);
  const c = canonicalWindowsPath(child);
  if (p === c) return true;
  const prefix = p.endsWith('\\') ? p : `${p}\\`;
  return c.startsWith(prefix);
}

/** Candidate `…\YTVDLT-update` roots, most-preferred first. */
export function defaultTempRoots(): readonly string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const add = (base: string | undefined): void => {
    if (typeof base !== 'string' || base.trim() === '') return;
    const root = win32.join(base.trim(), STAGING_ROOT_NAME);
    const key = canonicalWindowsPath(root);
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(root);
  };
  add(tmpdir());
  add(process.env['TEMP']);
  add(process.env['TMP']);
  add(process.env['TMPDIR']);
  add(win32.join(homedir(), 'AppData', 'Local', 'Temp'));
  return roots;
}

export interface StageInstallerRequest {
  readonly sourcePath: string;
  readonly installDir: string;
  readonly expectedSha256: string;
  readonly expectedBytes: number | null;
  readonly hashFile: (path: string) => Promise<string>;
  readonly looksLikeExecutable: (path: string) => Promise<boolean>;
  /** Test seam; defaults to `defaultTempRoots()`. */
  readonly tempRoots?: readonly string[];
  /** Test seam; defaults to `randomUUID()`. */
  readonly createId?: () => string;
  /** Test seam; defaults to `fs.copyFile(COPYFILE_EXCL)` (a true copy). */
  readonly copyFile?: (source: string, destination: string) => Promise<void>;
  /** Test seam; defaults to `fs.realpath`. */
  readonly realpath?: (path: string) => Promise<string>;
}

export type StageErrorCode =
  | 'STAGE_SOURCE_INVALID'
  | 'STAGE_NO_SAFE_TEMP_DIR'
  | 'STAGE_COPY_FAILED'
  | 'STAGE_VERIFY_FAILED';

export type StageInstallerResult =
  | {
    readonly ok: true;
    readonly stagedPath: string;
    readonly stagingDir: string;
  }
  | {
    readonly ok: false;
    readonly code: StageErrorCode;
    readonly reason: string;
  };

function fail(code: StageErrorCode, reason: string): StageInstallerResult {
  return { ok: false, code, reason };
}

async function cleanupStagedFile(stagedPath: string, stagingDir: string): Promise<void> {
  try { await unlink(stagedPath); } catch { /* best effort */ }
  try { await rmdir(stagingDir); } catch { /* best effort */ }
}

async function verifyStagedCopy(
  request: StageInstallerRequest,
  stagedPath: string,
  realStage: string,
  realInstall: string,
  sourceStat: { readonly size: bigint; readonly dev: bigint; readonly ino: bigint },
  expectedSha256: string,
  resolveReal: (path: string) => Promise<string>,
): Promise<StageInstallerResult | null> {
  const destStat = await lstat(stagedPath, { bigint: true });
  if (!destStat.isFile() || destStat.isSymbolicLink()) {
    return fail('STAGE_VERIFY_FAILED', '暂存文件不是普通文件');
  }
  if (destStat.size !== sourceStat.size) {
    return fail('STAGE_VERIFY_FAILED', `暂存文件大小不符（${destStat.size}/${sourceStat.size}）`);
  }
  if (request.expectedBytes !== null && request.expectedBytes > 0
    && destStat.size !== BigInt(request.expectedBytes)) {
    return fail('STAGE_VERIFY_FAILED', `暂存文件大小与发布数据不符（${destStat.size}/${request.expectedBytes}）`);
  }
  const alias = destStat.nlink > 1n
    || (destStat.ino !== 0n && destStat.dev === sourceStat.dev && destStat.ino === sourceStat.ino);
  if (alias) return fail('STAGE_VERIFY_FAILED', '暂存文件与原始安装包共享文件系统别名（硬链接）');
  const realDest = await resolveReal(stagedPath);
  if (isPathInsideDir(realInstall, realDest)) {
    return fail('STAGE_NO_SAFE_TEMP_DIR', `暂存文件解析后位于安装目录内：${realDest}`);
  }
  if (canonicalWindowsPath(dirname(realDest)) !== canonicalWindowsPath(realStage)) {
    return fail('STAGE_VERIFY_FAILED', `暂存文件解析后不在暂存目录内：${realDest}`);
  }
  if (!(await request.looksLikeExecutable(stagedPath).catch(() => false))) {
    return fail('STAGE_VERIFY_FAILED', '暂存文件不是有效的 Windows 可执行文件（PE 头无效）');
  }
  const digest = (await request.hashFile(stagedPath).catch(() => '')).toLowerCase();
  if (digest !== expectedSha256) {
    return fail('STAGE_VERIFY_FAILED', `暂存文件 SHA-256 与基准不符（${digest === '' ? '读取失败' : digest}）`);
  }
  return null;
}

/**
 * Copy the verified installer into an external staging directory and
 * re-verify the copy. The source file is left untouched on every path.
 */
export async function stageInstaller(request: StageInstallerRequest): Promise<StageInstallerResult> {
  const sourcePath = win32.resolve(request.sourcePath);
  const installDir = win32.resolve(request.installDir);
  const expectedSha256 = request.expectedSha256.trim().toLowerCase();
  if (!SHA256.test(expectedSha256)) {
    return fail('STAGE_SOURCE_INVALID', '缺少可信的 SHA-256 基准');
  }

  let sourceStat;
  try {
    sourceStat = await lstat(sourcePath, { bigint: true });
  } catch (error) {
    return fail('STAGE_SOURCE_INVALID', `原始安装包不可读：${messageOf(error)}`);
  }
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    return fail('STAGE_SOURCE_INVALID', '原始安装包不是普通文件');
  }
  if (sourceStat.size <= 0n) return fail('STAGE_SOURCE_INVALID', '原始安装包为空');
  const fileName = basename(sourcePath);
  if (!INSTALLER_NAME.test(fileName)) {
    return fail('STAGE_SOURCE_INVALID', `原始安装包文件名不在白名单：${fileName}`);
  }
  if (request.expectedBytes !== null && request.expectedBytes > 0
    && sourceStat.size !== BigInt(request.expectedBytes)) {
    return fail('STAGE_SOURCE_INVALID', `原始安装包大小与发布数据不符（${sourceStat.size}/${request.expectedBytes}）`);
  }

  const resolveReal = request.realpath ?? ((path: string) => realpath(path));
  const copy = request.copyFile
    ?? ((source: string, destination: string) => copyFile(source, destination, constants.COPYFILE_EXCL));
  let realInstall: string;
  try {
    realInstall = await resolveReal(installDir);
  } catch (error) {
    return fail('STAGE_NO_SAFE_TEMP_DIR', `无法解析安装目录：${messageOf(error)}`);
  }

  let lastCopyError = '';
  for (const root of request.tempRoots ?? defaultTempRoots()) {
    if (typeof root !== 'string' || root.trim() === '') continue;
    const rootAbs = win32.resolve(root);
    // Lexical check first: never even create a staging root inside the
    // install directory. (`realpath` catches the symlink/junction variant.)
    if (isPathInsideDir(installDir, rootAbs)) continue;
    try {
      await mkdir(rootAbs, { recursive: true });
      const realRoot = await resolveReal(rootAbs);
      if (isPathInsideDir(realInstall, realRoot)) continue;
      const id = request.createId?.() ?? randomUUID();
      if (!UUID_NAME.test(id)) return fail('STAGE_NO_SAFE_TEMP_DIR', '暂存目录标识不是 UUID');
      const stagingDir = join(rootAbs, id);
      await mkdir(stagingDir);
      const stagedPath = join(stagingDir, fileName);
      try {
        const realStage = await resolveReal(stagingDir);
        if (isPathInsideDir(realInstall, realStage)
          || canonicalWindowsPath(realStage) === canonicalWindowsPath(realRoot)
          || !isPathInsideDir(realRoot, realStage)) {
          await cleanupStagedFile(stagedPath, stagingDir);
          continue;
        }
        try {
          await copy(sourcePath, stagedPath);
        } catch (error) {
          lastCopyError = messageOf(error);
          await cleanupStagedFile(stagedPath, stagingDir);
          continue;
        }
        const problem = await verifyStagedCopy(
          request, stagedPath, realStage, realInstall, sourceStat, expectedSha256, resolveReal,
        );
        if (problem !== null) {
          await cleanupStagedFile(stagedPath, stagingDir);
          return problem;
        }
        return { ok: true, stagedPath, stagingDir };
      } catch (error) {
        await cleanupStagedFile(stagedPath, stagingDir);
        lastCopyError = messageOf(error);
        continue;
      }
    } catch (error) {
      lastCopyError = messageOf(error);
    }
  }
  if (lastCopyError !== '') {
    return fail('STAGE_COPY_FAILED', `无法写入任何安全的外部暂存目录：${lastCopyError}`);
  }
  return fail('STAGE_NO_SAFE_TEMP_DIR', '没有位于安装目录之外且可写的外部暂存目录');
}

export interface PendingStagedInstall {
  readonly fromVersion: string;
  readonly targetVersion: string;
  readonly sha256: string;
  readonly stagingDir: string;
  readonly stagedPath: string;
  readonly createdAt: string;
}

function validPending(value: unknown): value is PendingStagedInstall {
  if (value === null || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return typeof item['fromVersion'] === 'string' && item['fromVersion'] !== ''
    && typeof item['targetVersion'] === 'string' && item['targetVersion'] !== ''
    && typeof item['sha256'] === 'string' && SHA256.test(item['sha256'])
    && typeof item['stagingDir'] === 'string' && typeof item['stagedPath'] === 'string'
    && typeof item['createdAt'] === 'string';
}

/** Shape-only validation: `<…>\YTVDLT-update\<uuid>\<whitelisted installer>.exe`. */
export function isStagingPathPair(stagedPath: string, stagingDir: string): boolean {
  if (!win32.isAbsolute(stagedPath) || !win32.isAbsolute(stagingDir)) return false;
  if (!INSTALLER_NAME.test(basename(stagedPath))) return false;
  if (canonicalWindowsPath(dirname(stagedPath)) !== canonicalWindowsPath(stagingDir)) return false;
  if (!UUID_NAME.test(basename(stagingDir))) return false;
  return basename(dirname(stagingDir)).toLowerCase() === STAGING_ROOT_NAME.toLowerCase();
}

/** Record the staged copy before the waiter is scheduled. */
export async function rememberStagedInstall(
  updatesDir: string,
  record: PendingStagedInstall,
): Promise<boolean> {
  if (!isNewerVersion(record.targetVersion, record.fromVersion)) return false;
  if (!validPending(record)) return false;
  if (!isStagingPathPair(record.stagedPath, record.stagingDir)) return false;
  try {
    await writeFile(join(updatesDir, STAGED_MARKER_FILE), JSON.stringify(record), 'utf8');
    return true;
  } catch {
    return false;
  }
}

export interface StagedCleanupFs {
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  removeFile(path: string): Promise<void>;
  removeEmptyDir(path: string): Promise<void>;
  isRegularFile(path: string): Promise<boolean>;
  exists(path: string): Promise<boolean>;
  hashFile(path: string): Promise<string>;
}

export function createStagedCleanupFs(hashFile: (path: string) => Promise<string>): StagedCleanupFs {
  return {
    read: (path) => readFile(path, 'utf8'),
    write: async (path, data) => { await writeFile(path, data, 'utf8'); },
    removeFile: async (path) => { await unlink(path); },
    removeEmptyDir: async (path) => { await rmdir(path); },
    isRegularFile: async (path) => {
      const info = await lstat(path);
      return info.isFile() && !info.isSymbolicLink();
    },
    exists: async (path) => {
      try { await lstat(path); return true; } catch { return false; }
    },
    hashFile,
  };
}

/**
 * Remove the staged copy ONLY when the running build is the target version
 * (proof the upgrade landed) and the bytes on disk still match the recorded
 * digest. Any mismatch / busy file keeps both the file and the marker.
 */
export async function cleanupStagedInstaller(
  fs: StagedCleanupFs,
  updatesDir: string,
  currentVersion: string,
): Promise<boolean> {
  const markerPath = join(updatesDir, STAGED_MARKER_FILE);
  let raw: string;
  try { raw = await fs.read(markerPath); } catch { return false; }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return false; }
  if (!validPending(parsed)) return false;
  if (parsed.targetVersion !== currentVersion || !isNewerVersion(currentVersion, parsed.fromVersion)) {
    return false;
  }
  if (!isStagingPathPair(parsed.stagedPath, parsed.stagingDir)) return false;
  const expected = parsed.sha256.toLowerCase();
  try {
    if (await fs.exists(parsed.stagedPath)) {
      if (!(await fs.isRegularFile(parsed.stagedPath))) return false;
      const digest = (await fs.hashFile(parsed.stagedPath).catch(() => '')).toLowerCase();
      if (digest !== expected) return false;
      await fs.removeFile(parsed.stagedPath);
    }
    try {
      await fs.removeEmptyDir(parsed.stagingDir);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String((error as { code?: unknown }).code ?? '') : '';
      if (code !== 'ENOENT') return false;
    }
    await fs.write(markerPath, '{}').catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}
