/**
 * D-358 · old-version user-data migration script (apps/desktop/build/migrate-user-data.ps1).
 *
 * Runs the real PowerShell script against isolated temp directories (never the
 * user's real install/AppData). Covers §6.2 unit matrix, §6.4 Windows temp-dir
 * integration and §6.5 cross-version data shapes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../apps/desktop/build/migrate-user-data.ps1', import.meta.url));
const POWERSHELL = process.env['SystemRoot']
  ? join(process.env['SystemRoot'], 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell.exe';
const windowsOnly = process.platform === 'win32' ? describe : describe.skip;

const VAULT_SECRET = 'ENCRYPTED-VAULT-DO-NOT-LEAK';
const VAULT_BYTES = Buffer.concat([Buffer.from([0x00, 0xff, 0x01, 0x02]), Buffer.from(VAULT_SECRET, 'utf8')]);

const CONFIG_DARK = `${JSON.stringify({
  schemaVersion: 1,
  domains: {
    general: { theme: 'dark', accent: 'violet', language: 'zh-CN', concurrency: 4, reduceMotion: true },
    paths: { videoDir: 'C:/Users/leo/Desktop', audioDir: 'C:/Users/leo/Music', tempDir: '' },
    network: { proxy: null },
  },
}, null, 2)}\n`;

const HISTORY = `${JSON.stringify([
  { id: 'single-1', url: 'https://example.org/v1', outputPath: 'C:/Users/leo/Desktop/Video A.mp4', sizeBytes: 1024 },
  { id: 'single-2', url: 'https://example.org/v2', outputPath: 'C:/Users/leo/Desktop/Video B.mp4', sizeBytes: 2048 },
], null, 2)}\n`;

const tasksJson = (tempDir: string): string => `${JSON.stringify({
  schemaVersion: 1,
  savedAt: '2026-12-16T10:00:00.000Z',
  tasks: [{
    id: 'single-1', url: 'https://example.org/v1', kind: 'video', state: 'Canceled',
    createdAt: '2026-12-16T09:00:00.000Z', updatedAt: '2026-12-16T09:05:00.000Z',
    mediaInfo: null, artifacts: [], lastPercent: 37, error: null,
    privateMode: false, postprocessed: false,
    request: { taskId: 'single-1', url: 'https://example.org/v1', paths: { tempDir } },
  }],
}, null, 2)}\n`;

interface Fixture {
  root: string;
  appdata: string;
  source: string;
  target: string;
  log: string;
}

const roots: string[] = [];
const children: Array<ReturnType<typeof spawn>> = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    try { child.kill(); } catch { /* already gone */ }
  }
  for (const root of roots.splice(0)) {
    try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'ytvdlt-migrate-'));
  roots.push(root);
  const appdata = join(root, 'AppData');
  const source = join(root, 'OldYTVDLT');
  mkdirSync(appdata, { recursive: true });
  mkdirSync(source, { recursive: true });
  return { root, appdata, source, target: join(appdata, 'YTVDLT'), log: join(appdata, 'YTVDLT-migration.log') };
}

function put(root: string, rel: string, content: string | Buffer): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function seedSource(source: string, options: { withOptional?: boolean } = {}): void {
  put(source, 'config/config.json', CONFIG_DARK);
  put(source, 'config/history.json', HISTORY);
  put(source, 'config/tasks.json', tasksJson(join(source, 'work', 'single-1')));
  put(source, 'auth/profiles.json', `${JSON.stringify([{ id: 'p1', providerId: 'youtube', name: 'Leo', source: 'embedded-login' }], null, 2)}\n`);
  put(source, 'auth/vault/p1.bin', VAULT_BYTES);
  put(source, 'runtime-state.json', '{"schemaVersion":1,"entries":{}}\n');
  put(source, 'updates/pending-update-cleanup.json', '{"fromVersion":"0.3.6","targetVersion":"0.3.7"}\n');
  put(source, 'updates/YTVDLT.Setup.0.3.6.exe', Buffer.from('MZ installer binary must not migrate'));
  put(source, 'work/single-1/video.f137.mp4.part', Buffer.from('partial data must not migrate'));
  put(source, 'auth-work/lease-copy.tmp', Buffer.from('credential work copy must not migrate'));
  if (options.withOptional !== false) {
    put(source, 'thumbs/thumb-1.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    put(source, 'logs/app-2026-12-16.jsonl', '{"level":"info","msg":"hi"}\n');
    put(source, 'runtime-hash-cache.json', '{"entries":{}}\n');
  }
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function sha256Buffer(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** D-366: 0.3.7 left an in-app updated engine in <install>\resources\runtime. */
function seedLegacyEngine(
  source: string,
  options: { bytes?: Buffer; sha256?: string; sizeBytes?: number; version?: string; omitRuntime?: boolean; corruptState?: boolean } = {},
): { bytes: Buffer; sha256: string } {
  const bytes = options.bytes ?? Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.from('legacy-engine-2026.11.23', 'utf8')]);
  const digest = options.sha256 ?? sha256Buffer(bytes);
  if (options.omitRuntime !== true) put(source, 'resources/runtime/yt-dlp.exe', bytes);
  if (options.corruptState === true) {
    put(source, 'runtime-state.json', '{ broken state\n');
  } else {
    const state = {
      schemaVersion: 1,
      entries: {
        'yt-dlp.exe': {
          sha256: digest,
          sizeBytes: options.sizeBytes ?? bytes.length,
          version: options.version ?? '2026.11.23',
          source: 'component-update',
          updatedAt: '2026-12-19T00:00:00.000Z',
        },
      },
    };
    put(source, 'runtime-state.json', `${JSON.stringify(state, null, 2)}\n`);
  }
  return { bytes, sha256: digest };
}

function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!existsSync(root)) return result;
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const rel = prefix === '' ? name : `${prefix}/${name}`;
      const info = statSync(full);
      if (info.isDirectory()) walk(full, rel);
      else result[rel] = sha256(full);
    }
  };
  walk(root, '');
  return result;
}

function runMigration(fx: Fixture, overrides: {
  source?: string; target?: string; log?: string; fault?: string;
} = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['YTVDLT_MIGRATE_TEST_FAULT'];
  delete env['YTVDLT_MIGRATE_STAGING'];
  env['YTVDLT_MIGRATE_SOURCE'] = overrides.source ?? fx.source;
  env['YTVDLT_MIGRATE_TARGET'] = overrides.target ?? fx.target;
  env['YTVDLT_MIGRATE_LOG'] = overrides.log ?? fx.log;
  if (overrides.fault !== undefined) env['YTVDLT_MIGRATE_TEST_FAULT'] = overrides.fault;
  const result = spawnSync(POWERSHELL, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
  ], { env, encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (result.status !== 0 && process.env['CI'] === 'true') {
    // CI visibility: a bare exit code is useless when the script fails early.
    const log = existsSync(fx.log) ? readFileSync(fx.log, 'utf8') : '';
    process.stderr.write(`[migrate status=${result.status}]\n${log}\n${result.stderr ?? ''}\n`);
  }
  return { status: result.status, dir: fx.root };
}

function readLog(fx: Fixture): string {
  return existsSync(fx.log) ? readFileSync(fx.log, 'utf8') : '';
}

function conflictDirs(appdata: string): string[] {
  return readdirSync(appdata).filter((name) => name.startsWith('YTVDLT.migration-conflict-'));
}

windowsOnly('D-358 · migrate-user-data.ps1', () => {
  it('migrates every whitelisted item byte-for-byte and leaves source untouched', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    const sourceBefore = snapshot(fx.source);
    const res = runMigration(fx);
    expect(res.status).toBe(0);

    const target = snapshot(fx.target);
    expect(target['config/config.json']).toBe(sha256(join(fx.source, 'config/config.json')));
    expect(target['config/history.json']).toBe(sha256(join(fx.source, 'config/history.json')));
    expect(target['config/tasks.json']).toBe(sha256(join(fx.source, 'config/tasks.json')));
    expect(target['auth/profiles.json']).toBe(sha256(join(fx.source, 'auth/profiles.json')));
    expect(readFileSync(join(fx.target, 'auth/vault/p1.bin')).equals(VAULT_BYTES)).toBe(true);
    expect(target['thumbs/thumb-1.jpg']).toBe(sha256(join(fx.source, 'thumbs/thumb-1.jpg')));
    expect(target['logs/app-2026-12-16.jsonl']).toBeDefined();
    expect(target['runtime-state.json']).toBeDefined();
    expect(target['runtime-hash-cache.json']).toBeDefined();
    expect(target['updates/pending-update-cleanup.json']).toBeDefined();
    // Excluded: partial downloads, credential work copies, installer binaries.
    expect(target['work/single-1/video.f137.mp4.part']).toBeUndefined();
    expect(target['auth-work/lease-copy.tmp']).toBeUndefined();
    expect(target['updates/YTVDLT.Setup.0.3.6.exe']).toBeUndefined();
    expect(readdirSync(fx.appdata).filter((n) => n.includes('migration-staging'))).toEqual([]);
    // Source is copied from, never deleted or modified.
    expect(snapshot(fx.source)).toEqual(sourceBefore);

    const marker = JSON.parse(readFileSync(join(fx.target, 'user-data-migration.json'), 'utf8'));
    expect(marker.schemaVersion).toBe(1);
    expect(marker.scriptVersion).toBe('1.0.1');
    expect(marker.status).toBe('complete');
    // Windows CI hands out 8.3 short temp paths (RUNNER~1); the script's
    // GetFullPath resolves them to the long form. Compare canonical paths.
    expect(marker.source.toLowerCase()).toBe(realpathSync.native(fx.source).toLowerCase());
    expect(marker.target.toLowerCase()).toBe(realpathSync.native(fx.target).toLowerCase());
    expect(marker.fileCount).toBe(Object.keys(target).length - 1);
    expect(marker.totalBytes).toBeGreaterThan(0);
    expect(Array.isArray(marker.manifest)).toBe(true);
    const entries = Object.fromEntries(marker.manifest.map((m: { path: string; sha256: string }) => [m.path, m.sha256]));
    expect(entries['auth\\vault\\p1.bin']).toBe(sha256(join(fx.source, 'auth/vault/p1.bin')));

    const log = readLog(fx);
    expect(log).toContain('result=migrated');
    expect(log).toContain('staging verified');
    expect(log).not.toContain(VAULT_SECRET);
  });

  it('treats a missing or empty source as nothing to migrate', () => {
    const fx = makeFixture();
    expect(runMigration(fx).status).toBe(0);
    expect(existsSync(fx.target)).toBe(false);
    expect(readLog(fx)).toContain('nothing to migrate');
    expect(existsSync(join(fx.source, 'config'))).toBe(false);
  });

  it('migrates a source without optional dirs (thumbs / logs / runtime caches)', () => {
    const fx = makeFixture();
    seedSource(fx.source, { withOptional: false });
    expect(runMigration(fx).status).toBe(0);
    const target = snapshot(fx.target);
    expect(target['config/config.json']).toBeDefined();
    expect(target['auth/vault/p1.bin']).toBeDefined();
    expect(target['thumbs/thumb-1.jpg']).toBeUndefined();
    expect(target['logs/app-2026-12-16.jsonl']).toBeUndefined();
  });

  it('does nothing when the source holds only optional dirs and no key files', () => {
    const fx = makeFixture();
    put(fx.source, 'thumbs/a.jpg', Buffer.from([1, 2, 3]));
    put(fx.source, 'logs/x.jsonl', 'x\n');
    expect(runMigration(fx).status).toBe(0);
    expect(existsSync(fx.target)).toBe(false);
    expect(readLog(fx)).toContain('nothing to migrate');
  });

  it('fails closed (14) when config/config.json is missing but other config files exist', () => {
    const fx = makeFixture();
    put(fx.source, 'config/history.json', HISTORY);
    put(fx.source, 'config/tasks.json', tasksJson('C:/Old/work/single-1'));
    const res = runMigration(fx);
    expect(res.status).toBe(14);
    expect(existsSync(fx.target)).toBe(false);
    expect(readLog(fx)).toContain('config\\config.json is missing');
  });

  it('ignores orphan auth vault/tmp entries without profiles.json (D-362 interrupted profile save)', () => {
    const fx = makeFixture();
    put(fx.source, 'config/config.json', CONFIG_DARK);
    put(fx.source, 'auth/vault/orphan.cookie.enc', VAULT_BYTES);
    put(fx.source, 'auth/profiles.json.123-1.tmp', '{"schemaVersion":1,"profiles":[');
    const res = runMigration(fx);
    expect(res.status).toBe(0);
    const target = snapshot(fx.target);
    expect(target['config/config.json']).toBe(sha256(join(fx.source, 'config/config.json')));
    expect(target['auth/vault/orphan.cookie.enc']).toBeUndefined(); // orphan never copied
    expect(target['auth/profiles.json.123-1.tmp']).toBeUndefined();
    const log = readLog(fx);
    expect(log).toContain('WARN');
    expect(log).toContain('ignoring 2 orphan auth vault/temp entries');
    expect(log).not.toContain(VAULT_SECRET);
  });

  it('treats orphan-only auth data (no config) as nothing to migrate, not exit 14', () => {
    const fx = makeFixture();
    put(fx.source, 'auth/vault/orphan.cookie.enc', VAULT_BYTES);
    const res = runMigration(fx);
    expect(res.status).toBe(0);
    expect(existsSync(fx.target)).toBe(false);
    expect(readLog(fx)).toContain('nothing to migrate after ignoring orphan auth vault entries');
  });

  it('still fails closed (14) when auth/ lacks profiles.json but holds unrecognized entries', () => {
    const fx = makeFixture();
    put(fx.source, 'config/config.json', CONFIG_DARK);
    put(fx.source, 'auth/unknown.bin', VAULT_BYTES);
    const res = runMigration(fx);
    expect(res.status).toBe(14);
    expect(existsSync(fx.target)).toBe(false);
    expect(readLog(fx)).toContain('profiles.json is missing');
  });

  it('fails closed (14) on corrupt JSON in a key file', () => {
    for (const rel of ['config/config.json', 'config/tasks.json', 'auth/profiles.json']) {
      const fx = makeFixture();
      seedSource(fx.source);
      put(fx.source, rel, '{ not valid json');
      const res = runMigration(fx);
      expect(res.status).toBe(14);
      expect(existsSync(fx.target)).toBe(false);
      expect(readLog(fx)).toContain('corrupt JSON');
    }
  });

  it('re-running after a migration is a no-op and never overwrites later target changes', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    expect(runMigration(fx).status).toBe(0);
    // Simulate the new version saving a new preference after the upgrade.
    put(fx.target, 'config/config.json', CONFIG_DARK.replace('"dark"', '"light"'));
    put(fx.target, 'logs/new-version.jsonl', 'new\n');
    const before = snapshot(fx.target);
    const res = runMigration(fx);
    expect(res.status).toBe(0);
    expect(snapshot(fx.target)).toEqual(before);
    expect(readFileSync(join(fx.target, 'config/config.json'), 'utf8')).toContain('"light"');
    expect(readLog(fx)).toContain('already migrated');
  });

  it('accepts an identical existing target and writes the marker without rewriting files', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    seedSource(fx.target);
    // tasks.json embeds the source's work path, so copy it verbatim to make
    // the two trees byte-identical.
    put(fx.target, 'config/tasks.json', readFileSync(join(fx.source, 'config/tasks.json')));
    const before = snapshot(fx.target);
    const res = runMigration(fx);
    expect(res.status).toBe(0);
    const after = snapshot(fx.target);
    for (const [rel, hash] of Object.entries(before)) expect(after[rel]).toBe(hash);
    expect(existsSync(join(fx.target, 'user-data-migration.json'))).toBe(true);
  });

  it('merges into a target that only holds optional non-key files (partial target)', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    put(fx.target, 'thumbs/old.jpg', Buffer.from([9, 9, 9]));
    put(fx.target, 'logs/extra.log', 'keep me\n');
    const res = runMigration(fx);
    expect(res.status).toBe(0);
    const target = snapshot(fx.target);
    expect(target['thumbs/old.jpg']).toBeDefined();
    expect(target['logs/extra.log']).toBeDefined();
    expect(target['config/config.json']).toBe(sha256(join(fx.source, 'config/config.json')));
    expect(target['auth/vault/p1.bin']).toBe(sha256(join(fx.source, 'auth/vault/p1.bin')));
  });

  it('reports a conflict (10) when target has different config, preserving both copies', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    const targetConfig = CONFIG_DARK.replace('"theme": "dark"', '"theme": "light"');
    put(fx.target, 'config/config.json', targetConfig);
    put(fx.target, 'config/history.json', HISTORY);
    const sourceBefore = snapshot(fx.source);
    const targetBefore = snapshot(fx.target);
    const res = runMigration(fx);
    expect(res.status).toBe(10);
    expect(snapshot(fx.source)).toEqual(sourceBefore);
    expect(snapshot(fx.target)).toEqual(targetBefore);
    const dirs = conflictDirs(fx.appdata);
    expect(dirs).toHaveLength(1);
    const conflictDir = join(fx.appdata, dirs[0]);
    const report = readFileSync(join(conflictDir, 'report.txt'), 'utf8');
    expect(report).toContain('config\\config.json');
    expect(report).not.toContain(VAULT_SECRET);
    expect(readFileSync(join(conflictDir, 'source/config/config.json'), 'utf8')).toBe(CONFIG_DARK);
    expect(readFileSync(join(conflictDir, 'target/config/config.json'), 'utf8')).toBe(targetConfig);
    expect(readFileSync(join(conflictDir, 'source/auth/vault/p1.bin')).equals(VAULT_BYTES)).toBe(true);
    expect(readLog(fx)).toContain('exit=10');
    expect(readLog(fx)).not.toContain(VAULT_SECRET);
  });

  it('reports a conflict (10) on a differing same-name optional file', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    put(fx.target, 'logs/app-2026-12-16.jsonl', '{"level":"warn"}\n');
    const targetBefore = snapshot(fx.target);
    expect(runMigration(fx).status).toBe(10);
    expect(snapshot(fx.target)).toEqual(targetBefore);
    expect(conflictDirs(fx.appdata)).toHaveLength(1);
  });

  it('reports a conflict (10) when target has only a subset of key files (ambiguous partial data)', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    put(fx.target, 'config/config.json', CONFIG_DARK);
    const targetBefore = snapshot(fx.target);
    expect(runMigration(fx).status).toBe(10);
    expect(snapshot(fx.target)).toEqual(targetBefore);
    const report = readFileSync(join(fx.appdata, conflictDirs(fx.appdata)[0], 'report.txt'), 'utf8');
    expect(report).toContain('target is missing key file present in source: config\\history.json');
  });

  it('reports a conflict (10) when a completed marker belongs to a different source directory', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    expect(runMigration(fx).status).toBe(0);
    const second = join(fx.root, 'OtherInstall');
    mkdirSync(second, { recursive: true });
    put(second, 'config/config.json', CONFIG_DARK.replace('"violet"', '"blue"'));
    const targetBefore = snapshot(fx.target);
    const res = runMigration(fx, { source: second });
    expect(res.status).toBe(10);
    expect(snapshot(fx.target)).toEqual(targetBefore);
    expect(readLog(fx)).toContain('different source');
  });

  it('fails safely (11) when a source file cannot be read, then succeeds on retry', async () => {
    const fx = makeFixture();
    seedSource(fx.source);
    const sourceBefore = snapshot(fx.source);
    const locked = join(fx.source, 'config/config.json');
    const ready = join(fx.root, 'lock-ready');
    const child = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-Command', `$fs=[IO.File]::Open($env:YTVDLT_LOCK_FILE,'Open','Read','None'); [IO.File]::WriteAllText($env:YTVDLT_LOCK_READY,'1'); Start-Sleep -Seconds 30; $fs.Close()`], {
      env: { ...process.env, YTVDLT_LOCK_FILE: locked, YTVDLT_LOCK_READY: ready },
      stdio: 'ignore', windowsHide: true,
    });
    children.push(child);
    const deadline = Date.now() + 8000;
    while (!existsSync(ready) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(existsSync(ready)).toBe(true);
    const failed = runMigration(fx);
    child.kill();
    expect(failed.status).toBe(11);
    expect(existsSync(join(fx.target, 'config/config.json'))).toBe(false);
    expect(existsSync(join(fx.target, 'user-data-migration.json'))).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(snapshot(fx.source)).toEqual(sourceBefore);
    const retry = runMigration(fx);
    expect(retry.status).toBe(0);
    expect(sha256(join(fx.target, 'config/config.json'))).toBe(sha256(locked));
  });

  it('fails verification (12) when a staged copy is altered and commits nothing', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    const res = runMigration(fx, { fault: 'stage-corrupt' });
    expect(res.status).toBe(12);
    expect(existsSync(fx.target)).toBe(false);
    expect(readLog(fx)).toContain('verification failed');
    expect(readdirSync(fx.appdata).filter((n) => n.includes('migration-staging'))).toEqual([]);
  });

  it('fails (13) when the migration marker cannot be written, leaving data untouched', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    mkdirSync(join(fx.target, 'user-data-migration.json'), { recursive: true });
    const targetBefore = snapshot(fx.target);
    const res = runMigration(fx);
    expect(res.status).toBe(13);
    expect(snapshot(fx.target)).toEqual(targetBefore);
    expect(readLog(fx)).toContain('exit=13');
  });

  it('fails (13) on a corrupt existing marker', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    put(fx.target, 'user-data-migration.json', '{ broken');
    const res = runMigration(fx);
    expect(res.status).toBe(13);
    expect(readFileSync(join(fx.target, 'user-data-migration.json'), 'utf8')).toBe('{ broken');
    expect(existsSync(join(fx.target, 'config/config.json'))).toBe(false);
  });

  it('fails closed (14) on a junction inside source data and copies nothing', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    const external = join(fx.root, 'external');
    put(external, 'x.jpg', Buffer.from([1, 2, 3]));
    rmSync(join(fx.source, 'thumbs'), { recursive: true, force: true });
    symlinkSync(external, join(fx.source, 'thumbs'), 'junction');
    const res = runMigration(fx);
    expect(res.status).toBe(14);
    expect(existsSync(fx.target)).toBe(false);
    expect(readLog(fx)).toContain('reparse point');
  });

  it('rejects relative or overlapping paths (15)', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    expect(runMigration(fx, { target: 'relative\\YTVDLT' }).status).toBe(15);
    expect(runMigration(fx, { target: join(fx.source, 'sub') }).status).toBe(15);
    expect(runMigration(fx, { target: fx.source }).status).toBe(15);
    expect(runMigration(fx, { source: fx.target }).status).toBe(15);
    expect(existsSync(fx.target)).toBe(false);
  });

  it('preserves 0.3.5 / 0.3.6-shaped data (theme, accent, language, desktop paths, history, tasks, vault)', () => {
    for (const shape of ['0.3.5', '0.3.6'] as const) {
      const fx = makeFixture();
      const config = shape === '0.3.5'
        ? `${JSON.stringify({ schemaVersion: 1, domains: { general: { theme: 'dark', language: 'zh-CN' }, paths: { videoDir: 'C:/Users/leo/Desktop', tempDir: '' } } })}\n`
        : CONFIG_DARK;
      put(fx.source, 'config/config.json', config);
      put(fx.source, 'config/history.json', HISTORY);
      put(fx.source, 'config/tasks.json', tasksJson(join(fx.source, 'work', 'single-1')));
      put(fx.source, 'auth/profiles.json', '{"profiles":[{"id":"p1"}]}\n');
      put(fx.source, 'auth/vault/p1.bin', VAULT_BYTES);
      const res = runMigration(fx);
      expect(res.status).toBe(0);
      expect(readFileSync(join(fx.target, 'config/config.json'), 'utf8')).toBe(config);
      expect(readFileSync(join(fx.target, 'config/history.json'), 'utf8')).toBe(HISTORY);
      expect(readFileSync(join(fx.target, 'config/tasks.json'), 'utf8'))
        .toBe(tasksJson(join(fx.source, 'work', 'single-1')));
      expect(readFileSync(join(fx.target, 'auth/profiles.json'), 'utf8')).toBe('{"profiles":[{"id":"p1"}]}\n');
      expect(readFileSync(join(fx.target, 'auth/vault/p1.bin')).equals(VAULT_BYTES)).toBe(true);
      const marker = JSON.parse(readFileSync(join(fx.target, 'user-data-migration.json'), 'utf8'));
      expect(marker.manifest.map((m: { path: string }) => m.path)).toContain('auth\\vault\\p1.bin');
    }
  });

  it('gives a fresh install (no source dir) a clean no-op', () => {
    const fx = makeFixture();
    const res = runMigration(fx, { source: join(fx.root, 'NeverInstalled') });
    expect(res.status).toBe(0);
    expect(existsSync(fx.target)).toBe(false);
    expect(readLog(fx)).toContain('nothing to migrate');
  });
});

windowsOnly('D-366 · 0.3.7 legacy engine carry-over into runtime-overrides', () => {
  it('copies a verified old runtime yt-dlp.exe to target runtime-overrides and leaves the source untouched', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    const engine = seedLegacyEngine(fx.source);
    const sourceBefore = snapshot(fx.source);

    const res = runMigration(fx);
    expect(res.status).toBe(0);
    const targetOverride = join(fx.target, 'runtime-overrides', 'yt-dlp.exe');
    expect(readFileSync(targetOverride).equals(engine.bytes)).toBe(true);
    expect(sha256(targetOverride)).toBe(engine.sha256);
    expect(snapshot(fx.source)).toEqual(sourceBefore);
    expect(JSON.parse(readFileSync(join(fx.target, 'runtime-state.json'), 'utf8'))
      .entries['yt-dlp.exe'].sha256).toBe(engine.sha256);
    expect(readLog(fx)).toContain('engine carry-over copied');

    // Idempotent re-run: identical override is accepted, nothing rewritten.
    const afterFirst = snapshot(fx.target);
    const rerun = runMigration(fx);
    expect(rerun.status).toBe(0);
    expect(snapshot(fx.target)).toEqual(afterFirst);
    expect(readLog(fx)).toContain('already present');
  });

  it('warns and skips on a size/SHA mismatch without aborting migration', () => {
    for (const variant of [
      { sha256: 'a'.repeat(64) },
      { sizeBytes: 7 },
    ]) {
      const fx = makeFixture();
      seedSource(fx.source);
      seedLegacyEngine(fx.source, variant);
      const res = runMigration(fx);
      expect(res.status).toBe(0);
      expect(existsSync(join(fx.target, 'runtime-overrides', 'yt-dlp.exe'))).toBe(false);
      expect(existsSync(join(fx.target, 'config/config.json'))).toBe(true);
      const log = readLog(fx);
      expect(log).toContain('WARN');
      expect(log).toContain('engine carry-over skipped');
    }
  });

  it('warns and skips when the old runtime file or runtime-state is missing/corrupt', () => {
    for (const variant of [
      { omitRuntime: true },
      { corruptState: true },
    ]) {
      const fx = makeFixture();
      seedSource(fx.source);
      seedLegacyEngine(fx.source, variant);
      const res = runMigration(fx);
      expect(res.status).toBe(0);
      expect(existsSync(join(fx.target, 'runtime-overrides', 'yt-dlp.exe'))).toBe(false);
      expect(existsSync(join(fx.target, 'config/config.json'))).toBe(true);
      expect(readLog(fx)).toContain('engine carry-over skipped');
    }
  });

  it('carries the engine even when the source has no config/auth user data', () => {
    const fx = makeFixture();
    const engine = seedLegacyEngine(fx.source);
    const res = runMigration(fx);
    expect(res.status).toBe(0);
    expect(readFileSync(join(fx.target, 'runtime-overrides', 'yt-dlp.exe')).equals(engine.bytes)).toBe(true);
    expect(readLog(fx)).toContain('engine carry-over copied');
  });

  it('keeps an existing different target override and only warns', () => {
    const fx = makeFixture();
    seedSource(fx.source);
    seedLegacyEngine(fx.source);
    const existing = Buffer.from('different-target-override', 'utf8');
    put(fx.target, 'runtime-overrides/yt-dlp.exe', existing);
    const res = runMigration(fx);
    expect(res.status).toBe(0);
    expect(readFileSync(join(fx.target, 'runtime-overrides', 'yt-dlp.exe')).equals(existing)).toBe(true);
    expect(readLog(fx)).toContain('has different bytes');
  });
});

windowsOnly('D-367 · 真实 0.3.7 布局：runtime-state.json 在目标 AppData', () => {
  const engineBytes = (): Buffer =>
    Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.from('legacy-engine-2026.11.23', 'utf8')]);

  const stateJson = (sha: string, sizeBytes: number): string => `${JSON.stringify({
    schemaVersion: 1,
    entries: {
      'yt-dlp.exe': {
        sha256: sha,
        sizeBytes,
        version: '2026.11.23',
        source: 'component-update',
        updatedAt: '2026-12-19T00:00:00.000Z',
      },
    },
  }, null, 2)}\n`;

  it('state 只在 target 时仍完成 carry-over（旧 exe 在安装目录）', () => {
    const fx = makeFixture();
    const bytes = engineBytes();
    put(fx.source, 'resources/runtime/yt-dlp.exe', bytes);
    put(fx.target, 'runtime-state.json', stateJson(sha256Buffer(bytes), bytes.length));

    const res = runMigration(fx);
    expect(res.status).toBe(0);
    const targetOverride = join(fx.target, 'runtime-overrides', 'yt-dlp.exe');
    expect(readFileSync(targetOverride).equals(bytes)).toBe(true);
    expect(readLog(fx)).toContain('engine carry-over copied');
  });

  it('target state 与旧 exe 不匹配时只 WARN 跳过，不中止安装', () => {
    const fx = makeFixture();
    const bytes = engineBytes();
    put(fx.source, 'resources/runtime/yt-dlp.exe', bytes);
    put(fx.target, 'runtime-state.json', stateJson('a'.repeat(64), bytes.length));

    const res = runMigration(fx);
    expect(res.status).toBe(0);
    expect(existsSync(join(fx.target, 'runtime-overrides', 'yt-dlp.exe'))).toBe(false);
    expect(readLog(fx)).toContain('engine carry-over skipped');
  });

  it('source 与 target 都有 state 时以 source 为准', () => {
    const fx = makeFixture();
    const engine = seedLegacyEngine(fx.source);
    // target 里的 state 没有 yt-dlp.exe 条目：若被优先读取就会跳过。
    put(fx.target, 'runtime-state.json', '{"schemaVersion":1,"entries":{}}\n');

    const res = runMigration(fx);
    expect(res.status).toBe(0);
    expect(readFileSync(join(fx.target, 'runtime-overrides', 'yt-dlp.exe')).equals(engine.bytes)).toBe(true);
    expect(readLog(fx)).toContain('engine carry-over copied');
  });
});
