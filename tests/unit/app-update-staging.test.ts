/**
 * D-355 · external installer staging + post-upgrade cleanup.
 *
 * These are real-filesystem tests: a 64-byte `MZ` payload is copied into a
 * validated temp root outside the (also real) install directory, then checked
 * for size / PE / SHA-256 / file identity / real path. Failures must clean up
 * their staging directory and leave the original untouched.
 */
import { describe, expect, it } from 'vitest';
import {
  createHash, randomUUID,
} from 'node:crypto';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  canonicalWindowsPath, cleanupStagedInstaller, createStagedCleanupFs,
  defaultTempRoots, isPathInsideDir, isStagingPathPair, rememberStagedInstall,
  stageInstaller, STAGED_MARKER_FILE, STAGING_ROOT_NAME, type PendingStagedInstall,
  type StageInstallerRequest,
} from '../../apps/desktop/src/main/app-update-staging.js';

const INSTALLER = Uint8Array.from([0x4d, 0x5a, 0x90, 0x00, ...Array.from({ length: 60 }, () => 7)]);
const GOOD_HASH = createHash('sha256').update(INSTALLER).digest('hex');
const NAME = 'YTVDLT.Setup.0.3.7.exe';

const sha256File = async (path: string): Promise<string> =>
  createHash('sha256').update(readFileSync(path)).digest('hex');
const looksLikeExecutable = async (path: string): Promise<boolean> => {
  const bytes = readFileSync(path);
  return bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a;
};

function fixture(overrides: Partial<StageInstallerRequest> = {}) {
  const base = mkdtempSync(join(tmpdir(), 'ytvdlt-staging-'));
  const installDir = join(base, 'install dir');
  const updatesDir = join(installDir, 'updates');
  mkdirSync(updatesDir, { recursive: true });
  const sourcePath = join(updatesDir, NAME);
  writeFileSync(sourcePath, INSTALLER);
  const safeRoot = join(base, 'temp outside', STAGING_ROOT_NAME);
  const request: StageInstallerRequest = {
    sourcePath,
    installDir,
    expectedSha256: GOOD_HASH,
    expectedBytes: INSTALLER.length,
    hashFile: sha256File,
    looksLikeExecutable,
    tempRoots: [safeRoot],
    ...overrides,
  };
  return { base, installDir, updatesDir, sourcePath, safeRoot, request };
}

describe('D-355 · Windows path boundary helpers', () => {
  it('compares case-insensitively with separator boundaries', () => {
    expect(isPathInsideDir('C:\\Program Files\\YTVDLT', 'c:\\program files\\ytvdlt')).toBe(true);
    expect(isPathInsideDir('C:\\Program Files\\YTVDLT', 'C:\\Program Files\\YTVDLT\\updates\\a.exe')).toBe(true);
    expect(isPathInsideDir('C:\\Program Files\\YTVDLT', 'C:\\Program Files\\YTVDLT2\\a.exe')).toBe(false);
    expect(isPathInsideDir('C:\\Program Files\\YTVDLT', 'C:\\Temp\\YTVDLT\\a.exe')).toBe(false);
    expect(isPathInsideDir('C:\\', 'C:\\anything')).toBe(true);
  });

  it('resolves .., trailing separators and long-path prefixes before comparing', () => {
    expect(isPathInsideDir('C:\\a\\b\\', 'C:\\a\\c\\..\\b\\sub\\')).toBe(true);
    expect(isPathInsideDir('C:\\a\\b', '\\\\?\\C:\\a\\b\\x.exe')).toBe(true);
    expect(canonicalWindowsPath('C:\\A\\B\\')).toBe('c:\\a\\b');
    expect(canonicalWindowsPath('C:\\')).toBe('c:\\');
  });
});

describe('D-355 · external staging', () => {
  it('copies to a validated external directory, verifies, and leaves the source byte-identical', async () => {
    const f = fixture();
    const result = await stageInstaller(f.request);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(existsSync(f.sourcePath)).toBe(true);
    expect(isPathInsideDir(f.installDir, result.stagedPath)).toBe(false);
    expect(result.stagingDir.startsWith(f.safeRoot)).toBe(true);
    expect(readFileSync(result.stagedPath).equals(Buffer.from(INSTALLER))).toBe(true);
    expect(readFileSync(f.sourcePath).equals(Buffer.from(INSTALLER))).toBe(true);
    expect(isPathInsideDir(f.installDir, f.updatesDir)).toBe(true); // old launch path
    expect(isPathInsideDir(f.installDir, result.stagedPath)).toBe(false);
  });

  it('rejects a temp root inside the install dir (even with different casing) and uses the fallback', async () => {
    const f = fixture();
    const insideRoot = join(f.installDir, '..', 'INSTALL DIR', 'updates', STAGING_ROOT_NAME);
    const result = await stageInstaller({
      ...f.request, tempRoots: [insideRoot, f.safeRoot],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.stagingDir.startsWith(f.safeRoot)).toBe(true);
    expect(existsSync(insideRoot)).toBe(false);
  });

  it('fails safely with no safe temp root (never falls back to the updates dir)', async () => {
    const f = fixture();
    const insideRoot = join(f.updatesDir, STAGING_ROOT_NAME);
    const result = await stageInstaller({ ...f.request, tempRoots: [insideRoot] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('STAGE_NO_SAFE_TEMP_DIR');
    expect(existsSync(insideRoot)).toBe(false);
    expect(existsSync(f.sourcePath)).toBe(true);
  });

  it('rejects a junction that redirects the temp root into the install dir', async () => {
    const f = fixture();
    const holder = join(f.base, 'junction-holder');
    try {
      symlinkSync(f.installDir, holder, 'junction');
    } catch {
      return; // environment cannot create junctions; covered by realpath compare above
    }
    const junctionRoot = join(holder, STAGING_ROOT_NAME);
    const result = await stageInstaller({
      ...f.request, tempRoots: [junctionRoot, f.safeRoot],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isPathInsideDir(f.installDir, result.stagedPath)).toBe(false);
    expect(result.stagingDir.startsWith(f.safeRoot)).toBe(true);
    // The junction path is lexically outside (so only realpath could reject it).
    expect(isPathInsideDir(f.installDir, junctionRoot)).toBe(false);
  });

  it('rejects a copy that lands inside the install dir according to realpath', async () => {
    const f = fixture();
    const result = await stageInstaller({
      ...f.request,
      realpath: async (path: string) => (path.endsWith(NAME) ? join(f.installDir, 'evil', NAME) : path),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('STAGE_NO_SAFE_TEMP_DIR');
    expect(existsSync(f.sourcePath)).toBe(true);
  });

  it('rejects a hardlink alias instead of a real copy and cleans up', async () => {
    const f = fixture();
    const result = await stageInstaller({
      ...f.request,
      copyFile: async (source, destination) => { linkSync(source, destination); },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('STAGE_VERIFY_FAILED');
    expect(result.reason).toContain('硬链接');
    expect(readdirSync(f.safeRoot)).toEqual([]);
    expect(existsSync(f.sourcePath)).toBe(true);
  });

  it('tries the next temp root when copying into the first one fails', async () => {
    const f = fixture();
    const otherRoot = join(f.base, 'temp second', STAGING_ROOT_NAME);
    let calls = 0;
    const result = await stageInstaller({
      ...f.request,
      tempRoots: [f.safeRoot, otherRoot],
      copyFile: async (source, destination) => {
        calls += 1;
        if (calls === 1) throw new Error('EACCES');
        writeFileSync(destination, readFileSync(source));
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.stagingDir.startsWith(otherRoot)).toBe(true);
    expect(readdirSync(f.safeRoot)).toEqual([]);
  });

  it('fails with STAGE_COPY_FAILED when every root refuses the copy and keeps the source', async () => {
    const f = fixture();
    const result = await stageInstaller({
      ...f.request,
      copyFile: async () => { throw new Error('ENOSPC'); },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('STAGE_COPY_FAILED');
    expect(result.reason).toContain('ENOSPC');
    expect(existsSync(f.sourcePath)).toBe(true);
    expect(readdirSync(f.safeRoot)).toEqual([]);
  });

  it('re-verifies the staged copy: size, SHA-256 and PE header', async () => {
    const f = fixture();
    const sizeBad = await stageInstaller({
      ...f.request,
      copyFile: async (source, destination) => { writeFileSync(destination, readFileSync(source).subarray(1)); },
    });
    expect(sizeBad.ok).toBe(false);
    if (!sizeBad.ok) expect(sizeBad.code).toBe('STAGE_VERIFY_FAILED');

    const hashBad = await stageInstaller({
      ...f.request,
      hashFile: async () => 'f'.repeat(64),
    });
    expect(hashBad.ok).toBe(false);
    if (!hashBad.ok) expect(hashBad.reason).toContain('SHA-256');

    const peBad = await stageInstaller({
      ...f.request,
      looksLikeExecutable: async () => false,
    });
    expect(peBad.ok).toBe(false);
    if (!peBad.ok) expect(peBad.reason).toContain('PE');
    expect(readdirSync(f.safeRoot)).toEqual([]);
    expect(existsSync(f.sourcePath)).toBe(true);
  });

  it('rejects an invalid source (missing, bad name, symlink, wrong size, missing baseline)', async () => {
    const f = fixture();
    const missing = await stageInstaller({ ...f.request, sourcePath: join(f.updatesDir, 'nope.exe') });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe('STAGE_SOURCE_INVALID');

    const badName = join(f.updatesDir, 'other.exe');
    writeFileSync(badName, INSTALLER);
    const name = await stageInstaller({ ...f.request, sourcePath: badName });
    expect(name.ok).toBe(false);
    if (!name.ok) expect(name.code).toBe('STAGE_SOURCE_INVALID');

    const baseline = await stageInstaller({ ...f.request, expectedSha256: 'not-a-hash' });
    expect(baseline.ok).toBe(false);
    if (!baseline.ok) expect(baseline.code).toBe('STAGE_SOURCE_INVALID');

    const bytes = await stageInstaller({ ...f.request, expectedBytes: INSTALLER.length + 1 });
    expect(bytes.ok).toBe(false);
    if (!bytes.ok) expect(bytes.code).toBe('STAGE_SOURCE_INVALID');

    const dirSource = join(f.updatesDir, 'YTVDLT.Setup.9.9.9.exe');
    mkdirSync(dirSource);
    const dir = await stageInstaller({ ...f.request, sourcePath: dirSource });
    expect(dir.ok).toBe(false);
    if (!dir.ok) expect(dir.code).toBe('STAGE_SOURCE_INVALID');
  });

  it('default temp roots all live under a YTVDLT-update directory', () => {
    for (const root of defaultTempRoots()) {
      expect(root.toLowerCase().endsWith(STAGING_ROOT_NAME.toLowerCase())).toBe(true);
    }
  });
});

describe('D-355 · staged-install marker and cleanup', () => {
  const makeRecord = (overrides: Partial<PendingStagedInstall> = {}): PendingStagedInstall => {
    const base = mkdtempSync(join(tmpdir(), 'ytvdlt-staged-cleanup-'));
    const stagingDir = join(base, STAGING_ROOT_NAME, randomUUID());
    mkdirSync(stagingDir, { recursive: true });
    const stagedPath = join(stagingDir, NAME);
    writeFileSync(stagedPath, INSTALLER);
    const updatesDir = join(base, 'updates');
    mkdirSync(updatesDir, { recursive: true });
    return {
      fromVersion: '0.3.6', targetVersion: '0.3.7', sha256: GOOD_HASH,
      stagingDir, stagedPath, createdAt: '2026-12-15T00:00:00.000Z',
      ...overrides,
    };
  };

  it('validates path shapes and refuses foreign / traversal names', () => {
    const record = makeRecord();
    expect(isStagingPathPair(record.stagedPath, record.stagingDir)).toBe(true);
    expect(isStagingPathPair(record.stagedPath, join(record.stagingDir, '..'))).toBe(false);
    expect(isStagingPathPair(join(record.stagingDir, 'evil.exe'), record.stagingDir)).toBe(false);
    expect(isStagingPathPair(record.stagedPath, dirname(record.stagingDir))).toBe(false);
  });

  it('cleans the staged copy only when the running version is the target', async () => {
    const record = makeRecord();
    const updatesDir = join(dirname(dirname(record.stagingDir)), 'updates');
    expect(await rememberStagedInstall(updatesDir, record)).toBe(true);
    const fs = createStagedCleanupFs(sha256File);
    expect(await cleanupStagedInstaller(fs, updatesDir, '0.3.6')).toBe(false);
    expect(existsSync(record.stagedPath)).toBe(true);
    expect(await cleanupStagedInstaller(fs, updatesDir, '0.3.7')).toBe(true);
    expect(existsSync(record.stagedPath)).toBe(false);
    expect(existsSync(record.stagingDir)).toBe(false);
    expect(readFileSync(join(updatesDir, STAGED_MARKER_FILE), 'utf8')).toBe('{}');
  });

  it('keeps both file and marker when the staged bytes no longer match the digest', async () => {
    const record = makeRecord();
    const updatesDir = join(dirname(dirname(record.stagingDir)), 'updates');
    await rememberStagedInstall(updatesDir, record);
    writeFileSync(record.stagedPath, Uint8Array.from([0x4d, 0x5a, 9, 9]));
    const fs = createStagedCleanupFs(sha256File);
    expect(await cleanupStagedInstaller(fs, updatesDir, '0.3.7')).toBe(false);
    expect(existsSync(record.stagedPath)).toBe(true);
    expect(existsSync(record.stagingDir)).toBe(true);
  });

  it('keeps the marker when removal is busy / fails, and clears it on a later retry', async () => {
    const record = makeRecord();
    const updatesDir = join(dirname(dirname(record.stagingDir)), 'updates');
    await rememberStagedInstall(updatesDir, record);
    let fail = true;
    const real = createStagedCleanupFs(sha256File);
    const fs = {
      ...real,
      removeFile: async (path: string) => {
        if (fail) throw new Error('EBUSY');
        await real.removeFile(path);
      },
    };
    expect(await cleanupStagedInstaller(fs, updatesDir, '0.3.7')).toBe(false);
    expect(existsSync(record.stagedPath)).toBe(true);
    fail = false;
    expect(await cleanupStagedInstaller(fs, updatesDir, '0.3.7')).toBe(true);
    expect(existsSync(record.stagedPath)).toBe(false);
  });

  it('does not delete a replaced non-regular staged path and rejects bad markers', async () => {
    const record = makeRecord();
    const updatesDir = join(dirname(dirname(record.stagingDir)), 'updates');
    await rememberStagedInstall(updatesDir, record);
    const real = createStagedCleanupFs(sha256File);
    const fs = { ...real, isRegularFile: async () => false };
    expect(await cleanupStagedInstaller(fs, updatesDir, '0.3.7')).toBe(false);
    expect(existsSync(record.stagedPath)).toBe(true);

    writeFileSync(join(updatesDir, STAGED_MARKER_FILE), '{"stagedPath":"C:/evil.exe"}');
    expect(await cleanupStagedInstaller(real, updatesDir, '0.3.7')).toBe(false);
    writeFileSync(join(updatesDir, STAGED_MARKER_FILE), 'not json');
    expect(await cleanupStagedInstaller(real, updatesDir, '0.3.7')).toBe(false);
  });

  it('remembers only a newer target whose staging paths have the expected shape', async () => {
    const record = makeRecord();
    const updatesDir = join(dirname(dirname(record.stagingDir)), 'updates');
    expect(await rememberStagedInstall(updatesDir, { ...record, targetVersion: '0.3.6' })).toBe(false);
    expect(await rememberStagedInstall(updatesDir, { ...record, stagedPath: join(record.stagingDir, 'x.exe') })).toBe(false);
    expect(existsSync(join(updatesDir, STAGED_MARKER_FILE))).toBe(false);
  });
});

// Keep tmp cleanup out of the assertions above; best-effort only.
process.on('exit', () => {
  for (const name of readdirSync(tmpdir())) {
    if (/^ytvdlt-(staging|staged-cleanup)-/.test(name)) {
      try { rmSync(join(tmpdir(), name), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
});
