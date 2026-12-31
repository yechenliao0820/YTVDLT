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
import { dirname, join } from 'node:path';
import {
  EngineUpdateService, PORTABLE_ENGINE_UPDATE_MESSAGE, createEngineUpdateService,
} from '../../apps/desktop/src/main/engine-update-service.js';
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
  readonly warns: string[];
  /** D-334: 用例在换件开始前打开 `persistThrows`，只让换件之后那一次失败。 */
  readonly control: { persistThrows: boolean };
  readonly sums: string;
  readonly downloadCalls: number;
  readonly targetPath: string | undefined;
  readonly mkdirCalls: string[];
}

function setup(options: {
  withUpdate?: boolean;
  checksum?: string;
  download?: (request: any) => Promise<any>;
  portable?: boolean;
  /** D-334: 把换件卡在 installing（readFile 之前等这道闸）。 */
  holdAtInstall?: Promise<void>;
  /** D-334: 让 state 写不进去（父目录不存在）。 */
  brokenStatePath?: boolean;
  /** D-334: 让 persistLatest 抛错；用 `control` 在换件前再打开，check() 也要用它。 */
  persistThrows?: boolean;
  /** D-366: derive a separate override target path from the temp dataDir. */
  resolveTargetPath?: (dataDir: string) => string;
  /** D-369: per-call spawn override (e.g. fail only the post-swap probe). */
  spawn?: (file: string, argv: readonly string[], opts: any) => Promise<any>;
  /** D-369: replace the default checkLatest answer (e.g. a deferred check). */
  checkLatest?: () => Promise<any>;
  /** D-378: replace the default persistLatest (e.g. a gated one). */
  persistLatest?: (version: string) => Promise<void>;
  /** D-369: seed the persisted hint so the panel starts `available`. */
  persistedLatest?: string;
} = {}): Setup {
  const { ports: basePorts, state } = createInMemoryPorts();
  const ports = options.spawn === undefined
    ? basePorts
    : { ...basePorts, process: { ...basePorts.process, spawn: options.spawn } };
  state.files.set(ENGINE, OLD);
  state.spawnResults.set('yt-dlp.exe', {
    exitCode: 0, stdout: `${NEW_VERSION}\n`, stderr: '', timedOut: false,
  });

  const dataDir = tempDir();
  const targetPath = options.resolveTargetPath === undefined ? undefined : options.resolveTargetPath(dataDir);
  const mkdirCalls: string[] = [];
  const persisted: string[] = [];
  const warns: string[] = [];
  const control = { persistThrows: options.persistThrows === true };
  const sums = `${options.checksum ?? sha256Of(NEW)}  yt-dlp.exe\n`;
  let downloadCalls = 0;
  const withUpdate = options.withUpdate !== false;

  const service = new EngineUpdateService({
    ports,
    logger: {
      debug: async () => undefined, info: async () => undefined,
      warn: async (scope: string, message: string) => { warns.push(`${scope}: ${message}`); },
      error: async () => undefined,
    } as any,
    enginePath: ENGINE,
    ...(targetPath === undefined ? {} : { targetPath }),
    statePath: options.brokenStatePath === true
      ? join(dataDir, 'missing-dir', 'runtime-state.json')
      : join(dataDir, 'runtime-state.json'),
    cachePath: join(dataDir, 'runtime-hash-cache.json'),
    fetchChecksums: async () => sums,
    binaryUrl: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
    checkLatest: options.checkLatest ?? (async () => ({
      id: 'yt-dlp', label: 'yt-dlp',
      installedVersion: '2026.10.26',
      latestVersion: withUpdate ? NEW_VERSION : '2026.10.26',
      updateAvailable: withUpdate,
      error: null,
    })),
    readPersistedLatest: () => options.persistedLatest ?? '',
    persistLatest: options.persistLatest ?? (async (version: string) => {
      if (control.persistThrows) throw new Error('EACCES: read-only');
      persisted.push(version);
    }),
    intakeGate: null,
    ...(options.portable === undefined ? {} : { portable: options.portable }),
    hostPolicy: () => true,
    installedVersion: '2026.10.26',
    fileIo: {
      async readFile() {
        if (options.holdAtInstall !== undefined) await options.holdAtInstall;
        return new Uint8Array(Buffer.from(NEW, 'utf8'));
      },
      async stat() { return { size: Buffer.byteLength(NEW, 'utf8'), mtimeMs: 1_000 }; },
      async remove() { await Promise.resolve(); },
      async mkdir(dir: string) { mkdirCalls.push(dir); },
    },
    download: async (request: any) => {
      downloadCalls += 1;
      if (options.download !== undefined) return options.download(request);
      request.onProgress?.({ downloadedBytes: 4096, totalBytes: 8192 });
      return { path: request.targetPath, bytes: Buffer.byteLength(NEW, 'utf8'), sha256: sha256Of(NEW) };
    },
  });

  return {
    service, state, dataDir, persisted, warns, sums, control, targetPath, mkdirCalls,
    get downloadCalls() { return downloadCalls; },
  } as Setup;
}

/** 让出事件循环，直到条件成立（换件链路是若干个 await 串起来的）。 */
async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
  throw new Error('condition was never reached');
}

function deferred(): { promise: Promise<void>; release: () => void } {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => { release = () => resolve(); });
  return { promise, release };
}

describe('D-333 · 便携版不提供应用内换引擎', () => {
  it('状态如实报告 supported:false，且不预填「发现新版本」', () => {
    const s = setup({ portable: true });
    const state = s.service.stateOf();
    expect(state.supported).toBe(false);
    expect(state.updateAvailable).toBe(false);
    expect(state.phase).toBe('idle');
    expect(state.message).toBe(PORTABLE_ENGINE_UPDATE_MESSAGE);
  });

  it('check / download / cancel 一律拒绝：不下载、不换件、不写持久化版本', async () => {
    const s = setup({ portable: true });
    expect(await s.service.check()).toMatchObject({ ok: false, action: 'check' });
    expect(await s.service.download()).toMatchObject({ ok: false, action: 'download' });
    expect(await s.service.cancel()).toMatchObject({ ok: false, action: 'cancel-download' });
    expect(s.downloadCalls).toBe(0);
    expect(engineContent(s)).toBe(OLD);
    expect(s.persisted).toEqual([]);
    expect(s.service.stateOf().phase).toBe('idle');
  });

  it('非便携构建不受影响（缺省判定来自 PORTABLE_EXECUTABLE_DIR，测试环境没有它）', () => {
    const s = setup();
    expect(s.service.stateOf().supported).toBeUndefined();
  });
});

describe('D-334 · 换件成功后的记账失败不回滚结论', () => {
  it('persistLatest 抛错 → 仍然报「已更新」，只降级成一条 warn', async () => {
    const s = setup();
    await s.service.check();
    s.control.persistThrows = true;
    const result = await s.service.download();
    expect(result.ok).toBe(true);
    expect(result.state.phase).toBe('done');
    expect(result.state.message).toBe(`已更新到 ${NEW_VERSION}`);
    expect(engineContent(s)).toBe(NEW);
    expect(s.warns.some((line) => line.includes('post-swap bookkeeping failed'))).toBe(true);
  });

  it('runtime-state 写不进去 → 仍然报「已更新」，并且不再静默', async () => {
    const s = setup({ brokenStatePath: true });
    await s.service.check();
    const result = await s.service.download();
    expect(result.ok).toBe(true);
    expect(result.state.phase).toBe('done');
    expect(engineContent(s)).toBe(NEW);
    expect(s.warns.some((line) => line.includes('runtime state could not be written'))).toBe(true);
  });
});

describe('D-334 · 换件进行中（installing）不被 check / cancel 打断', () => {
  it('check 与 cancel 一律拒绝，相位保持 installing，换件照常完成', async () => {
    const gate = deferred();
    const s = setup({ holdAtInstall: gate.promise });
    await s.service.check();
    const running = s.service.download();
    await waitFor(() => s.service.stateOf().phase === 'installing');

    const check = await s.service.check();
    expect(check.ok).toBe(false);
    expect(s.service.stateOf().phase).toBe('installing');

    const cancel = await s.service.cancel();
    expect(cancel.ok).toBe(false);
    expect(cancel.action).toBe('cancel-download');
    expect(cancel.message).toContain('无法取消');
    expect(s.service.stateOf().phase).toBe('installing');

    gate.release();
    const result = await running;
    expect(result.ok).toBe(true);
    expect(result.state.phase).toBe('done');
    expect(engineContent(s)).toBe(NEW);
  });
});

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

  it('D-375: a persisted hint older than the installed bundle never seeds available', () => {
    const dataDir = tempDir();
    const { ports } = createInMemoryPorts();
    const service = new EngineUpdateService({
      ports, logger: { debug: async () => undefined, info: async () => undefined, warn: async () => undefined, error: async () => undefined } as any,
      enginePath: ENGINE, statePath: join(dataDir, 'runtime-state.json'),
      cachePath: join(dataDir, 'runtime-hash-cache.json'),
      fetchChecksums: async () => '', binaryUrl: 'https://x/yt-dlp.exe',
      checkLatest: async () => ({
        id: 'yt-dlp', label: 'yt-dlp', installedVersion: '2026.12.12',
        latestVersion: null, updateAvailable: false, error: null,
      }),
      readPersistedLatest: () => '2026.11.23', persistLatest: async () => undefined,
      intakeGate: null, installedVersion: '2026.12.12',
      fileIo: { async readFile() { return new Uint8Array(); }, async stat() { return { size: 0, mtimeMs: 0 }; }, async remove() { await Promise.resolve(); } },
    });
    const state = service.stateOf();
    expect(state.phase).toBe('idle');
    expect(state.updateAvailable).toBe(false);
    expect(state.latestVersion).toBeNull();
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

describe('D-366 · engine update writes the runtime override, never the bundle', () => {
  it('mkdirs the override dir, swaps there, leaves the bundle intact, records state + hash cache for the override', async () => {
    const s = setup({ resolveTargetPath: (dir) => join(dir, 'runtime-overrides', 'yt-dlp.exe') });
    const target = s.targetPath ?? '';
    expect(target).not.toBe('');
    const cachePath = join(s.dataDir, 'runtime-hash-cache.json');
    writeFileSync(cachePath, JSON.stringify({ schemaVersion: 1, entries: {} }), 'utf8');

    await s.service.check();
    const result = await s.service.download();

    expect(result.ok).toBe(true);
    expect(result.state.phase).toBe('done');
    expect(result.state.installedVersion).toBe(NEW_VERSION);
    expect(Buffer.from(s.state.bytes.get(target) ?? []).toString('utf8')).toBe(NEW);
    expect(engineContent(s)).toBe(OLD); // bundled engine untouched
    expect(s.mkdirCalls).toContain(dirname(target));
    expect(existsSync(`${target}.download`)).toBe(false);
    expect(s.state.bytes.has(`${target}.bak`)).toBe(false);

    const recorded = JSON.parse(readFileSync(join(s.dataDir, 'runtime-state.json'), 'utf8'));
    expect(recorded.entries['yt-dlp.exe'].sha256).toBe(sha256Of(NEW));
    expect(recorded.entries['yt-dlp.exe'].sizeBytes).toBe(Buffer.byteLength(NEW, 'utf8'));
    expect(recorded.entries['yt-dlp.exe'].version).toBe(NEW_VERSION);

    const cache = JSON.parse(readFileSync(cachePath, 'utf8')) as { entries: Record<string, unknown> };
    const key = target.replace(/[\\/]+/g, '/').toLowerCase();
    expect(cache.entries[key]).toEqual({
      sizeBytes: Buffer.byteLength(NEW, 'utf8'),
      mtimeMs: 1_000,
      sha256: sha256Of(NEW),
    });
  });
});

describe('D-369 · post-swap version probe failure never commits an empty version', () => {
  /** 1st spawn = fromVersion probe before the swap; every later probe fails. */
  function spawnFirstOkThenFail() {
    const fn = (async () => {
      fn.calls += 1;
      if (fn.calls === 1) return { exitCode: 0, stdout: '2026.10.26\n', stderr: '', timedOut: false };
      throw new Error('EBUSY: file locked by antivirus');
    }) as ((file: string, argv: readonly string[], opts: any) => Promise<any>) & { calls: number };
    fn.calls = 0;
    return fn;
  }

  it('uses the freshly checked release version when the post-swap probe fails', async () => {
    const s = setup({ spawn: spawnFirstOkThenFail() });
    await s.service.check();
    const result = await s.service.download();
    expect(result.ok).toBe(true);
    expect(result.state.phase).toBe('done');
    expect(result.state.installedVersion).toBe(NEW_VERSION);
    expect(result.state.message).toBe(`已更新到 ${NEW_VERSION}`);
    const recorded = JSON.parse(readFileSync(join(s.dataDir, 'runtime-state.json'), 'utf8'));
    expect(recorded.entries['yt-dlp.exe'].version).toBe(NEW_VERSION);
    expect(s.persisted).toContain(NEW_VERSION);
  });

  it('without a fresh check version, rolls back and never writes version:"" or persists ""', async () => {
    const s = setup({ spawn: spawnFirstOkThenFail(), persistedLatest: NEW_VERSION });
    const result = await s.service.download();
    expect(result.ok).toBe(false);
    expect(result.state.phase).toBe('error');
    expect(result.message).toContain('无法读取新引擎的版本号');
    expect(engineContent(s)).toBe(OLD);
    expect(s.persisted).toEqual([]);
    expect(existsSync(join(s.dataDir, 'runtime-state.json'))).toBe(false);
  });
});

describe('D-378 · check() single-flight spans the async persistLatest', () => {
  it('a second check() during persistLatest is refused and never starts a second lookup', async () => {
    let releasePersist: () => void = () => undefined;
    const persistGate = new Promise<void>((resolve) => { releasePersist = resolve; });
    let markPersistStarted: () => void = () => undefined;
    const persistStarted = new Promise<void>((resolve) => { markPersistStarted = resolve; });
    let checkCalls = 0;
    const s = setup({
      checkLatest: async () => {
        checkCalls += 1;
        return {
          id: 'yt-dlp', label: 'yt-dlp', installedVersion: '2026.10.26',
          latestVersion: NEW_VERSION, updateAvailable: true, error: null,
        };
      },
      persistLatest: async () => { markPersistStarted(); await persistGate; },
    });
    const first = s.service.check();
    await persistStarted;
    expect(s.service.stateOf().phase).toBe('checking');
    // Previously `checking` was cleared right after checkLatest(), so this
    // second call slipped through and ran checkLatest/persistLatest concurrently.
    const second = await s.service.check();
    expect(second.ok).toBe(false);
    expect(second.message).toBe('已有更新任务在进行');
    expect(checkCalls).toBe(1);
    releasePersist();
    const firstResult = await first;
    expect(firstResult.ok).toBe(true);
    expect(firstResult.state.phase).toBe('available');
    // The single-flight flag is released once the first check settles.
    const third = await s.service.check();
    expect(third.ok).toBe(true);
    expect(checkCalls).toBe(2);
  });
});

describe('D-369 (P4-1) · a download started during check() keeps ownership of state', () => {
  it('the late check answer never overwrites downloading/installing', async () => {
    let releaseCheck: (item: any) => void = () => undefined;
    const gate = deferred();
    const s = setup({
      persistedLatest: NEW_VERSION,
      holdAtInstall: gate.promise,
      checkLatest: () => new Promise((resolve) => { releaseCheck = resolve; }),
    });
    const checking = s.service.check();
    expect(s.service.stateOf().phase).toBe('checking');
    const downloading = s.service.download();
    await waitFor(() => s.service.stateOf().phase === 'installing');

    releaseCheck({
      id: 'yt-dlp', label: 'yt-dlp', installedVersion: '2026.10.26',
      latestVersion: NEW_VERSION, updateAvailable: true, error: null,
    });
    const checkResult = await checking;
    expect(checkResult.state.phase).toBe('installing');
    expect(s.service.stateOf().phase).toBe('installing');

    gate.release();
    const downloadResult = await downloading;
    expect(downloadResult.ok).toBe(true);
    expect(downloadResult.state.phase).toBe('done');
    expect(downloadResult.state.installedVersion).toBe(NEW_VERSION);
  });
});
