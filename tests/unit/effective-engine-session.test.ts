/**
 * D-367 · 会话内有效引擎重解析。
 *
 * D-366 之后引擎更新写进 `<dataDir>/runtime-overrides/yt-dlp.exe`，但有效路径只在
 * 启动时解析一次。本用例钉死审计要求的那条链：
 *   bundle 启动 → 首次应用内更新 → **同会话** 的 status / check / 下载全部走 override。
 *
 * 走的是真实模块（`createEffectiveEngineRef` + `createEngine` + `createComponentUpdater`
 * + `EngineUpdateService` + `SelfUpdater`），只有 I/O 是内存端口。
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ErrorMapper, Logger } from '@ytvdlt/core';
import { createEngine } from '@ytvdlt/engine-ytdlp';
import type { DownloadRequest, RuntimeItem, RuntimeManifest } from '@ytvdlt/shared';
import { createComponentUpdater } from '../../apps/desktop/src/main/component-updater.js';
import { EngineUpdateService } from '../../apps/desktop/src/main/engine-update-service.js';
import { createEffectiveEngineRef } from '../../apps/desktop/src/main/effective-engine.js';
import { overridePathFor, YTDLP_MANIFEST_PATH } from '../../apps/desktop/src/main/runtime-overrides.js';
import { createInMemoryPorts, sha256Of } from './helpers/in-memory-ports.js';

const RUNTIME_DIR = 'C:/runtime';
const BUNDLE_PATH = join(RUNTIME_DIR, YTDLP_MANIFEST_PATH);
const MANIFEST_PATH = join(RUNTIME_DIR, 'runtime-manifest.json');
const DATA_DIR = 'C:/data';
const OVERRIDE_PATH = overridePathFor(DATA_DIR);
const BUNDLE_VERSION = '2026.10.26';
const NEW_VERSION = '2026.11.23';
const THIRD_VERSION = '2026.12.01';
const BUNDLE_BYTES = 'bundled-engine-2026.10.26';
const NEW_BYTES = 'override-engine-2026.11.23';
const THIRD_BYTES = 'override-engine-2026.12.01';

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function manifest(): RuntimeManifest {
  const item = (path: string, content: string, extra: Partial<RuntimeItem> = {}): RuntimeItem => ({
    path,
    sha256: sha256Of(content),
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    version: BUNDLE_VERSION,
    sourceUrl: 'https://example.org/asset',
    releaseTag: BUNDLE_VERSION,
    license: 'Unlicense',
    required: true,
    kind: 'ytdlp',
    group: 'ytdlp',
    ...extra,
  });
  return {
    schemaVersion: 1,
    platform: 'win-x64',
    generatedAt: '2026-10-26T00:00:00.000Z',
    toolVersions: { node: 'v24.22.2', npm: '10.9.9', pnpm: '9.15.9' },
    items: [
      item(YTDLP_MANIFEST_PATH, BUNDLE_BYTES),
      item('node.exe', 'node-binary', { version: 'v24.22.2', kind: 'node', group: 'node', license: 'MIT' }),
      item('ffmpeg/ffmpeg.exe', 'ffmpeg-binary', { version: 'n9.1', kind: 'ffmpeg', group: 'ffmpeg', license: 'LGPL-3.0' }),
      item('ffmpeg/ffprobe.exe', 'ffprobe-binary', { version: 'n9.1', kind: 'ffprobe', group: 'ffmpeg', license: 'LGPL-3.0' }),
    ],
  };
}

const validRequest = (taskId = 't1'): DownloadRequest => ({
  taskId, url: 'https://example.org/v',
  format: { quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null, extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto', audioFormat: null, audioMultistreams: false },
  subtitle: { enabled: false, languages: 'en.*', autoCaptions: false, skipTranslated: true, convertTo: 'none', embed: false, keepSubtitleFile: false },
  paths: { videoDir: 'C:/out', audioDir: 'C:/out', commandDir: 'C:/cmd', privateMode: false, subdirByExtractor: false, subdirByPlaylist: false, outputTemplate: '%(title)s.%(ext)s', tempDir: 'C:/temp' },
  network: { rateLimit: null, proxy: null, cookiesFile: null, userAgent: null, ipv4Only: false, concurrentFragments: null, aria2cPath: null },
  advanced: { sponsorblockRemove: null, downloadSections: null, splitChapters: false, customTitle: null, debug: false, downloadArchive: null, customCommand: null },
});

function session() {
  const { ports, state } = createInMemoryPorts();
  const dataDir = mkdtempSync(join(tmpdir(), 'ytvdlt-effective-'));
  temps.push(dataDir);
  const statePath = join(dataDir, 'runtime-state.json');
  const cachePath = join(dataDir, 'runtime-hash-cache.json');

  /** 上游「最新版本」与待下载字节，用例按阶段改写以模拟再发一版。 */
  const control = { latestTag: NEW_VERSION, bytes: NEW_BYTES };

  state.files.set(BUNDLE_PATH, BUNDLE_BYTES);
  state.files.set(MANIFEST_PATH, JSON.stringify(manifest()));
  state.spawnResults.set(BUNDLE_PATH, {
    exitCode: 0, stdout: `${BUNDLE_VERSION}\n`, stderr: '', timedOut: false,
  });
  state.spawnResults.set(OVERRIDE_PATH, {
    exitCode: 0, stdout: `${NEW_VERSION}\n`, stderr: '', timedOut: false,
  });
  state.streamScripts.set('yt-dlp.exe', {
    chunks: [],
    exitCode: 0,
    writeFiles: { 'C:/temp/ytvdlt-artifacts-t1.txt': 'C:/out/video.mp4\n' },
  });

  const logger = new Logger({ ports, appVersion: '0.3.7' });
  const mapper = new ErrorMapper({ clock: ports.clock });

  const ref = createEffectiveEngineRef(
    { ports, runtimeDir: RUNTIME_DIR, dataDir: DATA_DIR, statePath, logger },
    { path: BUNDLE_PATH, version: BUNDLE_VERSION, useOverride: false, reason: 'startup' },
  );

  const engine = createEngine('ytdlp', {
    ports,
    logger,
    mapper,
    enginePath: BUNDLE_PATH,
    enginePathProvider: () => ref.path(),
    targetPath: OVERRIDE_PATH,
    jsRuntimePath: join(RUNTIME_DIR, 'node.exe'),
    fixturesDir: 'C:/fixtures',
    appVersion: '0.3.7',
    engineVersion: BUNDLE_VERSION,
  });

  const componentUpdater = createComponentUpdater({
    ports,
    logger,
    components: [{
      id: 'yt-dlp',
      label: 'yt-dlp',
      fileName: 'yt-dlp.exe',
      path: BUNDLE_PATH,
      pathProvider: () => ref.path(),
      targetPath: OVERRIDE_PATH,
      feedUrl: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download',
      versionApiUrl: 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest',
    }],
    baseUrl: null,
    intakeGate: null,
    updateHttp: {
      getText: async () => JSON.stringify({ tag_name: control.latestTag }),
    } as never,
    onComponentChanged: async () => { await ref.refresh(); },
  });

  const engineUpdate = new EngineUpdateService({
    ports,
    logger,
    enginePath: BUNDLE_PATH,
    enginePathProvider: () => ref.path(),
    targetPath: OVERRIDE_PATH,
    statePath,
    cachePath,
    fetchChecksums: async () => `${sha256Of(control.bytes)}  yt-dlp.exe\n`,
    binaryUrl: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
    checkLatest: async () => {
      const report = await componentUpdater.check();
      return report.results.find((entry) => entry.id === 'yt-dlp') ?? {
        id: 'yt-dlp', label: 'yt-dlp', installedVersion: '',
        latestVersion: null, updateAvailable: false, error: 'missing yt-dlp result',
      };
    },
    readPersistedLatest: () => '',
    persistLatest: async () => undefined,
    intakeGate: null,
    hostPolicy: () => true,
    installedVersion: BUNDLE_VERSION,
    onUpdated: async () => { await ref.refresh(); },
    fileIo: {
      readFile: (path: string) => ports.fs.readBytes(path),
      stat: async (path: string) => {
        const info = await ports.fs.stat(path);
        return { size: info.sizeBytes, mtimeMs: 1_000 };
      },
      remove: (path: string) => ports.fs.unlink(path),
      mkdir: async () => undefined,
    },
    download: async (request) => {
      const bytes = new TextEncoder().encode(control.bytes);
      await ports.fs.writeBytesAtomic(request.targetPath, bytes);
      request.onProgress?.({ downloadedBytes: bytes.length, totalBytes: bytes.length });
      return { path: request.targetPath, bytes: bytes.length, sha256: sha256Of(control.bytes) };
    },
  });

  return { ports, state, ref, engine, componentUpdater, engineUpdate, control };
}

async function waitFor(predicate: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${what}`);
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
}

describe('D-367 · 首次应用内更新后当前会话改用 override 引擎', () => {
  it('启动为 bundle：status / check / version 全部指向随包引擎', async () => {
    const s = session();
    expect(s.ref.path()).toBe(BUNDLE_PATH);

    const status = await s.componentUpdater.status();
    expect(status.components[0]?.version).toBe(BUNDLE_VERSION);

    const check = await s.componentUpdater.check();
    expect(check.results[0]).toMatchObject({
      installedVersion: BUNDLE_VERSION, latestVersion: NEW_VERSION, updateAvailable: true,
    });

    await s.engine.version();
    expect(s.state.spawnCalls.at(-1)?.file).toBe(BUNDLE_PATH);
  });

  it('更新成功后：同会话 status / check / version / 下载全部走 override，且不再报「可更新」', async () => {
    const s = session();
    expect((await s.engineUpdate.check()).ok).toBe(true);
    expect(s.engineUpdate.stateOf().updateAvailable).toBe(true);

    const result = await s.engineUpdate.download();
    expect(result.ok).toBe(true);
    expect(result.state.installedVersion).toBe(NEW_VERSION);

    expect(s.ref.path()).toBe(OVERRIDE_PATH);
    expect(s.ref.useOverride()).toBe(true);
    expect(s.ref.version()).toBe(NEW_VERSION);

    const status = await s.componentUpdater.status();
    expect(status.components[0]?.version).toBe(NEW_VERSION);

    const check = await s.componentUpdater.check();
    expect(check.results[0]).toMatchObject({
      installedVersion: NEW_VERSION, latestVersion: NEW_VERSION, updateAvailable: false,
    });

    await s.engine.version();
    expect(s.state.spawnCalls.at(-1)?.file).toBe(OVERRIDE_PATH);

    const events: string[] = [];
    s.engine.download(validRequest(), (event) => events.push(event.type));
    await waitFor(() => s.state.streamCalls.length > 0, 'download spawn');
    expect(s.state.streamCalls.at(-1)?.file).toBe(OVERRIDE_PATH);
  });

  it('同会话第二次更新以 override 为基线（换件链不再探测随包引擎）', async () => {
    const s = session();
    await s.engineUpdate.check();
    await s.engineUpdate.download();

    s.control.latestTag = THIRD_VERSION;
    s.control.bytes = THIRD_BYTES;
    const recheck = await s.engineUpdate.check();
    expect(recheck.state.updateAvailable).toBe(true);
    expect(recheck.state.installedVersion).toBe(NEW_VERSION);

    s.state.spawnResults.set(OVERRIDE_PATH, {
      exitCode: 0, stdout: `${THIRD_VERSION}\n`, stderr: '', timedOut: false,
    });
    const before = s.state.spawnCalls.length;
    const again = await s.engineUpdate.download();
    expect(again.ok).toBe(true);

    const probes = s.state.spawnCalls.slice(before).map((call) => call.file);
    expect(probes).toContain(OVERRIDE_PATH);
    expect(probes).not.toContain(BUNDLE_PATH);
  });

  it('刷新失败（清单读不到）时保持当前路径，不把会话切到未验证的引擎', async () => {
    const s = session();
    s.state.files.delete(MANIFEST_PATH);
    expect(await s.ref.refresh()).toBe(false);
    expect(s.ref.path()).toBe(BUNDLE_PATH);
  });

  it('没有 state 条目时刷新回落到随包引擎（fail closed）', async () => {
    const s = session();
    await s.ref.refresh();
    expect(s.ref.useOverride()).toBe(false);
    expect(s.ref.path()).toBe(BUNDLE_PATH);
  });

  it('不传提供器 / targetPath 时工厂按旧行为就地换件（默认臂）', async () => {
    const { ports, state } = createInMemoryPorts();
    state.files.set(BUNDLE_PATH, BUNDLE_BYTES);
    state.spawnResults.set(BUNDLE_PATH, {
      exitCode: 0, stdout: `${BUNDLE_VERSION}\n`, stderr: '', timedOut: false,
    });
    const engine = createEngine('ytdlp', {
      ports,
      logger: new Logger({ ports, appVersion: '0.3.7' }),
      mapper: new ErrorMapper({ clock: ports.clock }),
      enginePath: BUNDLE_PATH,
      jsRuntimePath: join(RUNTIME_DIR, 'node.exe'),
      fixturesDir: 'C:/fixtures',
      appVersion: '0.3.7',
    });
    expect(await engine.version()).toContain(BUNDLE_VERSION);
    expect(state.spawnCalls.at(-1)?.file).toBe(BUNDLE_PATH);
  });
});
