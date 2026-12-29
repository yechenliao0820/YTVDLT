/**
 * M5-0 · host composition (A-M5-00).
 *
 * Verifies that `createM5Host()` really merges the M3 fixture gateway and the M5
 * service gateway into ONE registrable surface, that the live services answer
 * through it, and that a duplicate channel is a hard error (never a silent
 * override).
 */
import { describe, it, expect } from 'vitest';
import type {
  DownloadEngine, DownloadRequest, EngineEvent, TaskRecord, VerificationReport,
} from '@ytvdlt/shared';
import { IPC_CHANNELS } from '@ytvdlt/shared';
import type { IArtifactVerifier } from '@ytvdlt/core';
import { createM5Host, mergeGateways } from '../../apps/desktop/src/main/m5-host.js';
import type { M5HostOptions } from '../../apps/desktop/src/main/m5-host.js';
import type { EngineUpdatePortLike } from '../../apps/desktop/src/main/m5-channels.js';
import type { AuthLoginPortLike } from '../../apps/desktop/src/main/m5-auth-handlers.js';
import { createIpcGateway, type IpcGateway } from '../../apps/desktop/src/main/ipc-gateway.js';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';

const record = (id: string): TaskRecord => ({
  id,
  url: 'https://example.org/watch?v=abc&token=SECRET',
  kind: 'video',
  state: 'Running',
  createdAt: '2026-11-06T00:00:00.000Z',
  updatedAt: '2026-11-06T00:00:00.000Z',
  mediaInfo: null,
  request: null,
  artifacts: [],
  lastPercent: 7,
  error: null,
  privateMode: false,
  postprocessed: false,
});

const engine: DownloadEngine = {
  async version() { return '2026.11.06'; },
  async probe() { throw new Error('not used'); },
  async probePlaylist() { throw new Error('not used'); },
  download(request: DownloadRequest, onEvent: (event: EngineEvent) => void) {
    queueMicrotask(() => {
      onEvent({ type: 'canceled', taskId: request.taskId });
    });
    return { pid: 1, cancel: async () => true };
  },
  async selfUpdate() {
    return { fromVersion: '', toVersion: '', channel: 'stable', changed: false };
  },
};

const verifier: IArtifactVerifier = {
  async verify(): Promise<VerificationReport> {
    return {
      taskId: 'x', artifacts: [], postprocessed: false, criteria: [],
      ok: true, failureCode: null, durationMs: 1,
    };
  },
};

async function host(extra: Partial<M5HostOptions> = {}) {
  const ports = createInMemoryPorts();
  const built = await createM5Host({
    ports: ports.ports,
    engine,
    verifier,
    // R1-02: required host option — the pre-check's cache identity.
    enginePath: 'C:/runtime/yt-dlp.exe',
    // R1-01: required host option — the pre-check's network context.
    siteSupportNetwork: () => ({}),
    jsRuntimePath: 'C:/runtime/node.exe',
    videoFixturePath: 'C:/fixtures/info-video.json',
    playlistFixturePath: 'C:/fixtures/info-flat-playlist.json',
    appVersion: '0.1.0',
    engineVersion: '2026.11.06',
    systemAppearance: {
      prefersDark: () => true,
      prefersReducedMotion: () => false,
      accent: () => '#0f6b64',
    },
    ...extra,
  });
  return { built, ports };
}

describe('m5 host · gateway composition', () => {
  it('registers the M3 fixture channels AND the eight M5 channels', async () => {
    const { built } = await host();
    const channels = [...built.gateway.handlers.keys()];
    for (const channel of [
      IPC_CHANNELS.PROBE, IPC_CHANNELS.PROBE_PLAYLIST, IPC_CHANNELS.DIALOG_OPEN,
      IPC_CHANNELS.DIALOG_CONFIRM, IPC_CHANNELS.PATH_PREVIEW, IPC_CHANNELS.CONFIG_GET,
      IPC_CHANNELS.CONFIG_SET, IPC_CHANNELS.PLAYLIST_ENQUEUE,
    ]) {
      expect(channels).toContain(channel);
    }
    for (const channel of built.channels) expect(channels).toContain(channel);
    // 11 (M5) + the four 0.2.1 channels (D-93 / D-94 / D-98) + THUMBNAIL_CACHE (D-103)
    // + the two subtitle-preview channels (stage 2, append-only)
    // + the two TXT import channels (D-129, append-only)
    // + the three playlist batch channels (D-130, append-only)
    // + the two supported-sites / URL pre-check channels (D-134, append-only)
    // + the two Star-prompt channels (D-148, append-only)
    // + the two pre-check cancel/status channels (T5, append-only)
    // + the clipboard-write channel (D-173, append-only)
    // + the two engine-download channels (D-321, append-only)
    // + the two Windows power-off channels (D-324, append-only)
    // + the two download-control channels (D-327, append-only).
    // + the four auth-profile channels (D-342, append-only).
    // + the five in-app sign-in channels (D-346, append-only).
    // Task 3: FORMAT_PREVIEW + FORMAT_PREVIEW_CANCEL (append-only).
    expect(built.channels).toHaveLength(48);
    expect(new Set(channels).size).toBe(channels.length);
    built.dispose();
  });

  it('refuses to merge two gateways that claim the same channel', () => {
    const make = (channel: string): IpcGateway => createIpcGateway({
      readText: async () => '{}',
      videoFixturePath: 'x',
      playlistFixturePath: 'y',
    });
    const a = make(IPC_CHANNELS.PROBE);
    const duplicate: IpcGateway = {
      handlers: new Map(a.handlers),
      dispatch: a.dispatch,
      registerAll: a.registerAll,
    };
    expect(() => mergeGateways(a, duplicate)).toThrow(/duplicate channel/);
  });
});

describe('m5 host · live services behind the gateway', () => {
  it('serves the task list without a URL and with tab counts', async () => {
    const { built } = await host();
    await built.m4.task.queue.enqueue(record('t-alpha'));
    const list = await built.gateway.dispatch(IPC_CHANNELS.TASK_LIST, { tab: 'all' }) as {
      counts: Record<string, number>; items: Record<string, unknown>[];
    };
    expect(list.counts['all']).toBe(1);
    expect(list.items[0]?.['id']).toBe('t-alpha');
    expect(Object.keys(list.items[0] ?? {})).not.toContain('url');
    expect(JSON.stringify(list)).not.toContain('SECRET');
    built.dispose();
  });

  it('persists appearance settings through ConfigStore', async () => {
    const { built } = await host();
    const updated = await built.gateway.dispatch(IPC_CHANNELS.SETTINGS_SET, { theme: 'light', accent: '#123456' }) as {
      theme: string; accent: { kind: string; value: string };
    };
    expect(updated.theme).toBe('light');
    expect(updated.accent).toEqual({ kind: 'hex', value: '#123456' });
    const read = await built.appearance();
    expect(read.theme).toBe('light');
    expect(read.prefersDark).toBe(true);
    built.dispose();
  });

  it('routes task actions to the M4 detail service', async () => {
    const { built } = await host();
    const result = await built.gateway.dispatch(IPC_CHANNELS.TASK_ACTION, { taskId: 'missing', action: 'cancel' }) as {
      ok: boolean; code: string;
    };
    expect(result.ok).toBe(false);
    expect(result.code).toBe('TASK_MISSING');
    built.dispose();
  });

  it('reuses the M4 command template store', async () => {
    const { built } = await host();
    await built.gateway.dispatch(IPC_CHANNELS.TEMPLATE_SAVE, { name: 'audio only', args: ['-f', 'bestaudio', '--merge-output-format', 'mkv'] });
    const listed = await built.gateway.dispatch(IPC_CHANNELS.TEMPLATE_LIST, {}) as { templates: { name: string }[] };
    expect(listed.templates.map((template) => template.name)).toEqual(['audio only']);
    expect(built.m4.commandTemplates.list()).toHaveLength(1);
    built.dispose();
  });

  it('keeps dispatching unknown channels as an error', async () => {
    const { built } = await host();
    await expect(built.gateway.dispatch('ytvdlt:does-not-exist', {})).rejects.toThrow(/unregistered channel/);
    built.dispose();
  });
});

describe('m5 host · about box payload', () => {
  it('reports version, runtime dirs and the LGPL-3.0 licence without touching electron', async () => {
    const { built } = await host();
    const info = built.aboutInfo();
    expect(info.appVersion).toBe('0.1.0');
    expect(info.runtimeDir).toBe('C:/runtime');
    expect(info.runtime).toEqual(['yt-dlp', 'node', 'ffmpeg']);
    expect(info.license).toBe('LGPL-3.0');
    expect(info.dataDirReason).toBe('');
    built.dispose();
  });

  it('exposes the resolved data dir and why it won', async () => {
    const ports = createInMemoryPorts();
    const built = await createM5Host({
      ports: ports.ports,
      engine,
      verifier,
      // R1-02: required host option — the pre-check's cache identity.
      enginePath: 'C:/runtime/yt-dlp.exe',
      // R1-01: required host option — the pre-check's network context.
      siteSupportNetwork: () => ({}),
      jsRuntimePath: 'C:/runtime/node.exe',
      videoFixturePath: 'C:/fixtures/info-video.json',
      playlistFixturePath: 'C:/fixtures/info-flat-playlist.json',
      appVersion: '0.1.0',
      engineVersion: '2026.11.06',
      dataDir: 'D:/YTVDLT',
      dataDirReason: 'exe 目录可写 → 便携模式（配置与 exe 同目录）',
      systemAppearance: { prefersDark: () => false, prefersReducedMotion: () => false, accent: () => null },
    });
    const info = built.aboutInfo();
    expect(info.dataDir).toBe('D:/YTVDLT');
    expect(info.dataDirReason).toContain('便携');
    built.dispose();
  });

  it('falls back to the env port when no explicit data dir was injected', async () => {
    const ports = createInMemoryPorts();
    const built = await createM5Host({
      ports: ports.ports,
      engine,
      verifier,
      // R1-02: required host option — the pre-check's cache identity.
      enginePath: 'C:/runtime/yt-dlp.exe',
      // R1-01: required host option — the pre-check's network context.
      siteSupportNetwork: () => ({}),
      jsRuntimePath: 'C:/runtime/node.exe',
      videoFixturePath: 'C:/fixtures/info-video.json',
      playlistFixturePath: 'C:/fixtures/info-flat-playlist.json',
      appVersion: '0.1.0',
      engineVersion: '2026.11.06',
      systemAppearance: { prefersDark: () => false, prefersReducedMotion: () => false, accent: () => null },
    });
    expect(built.aboutInfo().dataDir).toBe(ports.ports.env.appDataDir());
    built.dispose();
  });
});

/**
 * R1-01 — the network context must reach the ENGINE, not just the options type.
 *
 * This is the pass-through half of the fix: `readSiteSupportNetwork()` (unit
 * tested separately) reads the config, and this host must hand that function to
 * the pre-check service so a real `--simulate` run gets the same proxy / cookies
 * / UA the download will use. Without it, a pre-check on a network that needs a
 * proxy answers `INDETERMINATE` for every URL — the feature is present, wired,
 * and useless.
 */
describe('m5 host · pre-check network context reaches the engine (R1-01)', () => {
  it('forwards proxy / cookiesFile / userAgent from the live config', async () => {
    const ports = createInMemoryPorts();
    const seen: Record<string, unknown>[] = [];
    const discoveryEngine = {
      ...engine,
      async listExtractors() {
        return {
          ok: true as const,
          cached: false,
          catalog: {
            engineVersion: '2026.11.06', enginePath: 'C:/runtime/yt-dlp.exe',
            extractors: [], siteCount: 0, subExtractorCount: 0, brokenCount: 0,
            empty: false, fetchedAt: '2026-11-11T00:00:00.000Z',
          },
        };
      },
      async checkUrlSupport(url: string, opts: Record<string, unknown>) {
        seen.push({ url, ...opts });
        return { url, state: 'SUPPORTED' as const, extractor: 'generic', reason: 'ok', cached: false };
      },
    };
    const built = await createM5Host({
      ports: ports.ports,
      engine: discoveryEngine as unknown as DownloadEngine,
      verifier,
      enginePath: 'C:/runtime/yt-dlp.exe',
      // Exactly what `electron-entry.ts` now passes: a THUNK over the live config,
      // so a settings change inside one session is picked up.
      siteSupportNetwork: () => ({
        proxy: 'http://127.0.0.1:7890',
        cookiesFile: 'C:/cfg/cookies.txt',
        userAgent: 'UA/1.0',
      }),
      jsRuntimePath: 'C:/runtime/node.exe',
      videoFixturePath: 'C:/fixtures/info-video.json',
      playlistFixturePath: 'C:/fixtures/info-flat-playlist.json',
      appVersion: '0.1.0',
      engineVersion: '2026.11.06',
      systemAppearance: { prefersDark: () => false, prefersReducedMotion: () => false, accent: () => null },
    });
    await built.gateway.dispatch(IPC_CHANNELS.URL_SUPPORT_CHECK, { url: 'https://example.org/watch?v=1' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      proxy: 'http://127.0.0.1:7890',
      cookiesFile: 'C:/cfg/cookies.txt',
      userAgent: 'UA/1.0',
      jsRuntimePath: 'C:/runtime/node.exe',
    });
    built.dispose();
  });
});

/**
 * D-344 — the engine-update surface must reach the SETTINGS handlers.
 *
 * The proxy existed on `M5HostOptions`, but `createM5Host()` never forwarded it
 * into `createM5Handlers()`, so `deps.engineUpdate` was always `undefined` in a
 * packaged build: COMPONENT_STATUS came back without the `engine` field (the
 * panel painted nothing and stayed on 「组件版本读取中…」) and COMPONENT_CHECK
 * silently fell back to the legacy network path (「正在检查…」 forever). Both
 * halves are asserted here, because a green handler-level test could not see
 * the missing pass-through.
 */
describe('m5 host · engine-update surface reaches the settings handlers (D-344)', () => {
  it('attaches `engine` to COMPONENT_STATUS and routes COMPONENT_CHECK to it', async () => {
    const state = {
      phase: 'idle', installedVersion: '2026.11.06', latestVersion: null,
      updateAvailable: false, supported: true, message: '',
    };
    let checked = 0;
    const engineUpdate: EngineUpdatePortLike = {
      stateOf: () => state,
      check: async () => { checked += 1; return { ok: true, action: 'check', message: '', state }; },
      download: async () => ({ ok: false, action: 'download', message: 'unused', state }),
      cancel: async () => ({ ok: false, action: 'cancel-download', message: 'unused', state }),
    };
    const { built } = await host({ engineUpdate });

    const status = await built.gateway.dispatch(IPC_CHANNELS.COMPONENT_STATUS, {}) as { engine?: unknown };
    expect(status.engine).toEqual(state);

    await built.gateway.dispatch(IPC_CHANNELS.COMPONENT_CHECK, {});
    expect(checked).toBe(1);
    built.dispose();
  });
});

/**
 * D-346 — the in-app sign-in port must reach the auth handlers.
 *
 * Same failure mode as D-344: the option exists on `M5HostOptions`, but a
 * missing pass-through in `createM5Host()` would leave every login channel
 * answering `AUTH_UNAVAILABLE` while the handler-level tests stayed green.
 */
describe('m5 host · auth sign-in surface reaches the auth handlers (D-346)', () => {
  it('routes AUTH_LOGIN_START to the injected service, and says so when it is absent', async () => {
    const started: string[] = [];
    const authLogin = {
      listProviders: () => [],
      start: async (providerId: string) => {
        started.push(providerId);
        return {
          ok: true,
          value: {
            providerId, displayName: 'Demo Site',
            loginMode: 'embedded-session', supportsEmbeddedLogin: true,
          },
        };
      },
      complete: async () => ({ ok: false, code: 'AUTH_LOGIN_NOT_ACTIVE' }),
      cancel: async () => ({ ok: true, value: null }),
      logout: async () => ({ ok: true }),
      deleteAccount: async () => ({ ok: true }),
    } as unknown as AuthLoginPortLike;

    const { built } = await host({ authLogin });
    expect(await built.gateway.dispatch(IPC_CHANNELS.AUTH_LOGIN_START, { providerId: 'demo-site' }))
      .toEqual({
        ok: true,
        provider: {
          providerId: 'demo-site', displayName: 'Demo Site',
          loginMode: 'embedded-session', supportsEmbeddedLogin: true,
        },
      });
    expect(started).toEqual(['demo-site']);
    built.dispose();

    const bare = await host();
    expect(await bare.built.gateway.dispatch(IPC_CHANNELS.AUTH_LOGIN_START, { providerId: 'demo-site' }))
      .toEqual({ ok: false, code: 'AUTH_UNAVAILABLE' });
    bare.built.dispose();
  });
});

describe('D-369 · site-support service exposed for post-update cache invalidation', () => {
  it('createM5Host returns the concrete SiteSupportService with invalidate()', async () => {
    const { built } = await host();
    expect(typeof built.siteSupport.invalidate).toBe('function');
    expect(() => built.siteSupport.invalidate()).not.toThrow();
    built.dispose();
  });
});
