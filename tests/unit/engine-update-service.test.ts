/**
 * D-321 · 引擎更新服务（`apps/desktop/src/main/engine-update-service.ts`）。
 *
 * 这一层解决的是「点完只转圈」：检查要能看见结果、下载要有一键入口、要能取消、
 * 取消后还能再来。换件本身仍交给 SelfUpdater（D-62/D-171），所以这里只钉：
 *   1. check() 把「发现新版本」写进状态并持久化（重启后仍能提示）；
 *   2. download() 校验 SHA-256 后交给 SelfUpdater，成功后写 runtime-state（D-319）；
 *   3. 取消把状态退回 available，且**绝不改动**现有引擎；
 *   4. 校验失败 / 没有可更新版本时明确拒绝，不写盘。
 *
 * Levels: L0（in-memory CorePorts 跑 SelfUpdater）+ L2-local（tmpdir 放状态/缓存）。
 */
import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EngineUpdateService, createEngineUpdateService } from '../../apps/desktop/src/main/engine-update-service.js';
import { createInMemoryPorts, sha256Of } from './helpers/in-memory-ports.js';

const ENGINE = 'C:/runtime/yt-dlp.exe';
const OLD = 'old-engine-2026.10.26';
const NEW = 'new-engine-2026.11.23';
const NEW_VERSION = '2026.11.23';

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-engine-'));
  temps.push(dir);
  return dir;
}

function engineContent(s: { state: { files: Map<string, string>; bytes: Map<string, Uint8Array> } }): string {
  const bytes = s.state.bytes.get(ENGINE);
  if (bytes !== undefined) return Buffer.from(bytes).toString('utf8');
  return s.state.files.get(ENGINE) ?? '';
}

interface Setup {
  readonly service: EngineUpdateService;
  readonly state: ReturnType<typeof createInMemoryPorts>['state'];
  readonly dataDir: string;
  readonly persisted: string[];
  readonly sums: string;
  readonly downloadCalls: number;
}

function setup(options: {
  withUpdate?: boolean;
  checksum?: string;
  download?: (request: any) => Promise<any>;
} = {}): Setup {
  const { ports, state } = createInMemoryPorts();
  state.files.set(ENGINE, OLD);
  state.spawnResults.set('yt-dlp.exe', {
    exitCode: 0, stdout: `${NEW_VERSION}\n`, stderr: '', timedOut: false,
  });

  const dataDir = tempDir();
  const persisted: string[] = [];
  const sums = `${options.checksum ?? sha256Of(NEW)}  yt-dlp.exe\n`;
  let downloadCalls = 0;
  const withUpdate = options.withUpdate !== false;

  const service = new EngineUpdateService({
    ports,
    logger: {
      debug: async () => undefined, info: async () => undefined,
      warn: async () => undefined, error: async () => undefined,
    } as any,
    enginePath: ENGINE,
    statePath: join(dataDir, 'runtime-state.json'),
    cachePath: join(dataDir, 'runtime-hash-cache.json'),
    fetchChecksums: async () => sums,
    binaryUrl: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
    checkLatest: async () => ({
      id: 'yt-dlp', label: 'yt-dlp',
      installedVersion: '2026.10.26',
      latestVersion: withUpdate ? NEW_VERSION : '2026.10.26',
      updateAvailable: withUpdate,
      error: null,
    }),
    readPersistedLatest: () => '',
    persistLatest: async (version: string) => { persisted.push(version); },
    intakeGate: null,
    hostPolicy: () => true,
    installedVersion: '2026.10.26',
    fileIo: {
      async readFile() { return new Uint8Array(Buffer.from(NEW, 'utf8')); },
      async stat() { return { size: Buffer.byteLength(NEW, 'utf8'), mtimeMs: 1_000 }; },
      async remove() { await Promise.resolve(); },
    },
    download: async (request: any) => {
      downloadCalls += 1;
      if (options.download !== undefined) return options.download(request);
      request.onProgress?.({ downloadedBytes: 4096, totalBytes: 8192 });
      return { path: request.targetPath, bytes: Buffer.byteLength(NEW, 'utf8'), sha256: sha256Of(NEW) };
    },
  });

  return {
    service, state, dataDir, persisted, sums,
    get downloadCalls() { return downloadCalls; },
  } as Setup;
}

describe('D-321 · check', () => {
  it('reports an available update and persists the version for the next start', async () => {
    const s = setup();
    const result = await s.service.check();
    expect(result.ok).toBe(true);
    expect(result.state.phase).toBe('available');
    expect(result.state.updateAvailable).toBe(true);
    expect(result.state.latestVersion).toBe(NEW_VERSION);
    expect(s.persisted).toEqual([NEW_VERSION]);
  });

  it('an up-to-date engine ends in `done`, not in an error', async () => {
    const s = setup({ withUpdate: false });
    const result = await s.service.check();
    expect(result.state.phase).toBe('done');
    expect(result.state.updateAvailable).toBe(false);
  });

  it('a failed lookup surfaces the reason instead of pretending', async () => {
    const { ports, state } = createInMemoryPorts();
    const dataDir = tempDir();
    const service = new EngineUpdateService({
      ports, logger: { debug: async () => undefined, info: async () => undefined, warn: async () => undefined, error: async () => undefined } as any,
      enginePath: ENGINE, statePath: join(dataDir, 'runtime-state.json'),
      cachePath: join(dataDir, 'runtime-hash-cache.json'),
      fetchChecksums: async () => '', binaryUrl: 'https://x/yt-dlp.exe',
      checkLatest: async () => ({
        id: 'yt-dlp', label: 'yt-dlp', installedVersion: '2026.10.26',
        latestVersion: null, updateAvailable: false, error: 'HTTP 403',
      }),
      readPersistedLatest: () => '', persistLatest: async () => undefined,
      intakeGate: null, fileIo: { async readFile() { return new Uint8Array(); }, async stat() { return { size: 0, mtimeMs: 0 }; }, async remove() { await Promise.resolve(); } },
      installedVersion: '2026.10.26',
    });
    const result = await service.check();
    expect(result.ok).toBe(false);
    expect(result.state.phase).toBe('error');
    expect(result.message).toContain('HTTP 403');
  });
});

describe('D-321 · download', () => {
  it('downloads, verifies, swaps, and records the new hash (D-319)', async () => {
    const s = setup();
    await s.service.check();
    const result = await s.service.download();

    expect(result.ok).toBe(true);
    expect(result.state.phase).toBe('done');
    expect(result.state.installedVersion).toBe(NEW_VERSION);
    expect(result.state.updateAvailable).toBe(false);
    // SelfUpdater performed the swap inside the injected ports.
    expect(Buffer.from(s.state.bytes.get(ENGINE) ?? []).toString('utf8')).toBe(NEW);
    // D-319: the verified replacement is recorded so the next start-up check
    // does not report HASH_MISMATCH against the frozen bundled manifest.
    const recorded = JSON.parse(readFileSync(join(s.dataDir, 'runtime-state.json'), 'utf8'));
    expect(recorded.entries['yt-dlp.exe'].sha256).toBe(sha256Of(NEW));
    expect(recorded.entries['yt-dlp.exe'].version).toBe(NEW_VERSION);
    expect(s.persisted).toContain(NEW_VERSION);
  });

  it('a checksum mismatch fails closed and never touches the engine', async () => {
    const s = setup({ checksum: sha256Of('something-else') });
    await s.service.check();
    const result = await s.service.download();
    expect(result.ok).toBe(false);
    expect(result.state.phase).toBe('error');
    expect(result.message).toContain('校验失败');
    expect(engineContent(s)).toBe(OLD);
  });

  it('refuses to start when no update is available', async () => {
    const s = setup({ withUpdate: false });
    await s.service.check();
    const result = await s.service.download();
    expect(result.ok).toBe(false);
    expect(s.downloadCalls).toBe(0);
    expect(engineContent(s)).toBe(OLD);
  });

  it('cancel aborts the transfer and leaves a downloadable state behind', async () => {
    let abortSignal: AbortSignal | null = null;
    const s = setup({
      download: (request: any) => new Promise((_resolve, reject) => {
        abortSignal = request.signal;
        request.signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
    });
    await s.service.check();
    const running = s.service.download();
    await Promise.resolve();
    await Promise.resolve();
    const cancelled = await s.service.cancel();
    await running;

    expect(abortSignal?.aborted).toBe(true);
    expect(cancelled.ok).toBe(true);
    expect(cancelled.state.phase).toBe('available');
    expect(cancelled.message).toContain('已取消');
    expect(engineContent(s)).toBe(OLD);
  });
});

describe('D-321 · persisted hint', () => {
  it('a persisted latest version shows up as available without a network round-trip', () => {
    const dataDir = tempDir();
    writeFileSync(join(dataDir, 'runtime-hash-cache.json'), JSON.stringify({ schemaVersion: 1, entries: {} }));
    const { ports } = createInMemoryPorts();
    const service = new EngineUpdateService({
      ports, logger: { debug: async () => undefined, info: async () => undefined, warn: async () => undefined, error: async () => undefined } as any,
      enginePath: ENGINE, statePath: join(dataDir, 'runtime-state.json'),
      cachePath: join(dataDir, 'runtime-hash-cache.json'),
      fetchChecksums: async () => '', binaryUrl: 'https://x/yt-dlp.exe',
      checkLatest: async () => ({
        id: 'yt-dlp', label: 'yt-dlp', installedVersion: '2026.10.26',
        latestVersion: null, updateAvailable: false, error: null,
      }),
      readPersistedLatest: () => NEW_VERSION, persistLatest: async () => undefined,
      intakeGate: null, installedVersion: '2026.10.26',
      fileIo: { async readFile() { return new Uint8Array(); }, async stat() { return { size: 0, mtimeMs: 0 }; }, async remove() { await Promise.resolve(); } },
    });
    const state = service.stateOf();
    expect(state.phase).toBe('available');
    expect(state.latestVersion).toBe(NEW_VERSION);
    expect(state.updateAvailable).toBe(true);
  });
});

describe('D-321 · factory + real staging file', () => {
  it('createEngineUpdateService seeds the installed version and setInstalledVersion updates it', () => {
    const dataDir = tempDir();
    const { ports } = createInMemoryPorts();
    const deps = {
      ports,
      logger: { debug: async () => undefined, info: async () => undefined, warn: async () => undefined, error: async () => undefined } as any,
      enginePath: ENGINE,
      statePath: join(dataDir, 'runtime-state.json'),
      cachePath: join(dataDir, 'runtime-hash-cache.json'),
      fetchChecksums: async () => '',
      binaryUrl: 'https://x/yt-dlp.exe',
      checkLatest: async () => ({
        id: 'yt-dlp', label: 'yt-dlp', installedVersion: '2026.10.26',
        latestVersion: null, updateAvailable: false, error: null,
      }),
      readPersistedLatest: () => '',
      persistLatest: async () => undefined,
      intakeGate: null,
      installedVersion: '2026.10.26',
    };
    const service = createEngineUpdateService(deps);
    expect(service.stateOf().installedVersion).toBe('2026.10.26');
    service.setInstalledVersion('2026.11.23');
    expect(service.stateOf().installedVersion).toBe('2026.11.23');
  });

  it('without an injected fileIo the staging file is read from disk and removed', async () => {
    const dataDir = tempDir();
    const enginePath = join(dataDir, 'yt-dlp.exe');
    const { ports, state } = createInMemoryPorts();
    state.files.set(enginePath, OLD);
    state.spawnResults.set('yt-dlp.exe', {
      exitCode: 0, stdout: `${NEW_VERSION}\n`, stderr: '', timedOut: false,
    });
    const service = new EngineUpdateService({
      ports,
      logger: { debug: async () => undefined, info: async () => undefined, warn: async () => undefined, error: async () => undefined } as any,
      enginePath,
      statePath: join(dataDir, 'runtime-state.json'),
      cachePath: join(dataDir, 'runtime-hash-cache.json'),
      fetchChecksums: async () => `${sha256Of(NEW)}  yt-dlp.exe\n`,
      binaryUrl: 'https://x/yt-dlp.exe',
      checkLatest: async () => ({
        id: 'yt-dlp', label: 'yt-dlp', installedVersion: '2026.10.26',
        latestVersion: NEW_VERSION, updateAvailable: true, error: null,
      }),
      readPersistedLatest: () => '',
      persistLatest: async () => undefined,
      intakeGate: null,
      installedVersion: '2026.10.26',
      download: async (request: any) => {
        // The REAL node:fs path is exercised here: write the staging file, let
        // the service read it back and then remove it.
        writeFileSync(request.targetPath, NEW, 'utf8');
        request.onProgress?.({ downloadedBytes: NEW.length, totalBytes: NEW.length });
        return { path: request.targetPath, bytes: NEW.length, sha256: sha256Of(NEW) };
      },
    });
    await service.check();
    const result = await service.download();
    expect(result.ok).toBe(true);
    expect(existsSync(`${enginePath}.download`)).toBe(false);
  });
});
