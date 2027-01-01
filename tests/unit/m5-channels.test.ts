/**
 * M5-0 · IPC surface (A-M5-00 / A-4.4-16 / A-4.4-20).
 *
 * The channels are tested against REAL services (ConfigStore, CommandTemplateStore)
 * and fake task ports, because the security-relevant properties live here:
 *   - `TASK_LIST` ships a DTO with NO `url` key at all;
 *   - `TASK_DETAIL` masks the URL (`token=***REDACTED***`);
 *   - the payload whitelist rejects unknown keys and bad types;
 *   - settings writes go through ConfigStore, never straight to a file.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { existsSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { IPC_CHANNELS } from '@ytvdlt/shared';
import type {
  AppError, DownloadRequest, ErrorCode, ISystemStartupPort, TaskRecord, UrlSupportResult, UrlSupportState,
} from '@ytvdlt/shared';
import { CommandTemplateStore, ConfigStore, maskUrlSecrets } from '@ytvdlt/core';
import type { ClipboardPort, ILogger } from '@ytvdlt/core';
import type { TaskDetailAction, TaskDetailResult } from '@ytvdlt/core';
import {
  M5_CHANNELS, createM5Handlers, toTaskDetail, toTaskListItem, validateM5Payload,
  type M5ChannelDeps, type SingleDownloadInput, type SystemAppearancePort,
} from '../../apps/desktop/src/main/m5-channels.js';
import { createThumbnailCache } from '../../apps/desktop/src/main/thumbnail-cache.js';
import { createInMemoryPorts, type InMemoryPorts } from './helpers/in-memory-ports.js';

const SIGNED_URL = 'https://example.org/watch?v=abc&token=SUPERSECRET&sig=deadbeef';

/**
 * D-203: a withFiles removal is only judgeable when the record carries a
 * usable request — these roots make the artifacts below contained.
 */
const REQUEST: DownloadRequest = {
  taskId: 't1', url: SIGNED_URL,
  format: { quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null, extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto', audioFormat: null, audioMultistreams: false },
  subtitle: { enabled: false, languages: 'en.*', autoCaptions: false, skipTranslated: true, convertTo: 'none', embed: false, keepSubtitleFile: false },
  paths: { videoDir: 'C:/V', audioDir: 'C:/V', commandDir: 'C:/cmd', privateMode: false, subdirByExtractor: false, subdirByPlaylist: false, outputTemplate: '%(title)s.%(ext)s', tempDir: 'C:/temp/t1' },
  network: { rateLimit: null, proxy: null, cookiesFile: null, userAgent: null, ipv4Only: false, concurrentFragments: null, aria2cPath: null },
  advanced: { sponsorblockRemove: null, downloadSections: null, splitChapters: false, customTitle: null, debug: false, downloadArchive: null, customCommand: null },
};

function record(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id,
    url: SIGNED_URL,
    kind: 'video',
    state: 'Running',
    createdAt: '2026-11-06T00:00:00.000Z',
    updatedAt: '2026-11-06T00:00:00.000Z',
    mediaInfo: {
      id: 'v', title: `Video ${id}`, uploader: 'Uploader', uploader_id: null, duration: 120,
      thumbnail: null, webpage_url: SIGNED_URL, extractor_key: 'generic', description: null,
      upload_date: null, ext: 'mp4', formats: [], subtitles: {}, automatic_captions: {},
      chapters: null, _type: 'video',
    },
    request: null,
    artifacts: [],
    lastPercent: 42,
    error: null,
    privateMode: false,
    postprocessed: false,
    ...overrides,
  };
}

interface Harness {
  ports: InMemoryPorts;
  deps: M5ChannelDeps;
  handlers: Map<string, (payload: unknown) => Promise<unknown>>;
  calls: TaskDetailAction[];
}

const appearance: SystemAppearancePort = {
  prefersDark: () => false,
  prefersReducedMotion: () => false,
  accent: () => '#0f6b64',
};

async function harness(
  records: readonly TaskRecord[] = [record('t1'), record('t2', { state: 'Completed' })],
  overrides: Partial<M5ChannelDeps> = {},
): Promise<Harness> {
  const ports = createInMemoryPorts();
  const config = new ConfigStore({ ports: ports.ports });
  await config.load();
  const templates = new CommandTemplateStore({ ports: ports.ports });
  await templates.init();
  const calls: TaskDetailAction[] = [];
  const byId = new Map(records.map((item) => [item.id, item]));

  const deps: M5ChannelDeps = {
    queue: {
      list: () => records,
      get: (id: string) => byId.get(id),
    },
    taskDetail: {
      async perform(taskId: string, action: TaskDetailAction): Promise<TaskDetailResult> {
        calls.push(action);
        return { action, ok: true, code: 'OK', message: `${taskId}:${action}` };
      },
    },
    templates,
    config,
    systemAppearance: appearance,
    ...overrides,
  };
  return { ports, deps, handlers: createM5Handlers(deps), calls };
}

describe('m5 ipc · channel inventory', () => {
  // 11 (M5) + the four 0.2.1 channels + THUMBNAIL_CACHE (D-103)
  // + the two subtitle-preview channels (stage 2, append-only)
  // + the two TXT import channels (D-129, append-only)
  // + the three playlist batch channels (D-130, append-only)
  // + the two supported-sites / URL pre-check channels (D-134, append-only)
  // + the two Star-prompt channels (D-148, append-only)
  // + the two pre-check cancel/status channels (T5, append-only)
  // + the clipboard-write channel (D-173, append-only)
  // + the two Windows power-off channels (D-324, append-only).
  // + the two download-control channels (D-327, append-only).
  // + the four auth-profile channels (D-342, append-only).
  // + the five in-app sign-in channels (D-346, append-only).
  it('exposes exactly the forty-eight M5 channels, all present in IPC_CHANNELS', () => {
    // D-321: COMPONENT_DOWNLOAD + COMPONENT_CANCEL (engine one-click download).
    // Task 3: FORMAT_PREVIEW + FORMAT_PREVIEW_CANCEL (append-only).
    expect(M5_CHANNELS).toHaveLength(48);
    const values = Object.values(IPC_CHANNELS);
    for (const channel of M5_CHANNELS) expect(values).toContain(channel);
    expect(new Set(M5_CHANNELS).size).toBe(M5_CHANNELS.length);
  });

  it('appends channels without renumbering the M3/M4 ones', () => {
    expect(IPC_CHANNELS.PROBE).toBe('ytvdlt:probe');
    expect(IPC_CHANNELS.PLAYLIST_ENQUEUE).toBe('ytvdlt:playlist:enqueue');
    expect(IPC_CHANNELS.TASK_LIST).toBe('ytvdlt:task:list');
  });
});

describe('m5 ipc · payload whitelist', () => {
  it('rejects unknown keys, non-objects and unregistered channels', () => {
    expect(() => validateM5Payload(IPC_CHANNELS.TASK_LIST, { evil: 1 })).toThrow(/key not allowed/);
    expect(() => validateM5Payload(IPC_CHANNELS.TASK_LIST, 'nope')).toThrow(/must be an object/);
    expect(() => validateM5Payload('ytvdlt:nope', {})).toThrow(/unregistered channel/);
    expect(validateM5Payload(IPC_CHANNELS.TASK_LIST, { tab: 'all' })).toEqual({ tab: 'all' });
  });
});

describe('m5 ipc · task list never leaks a URL', () => {
  it('projects a URL-free DTO', () => {
    const dto = toTaskListItem(record('t1'));
    expect(Object.keys(dto)).not.toContain('url');
    expect(JSON.stringify(dto)).not.toContain('SUPERSECRET');
    expect(dto.title).toBe('Video t1');
    expect(dto.percent).toBe(42);
  });

  /**
   * D-353 · the measured output size travels as an OPTIONAL key.
   *
   * `undefined` (old snapshot / never measured) must not become `artifactBytes:
   * null` in the DTO — an old `tasks.json` then projects byte-identically to
   * what it projected before this decision.
   */
  it('carries the measured output size, and omits the key when there is none', () => {
    expect(toTaskListItem({ ...record('t1'), artifactBytes: 1234 }).artifactBytes).toBe(1234);
    expect(Object.keys(toTaskListItem(record('t1')))).not.toContain('artifactBytes');
  });

  /**
   * D-359: while a merged task is still on its video-only stream, the DTO
   * carries `awaitsAudioStream: true` so the card can say the audio stream has
   * not started yet. Only auto (`formatId: null`) or explicit `a+b` selectors
   * promise a second stream; an explicit single video-only format does not.
   */
  it('flags a pending audio stream only for auto / explicit multi-format video tasks', () => {
    const videoOnly = [{
      streamId: '137', kind: 'video' as const, formatId: '137', downloadedBytes: 400,
      totalBytes: 1000, totalBytesEstimate: null, percent: 40, status: 'downloading' as const,
    }];
    const live = (overrides: Partial<TaskRecord> = {}) => record('t1', {
      request: REQUEST, streams: videoOnly, streamMode: 'single', lastPercent: 40,
      lastDownloadedBytes: 400, lastTotalBytes: 1000, lastSpeedBps: 2_000_000, lastEtaSec: 30,
      ...overrides,
    });

    const auto = toTaskListItem(live());
    expect(auto.awaitsAudioStream).toBe(true);
    expect(auto.speedBps).toBeNull();
    expect(auto.etaSec).toBeNull();
    expect(auto.streamSpeedBps).toBe(2_000_000);
    expect(auto.streamEtaSec).toBe(30);

    const explicitMulti = toTaskListItem(live({
      request: { ...REQUEST, format: { ...REQUEST.format, formatId: '137+140' } },
    }));
    expect(explicitMulti.awaitsAudioStream).toBe(true);

    const explicitSingle = toTaskListItem(live({
      request: { ...REQUEST, format: { ...REQUEST.format, formatId: '137' } },
    }));
    expect(Object.keys(explicitSingle)).not.toContain('awaitsAudioStream');
    expect(explicitSingle.speedBps).toBe(2_000_000);
    expect(explicitSingle.streamSpeedBps).toBeUndefined();

    const canceled = toTaskListItem(live({ state: 'Canceled' }));
    expect(Object.keys(canceled)).not.toContain('awaitsAudioStream');

    const noRequest = toTaskListItem(live({ request: null }));
    expect(Object.keys(noRequest)).not.toContain('awaitsAudioStream');

    for (const kind of ['audio', 'muxed', 'unknown'] as const) {
      const kinded = toTaskListItem(live({ streams: [{ ...videoOnly[0], kind }] }));
      expect(Object.keys(kinded)).not.toContain('awaitsAudioStream');
    }
    const twoStreams = toTaskListItem(live({ streams: [...videoOnly, { ...videoOnly[0], streamId: '140', kind: 'audio' }] }));
    expect(Object.keys(twoStreams)).not.toContain('awaitsAudioStream');
    expect(twoStreams.streamSpeedBps).toBe(2_000_000);
  });

  it('filters by tab and query, and reports counts', async () => {
    const { handlers } = await harness();
    const all = await handlers.get(IPC_CHANNELS.TASK_LIST)?.({}) as {
      counts: Record<string, number>; items: unknown[]; empty: unknown;
    };
    expect(all.counts).toEqual({ all: 2, downloading: 1, finished: 1, canceled: 0 });
    expect(all.items).toHaveLength(2);
    expect(all.empty).toBeNull();

    const finished = await handlers.get(IPC_CHANNELS.TASK_LIST)?.({ tab: 'finished' }) as { items: { id: string }[] };
    expect(finished.items.map((item) => item.id)).toEqual(['t2']);

    const empty = await handlers.get(IPC_CHANNELS.TASK_LIST)?.({ tab: 'canceled' }) as { empty: { variant: string } };
    expect(empty.empty.variant).toBe('filter');

    await expect(handlers.get(IPC_CHANNELS.TASK_LIST)?.({ tab: 'bogus' })).rejects.toThrow(/invalid tab/);
    await expect(handlers.get(IPC_CHANNELS.TASK_LIST)?.({ query: 7 })).rejects.toThrow(/query must be a string/);
  });

  it('reports an empty queue as the "no tasks" state', async () => {
    const { handlers } = await harness([]);
    const result = await handlers.get(IPC_CHANNELS.TASK_LIST)?.({}) as { empty: { variant: string }; counts: { all: number } };
    expect(result.empty.variant).toBe('empty');
    expect(result.counts.all).toBe(0);
  });
});

describe('m5 ipc · task detail masks the link', () => {
  it('masks signed query parameters', () => {
    const detail = toTaskDetail(record('t1'));
    expect(detail.url).toBe(maskUrlSecrets(SIGNED_URL));
    expect(detail.url).not.toContain('SUPERSECRET');
    expect(detail.url).toContain('token=');
  });

  it('D-385: detail DTO carries stage so the detail page hides pause during post stages', () => {
    expect(toTaskDetail(record('t1')).stage).toBeNull();
    for (const stage of ['downloading', 'merging', 'postprocess', 'verifying']) {
      expect(toTaskDetail(record('t1', { lastStage: stage as TaskRecord['lastStage'] })).stage).toBe(stage);
    }
  });

  it('returns found=false for an unknown task', async () => {
    const { handlers } = await harness();
    expect(await handlers.get(IPC_CHANNELS.TASK_DETAIL)?.({ taskId: 'nope' })).toEqual({ found: false, task: null });
    await expect(handlers.get(IPC_CHANNELS.TASK_DETAIL)?.({ taskId: '' })).rejects.toThrow(/taskId/);
  });
});

describe('m5 ipc · task actions', () => {
  it('routes the seven documented actions', async () => {
    const { handlers, calls } = await harness();
    for (const action of ['open-file', 'open-folder', 'copy-url', 'copy-error-report', 'cancel', 'remove', 'retry']) {
      const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({ taskId: 't1', action }) as { ok: boolean };
      expect(result.ok).toBe(true);
    }
    expect(calls).toHaveLength(7);
    await expect(handlers.get(IPC_CHANNELS.TASK_ACTION)?.({ taskId: 't1', action: 'exec-shell' }))
      .rejects.toThrow(/unknown task action/);
  });
});

describe('m5 ipc · command template CRUD', () => {
  let h: Harness;
  beforeEach(async () => { h = await harness(); });

  it('creates, lists, updates and removes a template', async () => {
    const created = await h.handlers.get(IPC_CHANNELS.TEMPLATE_SAVE)?.({
      name: '1080p mp4', args: ['-f', 'bestvideo[height<=1080]+bestaudio', '--merge-output-format', 'mp4'],
    }) as { created: boolean; template: { id: string; name: string } };
    expect(created.created).toBe(true);
    expect(created.template.name).toBe('1080p mp4');

    const listed = await h.handlers.get(IPC_CHANNELS.TEMPLATE_LIST)?.({}) as { templates: { id: string }[] };
    expect(listed.templates).toHaveLength(1);

    const updated = await h.handlers.get(IPC_CHANNELS.TEMPLATE_SAVE)?.({
      id: created.template.id, name: '720p', args: ['-f', 'best[height<=720]'],
    }) as { created: boolean; template: { name: string } };
    expect(updated.created).toBe(false);
    expect(updated.template.name).toBe('720p');

    const removed = await h.handlers.get(IPC_CHANNELS.TEMPLATE_DELETE)?.({ id: created.template.id }) as { removed: boolean };
    expect(removed.removed).toBe(true);
    const again = await h.handlers.get(IPC_CHANNELS.TEMPLATE_DELETE)?.({ id: created.template.id }) as { removed: boolean };
    expect(again.removed).toBe(false);
  });

  it('rejects malformed template input before it reaches the store', async () => {
    await expect(h.handlers.get(IPC_CHANNELS.TEMPLATE_SAVE)?.({ name: '', args: ['-f'] })).rejects.toThrow(/name/);
    await expect(h.handlers.get(IPC_CHANNELS.TEMPLATE_SAVE)?.({ name: 'x', args: [] })).rejects.toThrow(/args/);
    await expect(h.handlers.get(IPC_CHANNELS.TEMPLATE_SAVE)?.({ name: 'x', args: [1] })).rejects.toThrow(/strings/);
    // A denied option must be refused by the store's argv whitelist, not stored.
    await expect(h.handlers.get(IPC_CHANNELS.TEMPLATE_SAVE)?.({ name: 'bad', args: ['--exec', 'calc.exe'] }))
      .rejects.toThrow();
  });
});

describe('m5 ipc · settings', () => {
  it('reads defaults and persists a partial patch', async () => {
    const { handlers, ports } = await harness();
    const initial = await handlers.get(IPC_CHANNELS.SETTINGS_GET)?.({}) as Record<string, unknown>;
    expect(initial['theme']).toBe('system');
    expect(initial['language']).toBe('zh-CN');
    expect(initial['systemAccent']).toBe('#0f6b64');

    const updated = await handlers.get(IPC_CHANNELS.SETTINGS_SET)?.({
      theme: 'dark', accent: 'teal', motion: 'reduced', language: 'en',
    }) as Record<string, unknown>;
    expect(updated['theme']).toBe('dark');
    expect(updated['accent']).toEqual({ kind: 'preset', value: 'teal' });
    expect(updated['motion']).toBe('reduced');
    expect(updated['language']).toBe('en');

    // Persisted to the injected config file (not just in memory).
    const stored = JSON.parse(ports.state.files.get(`${ports.state.env.configDir}/config.json`) ?? '{}') as {
      domains: { general: Record<string, unknown> };
    };
    expect(stored.domains.general['theme']).toBe('dark');
    expect(stored.domains.general['language']).toBe('en');
  });

  it('rejects invalid enum values instead of silently coercing them', async () => {
    const { handlers } = await harness();
    await expect(handlers.get(IPC_CHANNELS.SETTINGS_SET)?.({ theme: 'sepia' })).rejects.toThrow(/invalid theme/);
    await expect(handlers.get(IPC_CHANNELS.SETTINGS_SET)?.({ motion: 'fast' })).rejects.toThrow(/invalid motion/);
    await expect(handlers.get(IPC_CHANNELS.SETTINGS_SET)?.({ language: 'fr' })).rejects.toThrow(/invalid language/);
    await expect(handlers.get(IPC_CHANNELS.SETTINGS_SET)?.({ accent: 42 })).rejects.toThrow(/invalid accent/);
  });

  it('notifies the native layer after a change', async () => {
    const ports = createInMemoryPorts();
    const config = new ConfigStore({ ports: ports.ports });
    await config.load();
    const seen: string[] = [];
    const handlers = createM5Handlers({
      queue: { list: () => [], get: () => undefined },
      taskDetail: { perform: async () => ({ action: 'cancel' as TaskDetailAction, ok: true, code: 'OK' as const, message: '' }) },
      templates: new CommandTemplateStore({ ports: ports.ports }),
      config,
      systemAppearance: appearance,
      onAppearanceChanged: (snapshot) => { seen.push(snapshot.theme); },
    });
    await handlers.get(IPC_CHANNELS.SETTINGS_SET)?.({ theme: 'light' });
    expect(seen).toEqual(['light']);
  });
});

describe('D-67 · component update channels', () => {
  const statusPort = {
    status: async () => ({
      components: [{ id: 'yt-dlp', label: 'yt-dlp', fileName: 'yt-dlp.exe', installed: true, version: '2026.10.26' }],
      source: 'https://feed.example.org',
      updating: false,
    }),
    run: async () => ({ ok: true, source: 'https://feed.example.org', reason: 'ok', results: [] }),
  };

  it('routes both channels to the injected updater', async () => {
    const { deps } = await harness();
    const handlers = createM5Handlers({ ...deps, componentUpdate: statusPort });
    const status = await handlers.get(IPC_CHANNELS.COMPONENT_STATUS)?.({}) as { source: string | null };
    expect(status.source).toBe('https://feed.example.org');
    const update = await handlers.get(IPC_CHANNELS.COMPONENT_UPDATE)?.({}) as { ok: boolean };
    expect(update.ok).toBe(true);
  });

  it('degrades to "disabled" when the build ships no updater', async () => {
    const { deps } = await harness();
    const handlers = createM5Handlers(deps);
    expect(await handlers.get(IPC_CHANNELS.COMPONENT_STATUS)?.({}))
      .toEqual({ components: [], source: null, updating: false });
    const update = await handlers.get(IPC_CHANNELS.COMPONENT_UPDATE)?.({}) as { ok: boolean; reason: string };
    expect(update.ok).toBe(false);
    expect(update.reason).toContain('未启用');
  });

  it('rejects an unexpected payload key on both channels', async () => {
    const { deps } = await harness();
    const handlers = createM5Handlers({ ...deps, componentUpdate: statusPort });
    await expect(handlers.get(IPC_CHANNELS.COMPONENT_STATUS)?.({ url: 'x' })).rejects.toThrow(/not allowed/);
    await expect(handlers.get(IPC_CHANNELS.COMPONENT_UPDATE)?.({ force: true })).rejects.toThrow(/not allowed/);
  });
});

describe('m5 ipc · DOWNLOAD_START carries the user choice (D-83)', () => {
  it('forwards the audio branch as kind + bitrate + container, nothing else', async () => {
    const seen: SingleDownloadInput[] = [];
    const { handlers } = await harness(undefined, {
      enqueueSingle: async (input) => { seen.push(input); return ['single-1']; },
    });
    const result = await handlers.get(IPC_CHANNELS.DOWNLOAD_START)?.({
      url: 'https://example.org/v',
      kind: 'audio',
      audioQuality: '192',
      audioFormat: 'mp3',
    }) as { accepted: boolean; enqueued: boolean; taskIds: string[] };
    expect(result).toMatchObject({ accepted: true, enqueued: true, taskIds: ['single-1'] });
    expect(seen[0]).toEqual({
      url: 'https://example.org/v', kind: 'audio', audioQuality: '192', audioFormat: 'mp3',
    });
  });

  it('forwards the video branch as a resolution preset only', async () => {
    const seen: SingleDownloadInput[] = [];
    const { handlers } = await harness(undefined, {
      enqueueSingle: async (input) => { seen.push(input); return ['single-2']; },
    });
    // An audio field sent with kind=video must not leak into the request.
    await handlers.get(IPC_CHANNELS.DOWNLOAD_START)?.({
      url: 'https://example.org/v', kind: 'video', quality: '1080p', audioQuality: '192',
    });
    expect(seen[0]).toEqual({ url: 'https://example.org/v', kind: 'video', quality: '1080p' });
  });

  it('rejects values outside the three enums instead of silently defaulting', async () => {
    const seen: SingleDownloadInput[] = [];
    const { handlers } = await harness(undefined, {
      enqueueSingle: async (input) => { seen.push(input); return ['single-3']; },
    });
    const channel = handlers.get(IPC_CHANNELS.DOWNLOAD_START);
    await expect(channel?.({ url: 'https://example.org/v', quality: '4320p' })).rejects.toThrow(/invalid quality/);
    await expect(channel?.({ url: 'https://example.org/v', kind: 'audio', audioQuality: '999' }))
      .rejects.toThrow(/invalid audioQuality/);
    await expect(channel?.({ url: 'https://example.org/v', kind: 'audio', audioFormat: 'flac' }))
      .rejects.toThrow(/invalid audioFormat/);
    expect(seen).toHaveLength(0);
  });

  it('D-190：DOWNLOAD_START 拒绝越界 kind，不再静默降级为 video', async () => {
    const seen: SingleDownloadInput[] = [];
    const { handlers } = await harness(undefined, {
      enqueueSingle: async (input) => { seen.push(input); return ['single-invalid']; },
    });
    const channel = handlers.get(IPC_CHANNELS.DOWNLOAD_START);
    for (const bad of ['audioo', 'VIDEO', 'movie', '', 7, null]) {
      await expect(channel?.({ url: 'https://example.org/v', kind: bad }))
        .rejects.toThrow(/invalid kind/);
    }
    expect(seen).toHaveLength(0); // 一次错误类型的下载都没有执行
  });

  it('D-190：kind 缺省仍默认 video，合法 audio 照旧透传', async () => {
    const seen: SingleDownloadInput[] = [];
    const { handlers } = await harness(undefined, {
      enqueueSingle: async (input) => { seen.push(input); return ['single-default']; },
    });
    const channel = handlers.get(IPC_CHANNELS.DOWNLOAD_START);
    await channel?.({ url: 'https://example.org/v' });
    expect(seen[0]).toEqual({ url: 'https://example.org/v', kind: 'video' });
    await channel?.({ url: 'https://example.org/v', kind: 'audio' });
    expect(seen[1]).toEqual({ url: 'https://example.org/v', kind: 'audio' });
  });

  it('still reports "disabled" when the build has no enqueue port', async () => {
    const { handlers } = await harness();
    const result = await handlers.get(IPC_CHANNELS.DOWNLOAD_START)?.({
      url: 'https://example.org/v', kind: 'audio',
    }) as { accepted: boolean; enqueued: boolean; reason: string };
    expect(result).toMatchObject({ accepted: false, enqueued: false });
    expect(result.reason).toContain('未启用');
  });
});

describe('D-137 · single-link pre-check outcome (F-06 / F-07)', () => {
  const supportPort = (state: UrlSupportState, extractor = '') => ({
    available: true,
    catalog: async () => ({ ok: false as const, reason: 'ENGINE_UNAVAILABLE' as const, detail: '' }),
    check: async (url: string): Promise<UrlSupportResult> => ({
      url, state, extractor, reason: 'fixed vocabulary', cached: false,
    }),
  });

  it('returns a stable code, never a hard-coded Chinese sentence, when blocked', async () => {
    const seen: SingleDownloadInput[] = [];
    const { handlers } = await harness(undefined, {
      enqueueSingle: async (input) => { seen.push(input); return ['single-x']; },
      siteSupport: supportPort('UNSUPPORTED'),
    });
    const result = await handlers.get(IPC_CHANNELS.DOWNLOAD_START)?.({
      url: 'https://example.org/v', kind: 'video',
    }) as {
      accepted: boolean; code: string; reason: string;
      support: { state: string; blocks: boolean };
    };
    expect(result).toMatchObject({
      accepted: false, code: 'SITE_UNSUPPORTED', support: { state: 'UNSUPPORTED', blocks: true },
    });
    // An English page must not receive a Chinese sentence to print verbatim.
    expect(result.reason).not.toMatch(/[\u4e00-\u9fff]/);
    expect(seen).toHaveLength(0);
  });

  it('reports an ITEM-level refusal with its own stable code', async () => {
    const { handlers } = await harness(undefined, {
      enqueueSingle: async () => ['single-y'],
      siteSupport: supportPort('UNSUPPORTED', 'youtube'),
    });
    const result = await handlers.get(IPC_CHANNELS.DOWNLOAD_START)?.({
      url: 'https://example.org/v', kind: 'video',
    }) as { code: string };
    expect(result.code).toBe('ITEM_UNSUPPORTED');
  });

  it('surfaces a NON-blocking verdict so the page can explain it', async () => {
    const { handlers } = await harness(undefined, {
      enqueueSingle: async () => ['single-z'],
      siteSupport: supportPort('NO_MEDIA'),
    });
    const result = await handlers.get(IPC_CHANNELS.DOWNLOAD_START)?.({
      url: 'https://example.org/v', kind: 'video',
    }) as { accepted: boolean; support: { state: string; blocks: boolean } };
    expect(result.accepted).toBe(true);
    expect(result.support).toMatchObject({ state: 'NO_MEDIA', blocks: false });
  });

  it('keeps the legacy shape when no pre-check ran at all', async () => {
    const { handlers } = await harness(undefined, {
      enqueueSingle: async () => ['single-w'],
    });
    const result = await handlers.get(IPC_CHANNELS.DOWNLOAD_START)?.({
      url: 'https://example.org/v', kind: 'video',
    }) as Record<string, unknown>;
    expect(result).toMatchObject({ accepted: true, enqueued: true });
    expect(result['support']).toBeUndefined();
  });
});

describe('m5 ipc · renderer-submitted URLs share one length cap (MAX_URL_CHARS)', () => {
  // 4096 UTF-16 units (same counting style as the 1,000,000 clipboard cap):
  // far above any real video/playlist URL, still bounded for argv/logs.
  const URL_PREFIX = 'https://example.org/';
  const atCap = URL_PREFIX + 'x'.repeat(4096 - URL_PREFIX.length);
  const overCap = atCap + '!';
  const supportPort = () => ({
    available: true,
    catalog: async () => ({ ok: false as const, reason: 'ENGINE_UNAVAILABLE' as const, detail: '' }),
    check: async (url: string): Promise<UrlSupportResult> => ({
      url, state: 'SUPPORTED' as UrlSupportState, extractor: '', reason: 'fixed vocabulary',
      cached: false,
    }),
  });

  it('DOWNLOAD_START rejects a url above the cap and never echoes it', async () => {
    const seen: SingleDownloadInput[] = [];
    const { handlers } = await harness(undefined, {
      enqueueSingle: async (input) => { seen.push(input); return ['single-cap']; },
    });
    const error = await handlers.get(IPC_CHANNELS.DOWNLOAD_START)?.({ url: overCap, kind: 'video' })
      .then(() => null, (e: Error) => e);
    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/bounded string url/);
    // Log-bloat guard: the refusal must not carry the dumped value back.
    expect(error?.message).not.toContain(overCap);
    expect(seen).toHaveLength(0);
  });

  it('DOWNLOAD_START accepts a url exactly at the cap', async () => {
    const seen: SingleDownloadInput[] = [];
    const { handlers } = await harness(undefined, {
      enqueueSingle: async (input) => { seen.push(input); return ['single-cap']; },
    });
    const result = await handlers.get(IPC_CHANNELS.DOWNLOAD_START)?.({ url: atCap, kind: 'video' });
    expect(result).toMatchObject({ accepted: true, enqueued: true, taskIds: ['single-cap'] });
    expect(seen[0]).toEqual({ url: atCap, kind: 'video' });
  });

  it('DOWNLOAD_START still rejects non-http(s) urls', async () => {
    const { handlers } = await harness();
    const channel = handlers.get(IPC_CHANNELS.DOWNLOAD_START);
    await expect(channel?.({ url: 'ftp://example.org/v', kind: 'video' }))
      .rejects.toThrow(/http\(s\) url/);
    await expect(channel?.({ url: 'file:///C:/Windows/system32', kind: 'video' }))
      .rejects.toThrow(/http\(s\) url/);
  });

  it('URL_SUPPORT_CHECK rejects a url above the same cap and never echoes it', async () => {
    const { handlers } = await harness();
    const error = await handlers.get(IPC_CHANNELS.URL_SUPPORT_CHECK)?.({ url: overCap })
      .then(() => null, (e: Error) => e);
    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/bounded string url/);
    expect(error?.message).not.toContain(overCap);
  });

  it('URL_SUPPORT_CHECK accepts a url exactly at the cap and pre-checks it', async () => {
    const { handlers } = await harness(undefined, { siteSupport: supportPort() });
    const result = await handlers.get(IPC_CHANNELS.URL_SUPPORT_CHECK)?.({ url: atCap }) as {
      url: string; state: string; blocks: boolean;
    };
    expect(result).toMatchObject({ url: atCap, state: 'SUPPORTED', blocks: false });
  });

  it('URL_SUPPORT_CHECK still rejects non-http(s) urls', async () => {
    const { handlers } = await harness();
    await expect(handlers.get(IPC_CHANNELS.URL_SUPPORT_CHECK)?.({ url: 'ftp://example.org/v' }))
      .rejects.toThrow(/http\(s\) url/);
  });
});

describe('m5 ipc · removing a task together with its local files (D-87)', () => {
  it('recycles exactly this task artifacts, then removes the record', async () => {
    const seen: string[][] = [];
    const records = [
      // D-203: a withFiles removal is only judgeable with a usable request —
      // the roots (C:/V) make the recorded artifacts contained.
      record('t1', { state: 'Completed', artifacts: ['C:/V/a.mp4', 'C:/V/a.vtt'], request: REQUEST }),
      record('t2', { state: 'Completed' }),
    ];
    const { handlers, calls } = await harness(records, {
      trashFiles: { trash: async (paths) => { seen.push([...paths]); return [...paths]; } },
    });
    const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({
      taskId: 't1', action: 'remove', withFiles: true,
    }) as TaskDetailResult;
    expect(seen).toEqual([['C:/V/a.mp4', 'C:/V/a.vtt']]);
    expect(calls).toEqual(['remove']);
    expect(result.ok).toBe(true);
  });

  it('D-291 · a removed record discards its managed per-task temp dir', async () => {
    const removed: string[] = [];
    const records = [record('t1', {
      state: 'Canceled',
      artifacts: [],
      request: { ...REQUEST, paths: { ...REQUEST.paths, tempDir: 'C:/Data/work/t1' } },
    })];
    const { handlers } = await harness(records, {
      tempDirIo: {
        lstat: async () => ({ isSymbolicLink: () => false, isDirectory: () => true }),
        realpath: async (path) => path,
        readdir: async () => [],
        rmdir: async () => {},
        rm: async (path) => { removed.push(path); },
      },
    });
    const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({ taskId: 't1', action: 'remove' });
    expect(result).toMatchObject({ ok: true });
    expect(removed).toEqual(['C:/Data/work/t1']);
  });

  it('D-291 · a non-managed temp dir (user choice) is never touched', async () => {
    const removed: string[] = [];
    const records = [record('t1', { state: 'Canceled', artifacts: [] })];
    const { handlers } = await harness(records, {
      tempDirIo: {
        lstat: async () => ({ isSymbolicLink: () => false, isDirectory: () => true }),
        realpath: async (path) => path,
        readdir: async () => [],
        rmdir: async () => {},
        rm: async (path) => { removed.push(path); },
      },
    });
    const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({ taskId: 't1', action: 'remove' });
    expect(result).toMatchObject({ ok: true });
    // REQUEST.paths.tempDir = 'C:/temp/t1' — the user's own folder, not ours.
    expect(removed).toEqual([]);
  });

  it('keeps the record when the recycle bin handled only part of the files', async () => {
    const records = [record('t1', { state: 'Completed', artifacts: ['C:/V/a.mp4', 'C:/V/b.vtt'], request: REQUEST })];
    const { handlers, calls } = await harness(records, {
      trashFiles: { trash: async (paths) => paths.slice(0, 1) },
    });
    const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({
      taskId: 't1', action: 'remove', withFiles: true,
    }) as { ok: boolean; code: string };
    expect(result.ok).toBe(false);
    expect(result.code).toBe('ERROR');
    expect(calls).toHaveLength(0);
  });

  it('D-203 · request-less record: the whole withFiles batch is refused, record kept', async () => {
    const seen: string[][] = [];
    const records = [record('t1', { state: 'Completed', artifacts: ['C:/V/a.mp4'] })];
    const { handlers, calls } = await harness(records, {
      trashFiles: { trash: async (paths) => { seen.push([...paths]); return [...paths]; } },
    });
    const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({
      taskId: 't1', action: 'remove', withFiles: true,
    }) as Record<string, unknown>;
    expect(result['ok']).toBe(false);
    expect(result['code']).toBe('FILE_DELETE_FAILED');
    expect(result['failureKind']).toBe('file-cleanup');
    expect(String(result['reason'])).toContain('无法验证产物文件归属');
    expect(seen).toEqual([]);          // the recycle port is never reached
    expect(calls).toHaveLength(0);     // the record is NOT removed
  });

  it('refuses withFiles for other actions and rejects non-boolean values', async () => {
    const { handlers } = await harness(undefined, {
      trashFiles: { trash: async (paths) => paths },
    });
    const channel = handlers.get(IPC_CHANNELS.TASK_ACTION);
    await expect(channel?.({ taskId: 't1', action: 'cancel', withFiles: true }))
      .rejects.toThrow(/withFiles requires action=remove/);
    await expect(channel?.({ taskId: 't1', action: 'remove', withFiles: 'yes' }))
      .rejects.toThrow(/withFiles must be a boolean/);
  });

  it('deletes nothing when no recycle port is wired into the build', async () => {
    const { handlers, calls } = await harness();
    const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({
      taskId: 't1', action: 'remove', withFiles: true,
    }) as { ok: boolean; code: string };
    expect(result).toMatchObject({ ok: false, code: 'SHELL_UNAVAILABLE' });
    expect(calls).toHaveLength(0);
  });
});

describe('m5 ipc · private mode setting (D-88)', () => {
  it('persists privateMode and reads it back through SETTINGS_GET', async () => {
    const { handlers, deps } = await harness();
    const before = await handlers.get(IPC_CHANNELS.SETTINGS_GET)?.({}) as { privateMode: boolean };
    expect(before.privateMode).toBe(false);
    const updated = await handlers.get(IPC_CHANNELS.SETTINGS_SET)?.({ privateMode: true }) as { privateMode: boolean };
    expect(updated.privateMode).toBe(true);
    expect(deps.config.get('general', 'privateMode')).toBe(true);
  });

  it('rejects a non-boolean privateMode', async () => {
    const { handlers } = await harness();
    await expect(handlers.get(IPC_CHANNELS.SETTINGS_SET)?.({ privateMode: 'yes' }))
      .rejects.toThrow(/invalid privateMode/);
  });
});

describe('m5 ipc · download location (D-98)', () => {
  // D-117: the shipped default now lives in the real Windows Videos folder.
  const expand = (raw: string): string => raw
    .split('%USERVIDEOS%').join('C:/Users/leo/Videos')
    .split('%USERPROFILE%').join('C:/Users/leo');

  function withPicker(result: { path: string | null; error: string | null }) {
    const picked: Array<{ kind: string; startAt: string }> = [];
    const opened: string[] = [];
    return {
      picked,
      opened,
      port: {
        pick: async (kind: 'video' | 'audio', startAt: string) => {
          picked.push({ kind, startAt });
          return result;
        },
        open: async (path: string) => { opened.push(path); },
      },
    };
  }

  it('returns the expanded defaults through SETTINGS_GET, never an empty string', async () => {
    const { handlers } = await harness(undefined, { expandPath: expand });
    const settings = await handlers.get(IPC_CHANNELS.SETTINGS_GET)?.({}) as { videoDir: string; audioDir: string };
    expect(settings.videoDir).toBe('C:/Users/leo/Videos/YTVDLT');
    expect(settings.audioDir).toBe('C:/Users/leo/Videos/YTVDLT/Audio');
  });

  it('persists a picked folder and echoes the new resolved path', async () => {
    const picker = withPicker({ path: 'D:/Video', error: null });
    const { handlers, deps } = await harness(undefined, { expandPath: expand, pathPicker: picker.port });
    const result = await handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'pick', kind: 'video' }) as {
      ok: boolean; path: string; paths: { videoDir: string };
    };
    expect(result.ok).toBe(true);
    expect(result.path).toBe('D:/Video');
    expect(result.paths.videoDir).toBe('D:/Video');
    expect(deps.config.get('paths', 'videoDir')).toBe('D:/Video');
    expect(picker.picked[0]?.startAt).toBe('C:/Users/leo/Videos/YTVDLT');
  });

  it('keeps audio and video independent', async () => {
    const picker = withPicker({ path: 'D:/Music', error: null });
    const { handlers, deps } = await harness(undefined, { expandPath: expand, pathPicker: picker.port });
    await handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'pick', kind: 'audio' });
    expect(deps.config.get('paths', 'audioDir')).toBe('D:/Music');
    expect(deps.config.get('paths', 'videoDir')).toBe('%USERVIDEOS%/YTVDLT');
  });

  it('treats a cancelled dialog as "no change", not as an error', async () => {
    const picker = withPicker({ path: null, error: null });
    const { handlers, deps } = await harness(undefined, { expandPath: expand, pathPicker: picker.port });
    const result = await handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'pick', kind: 'video' }) as {
      ok: boolean; canceled: boolean; error: string | null;
    };
    expect(result.ok).toBe(false);
    expect(result.canceled).toBe(true);
    expect(result.error).toBeNull();
    expect(deps.config.get('paths', 'videoDir')).toBe('%USERVIDEOS%/YTVDLT');
  });

  it('refuses to save a folder that is not writable', async () => {
    const picker = withPicker({ path: null, error: '该文件夹不可写：C:/Windows/System32' });
    const { handlers, deps } = await harness(undefined, { expandPath: expand, pathPicker: picker.port });
    const result = await handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'pick', kind: 'video' }) as {
      ok: boolean; canceled: boolean; error: string | null;
    };
    expect(result.ok).toBe(false);
    expect(result.canceled).toBe(false);
    expect(result.error).toContain('不可写');
    expect(deps.config.get('paths', 'videoDir')).toBe('%USERVIDEOS%/YTVDLT');
  });

  // P2-2 (D-193 未覆盖③): the containment gate trusts only specific roots, so
  // a drive root stored here would fail every later download. The pick boundary
  // refuses it with the SAME predicate (`isSpecificRoot`) and a stable code.
  it('refuses a drive root picked as the download directory and writes nothing', async () => {
    const picker = withPicker({ path: 'C:\\', error: null });
    const { handlers, deps } = await harness(undefined, { expandPath: expand, pathPicker: picker.port });
    const result = await handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'pick', kind: 'video' }) as {
      ok: boolean; canceled: boolean; code: string; error: string | null;
    };
    expect(result.ok).toBe(false);
    expect(result.canceled).toBe(false);
    expect(result.code).toBe('PATH_ROOT_NOT_SPECIFIC');
    expect(result.error).toContain('盘符根');
    expect(deps.config.get('paths', 'videoDir')).toBe('%USERVIDEOS%/YTVDLT');
  });

  it('refuses every drive-root spelling, on either kind, without touching the config', async () => {
    for (const spelling of ['C:', 'C:/']) {
      const picker = withPicker({ path: spelling, error: null });
      const { handlers, deps } = await harness(undefined, { expandPath: expand, pathPicker: picker.port });
      const result = await handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'pick', kind: 'audio' }) as {
        ok: boolean; code: string;
      };
      expect(result.ok).toBe(false);
      expect(result.code).toBe('PATH_ROOT_NOT_SPECIFIC');
      expect(deps.config.get('paths', 'audioDir')).toBe('%USERVIDEOS%/YTVDLT/Audio');
    }
  });

  it('still saves a normal folder — a bare UNC share root is refused, a share subfolder is not', async () => {
    const refused = withPicker({ path: '\\\\host\\share', error: null });
    const first = await harness(undefined, { expandPath: expand, pathPicker: refused.port });
    const result = await first.handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'pick', kind: 'video' }) as {
      ok: boolean; code: string;
    };
    expect(result.ok).toBe(false);
    expect(result.code).toBe('PATH_ROOT_NOT_SPECIFIC');
    expect(first.deps.config.get('paths', 'videoDir')).toBe('%USERVIDEOS%/YTVDLT');

    const saved = withPicker({ path: '\\\\host\\share\\videos', error: null });
    const second = await harness(undefined, { expandPath: expand, pathPicker: saved.port });
    const ok = await second.handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'pick', kind: 'video' }) as {
      ok: boolean; path: string;
    };
    expect(ok.ok).toBe(true);
    expect(ok.path).toBe('\\\\host\\share\\videos');
    expect(second.deps.config.get('paths', 'videoDir')).toBe('\\\\host\\share\\videos');
  });

  it('resets to the shipped default token', async () => {
    const picker = withPicker({ path: 'D:/Video', error: null });
    const { handlers, deps } = await harness(undefined, { expandPath: expand, pathPicker: picker.port });
    await handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'pick', kind: 'video' });
    const result = await handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'reset', kind: 'video' }) as {
      ok: boolean; path: string;
    };
    expect(result.ok).toBe(true);
    expect(deps.config.get('paths', 'videoDir')).toBe('%USERVIDEOS%/YTVDLT');
    expect(result.path).toBe('C:/Users/leo/Videos/YTVDLT');
  });

  it('opens the resolved folder through the picker port', async () => {
    const picker = withPicker({ path: null, error: null });
    const { handlers } = await harness(undefined, { expandPath: expand, pathPicker: picker.port });
    await handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'open', kind: 'audio' });
    expect(picker.opened).toEqual(['C:/Users/leo/Videos/YTVDLT/Audio']);
  });

  it('rejects an unknown action or kind', async () => {
    const picker = withPicker({ path: 'D:/x', error: null });
    const { handlers } = await harness(undefined, { expandPath: expand, pathPicker: picker.port });
    await expect(handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'rm -rf', kind: 'video' }))
      .rejects.toThrow(/unknown path action/);
    await expect(handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'pick', kind: 'music' }))
      .rejects.toThrow(/video\|audio/);
  });

  it('reports a disabled picker instead of pretending to save', async () => {
    const { handlers } = await harness(undefined, { expandPath: expand });
    const result = await handlers.get(IPC_CHANNELS.PATH_ACTION)?.({ action: 'pick', kind: 'video' }) as {
      ok: boolean; error: string;
    };
    expect(result.ok).toBe(false);
    expect(result.error).toContain('不支持');
  });
});

describe('D-109 · the list DTO carries a stable bucket, the detail DTO keeps the raw error', () => {
  const appError = (code: ErrorCode): AppError => ({
    code,
    message: '请求过于频繁，请稍后重试',
    detail: 'C://Users//leolee//AppData//logs//yt-dlp.err: HTTP Error 429',
    retryable: true,
    report: '{"url":"https://example.org/watch?v=abc&token=***REDACTED***"}',
  });

  it('projects failureKind from the code, and null when the record has no error', () => {
    expect(toTaskListItem(record('t1')).failureKind).toBeNull();
    expect(toTaskListItem(record('t2', {
      state: 'Error', error: appError('HTTP_429'),
    })).failureKind).toBe('service');
    expect(toTaskListItem(record('t3', {
      state: 'Error', error: appError('UNKNOWN'),
    })).failureKind).toBe('unknown');
    expect(toTaskListItem(record('t4', {
      state: 'Canceled', error: appError('HTTP_429'),
    })).failureKind).toBe('service'); // the renderer still gates on state === 'Error'
  });

  it('never ships a localized sentence, a raw stderr path or the signed URL', () => {
    const dto = toTaskListItem(record('t5', {
      state: 'Error', error: appError('HTTP_403'),
    }));
    expect(dto.failureKind).toBe('forbidden');
    const wire = JSON.stringify(dto);
    expect(wire).not.toContain('SUPERSECRET');
    expect(wire).not.toContain('yt-dlp.err');
    expect(wire).not.toContain('C://Users');
    expect(wire).not.toContain('请求过于频繁');
    expect(wire).not.toContain('无法访问该内容');
    expect(wire).toContain('"errorCode":"HTTP_403"'); // technical info is preserved
  });

  it('the detail view still exposes the full error code / message / artifacts / log path', () => {
    const detail = toTaskDetail(record('t6', {
      state: 'Error',
      artifacts: ['C:/out/video.mp4'],
      error: appError('HTTP_403'),
    }));
    expect(detail.errorCode).toBe('HTTP_403');
    expect(detail.errorMessage).toBe('请求过于频繁，请稍后重试');
    expect(detail.artifacts).toEqual(['C:/out/video.mp4']);
    expect(detail.url).toBe(maskUrlSecrets(SIGNED_URL));
    expect(detail.url).not.toContain('SUPERSECRET');
    // The brief is a list-only projection: the detail shape is unchanged.
    expect(Object.keys(detail)).not.toContain('failureKind');
  });
});

/**
 * D-114: the renderer asks the MAIN process which build it is, instead of
 * trusting a `?v=` query parameter that any navigation can drop (and that a
 * hard-coded literal used to fake). These tests pin the wire shape and the
 * "no reliable version" answer, which the UI renders as `v—`.
 */
describe('m5 ipc · APP_INFO (D-114)', () => {
  it('answers with the injected build identity', async () => {
    const { handlers } = await harness(undefined, {
      appInfo: { version: '0.2.6', name: 'YTVDLT', packaged: true },
    });
    const info = await handlers.get(IPC_CHANNELS.APP_INFO)?.({}) as {
      version: string; name: string; packaged: boolean;
    };
    expect(info).toEqual({ version: '0.2.6', name: 'YTVDLT', packaged: true });
  });

  it('admits it does not know instead of inventing a version', async () => {
    const { handlers } = await harness(undefined, {});
    const info = await handlers.get(IPC_CHANNELS.APP_INFO)?.({}) as { version: string };
    expect(info.version).toBe('');
  });

  it('accepts no payload keys at all', async () => {
    const { handlers } = await harness(undefined, {
      appInfo: { version: '0.2.6', name: 'YTVDLT', packaged: false },
    });
    await expect(handlers.get(IPC_CHANNELS.APP_INFO)?.({ version: '9.9.9' }))
      .rejects.toThrow(/payload key not allowed/);
  });
});

describe('m5 ipc · TASK_LIST stage passthrough (D-115)', () => {
  it('forwards the recorded stage and keeps null when there is none', async () => {
    const merged = record('t-stage', { state: 'Running' });
    merged.lastStage = 'merging';
    const plain = record('t-none', { state: 'Running' });
    const { handlers } = await harness([merged, plain]);
    const result = await handlers.get(IPC_CHANNELS.TASK_LIST)?.({ tab: 'all' }) as {
      items: Array<{ id: string; stage?: string | null }>;
    };
    const byId = new Map(result.items.map((item) => [item.id, item.stage]));
    expect(byId.get('t-stage')).toBe('merging');
    expect(byId.get('t-none')).toBeNull();
  });
});

/**
 * D-166 follow-up: the settings toggle must show the REAL HKCU Run state, not
 * the `general.autostart` config mirror — a registry cleaner or a manual
 * `reg delete` can remove the entry behind the app's back. Pinned here:
 *   - the registry read wins and a confirmed mismatch reconciles the mirror;
 *   - an absent port (non-Windows / test builds) or a failing `read()` falls
 *     back to the config value and SETTINGS_GET still resolves;
 *   - SETTINGS_SET keeps writing the registry first, then the mirror.
 */
describe('m5 ipc · autostart shows the registry truth (D-166 follow-up)', () => {
  /** Minimal `ISystemStartupPort` double with a scripted `read()`. */
  function startupPort(options: {
    read: () => Promise<boolean>;
    apply?: (enabled: boolean) => Promise<{ ok: boolean; reason?: string }>;
  }): ISystemStartupPort {
    return {
      apply: options.apply ?? (async () => ({ ok: true })),
      read: options.read,
    };
  }

  it('shows the registry state and reconciles the stale config mirror', async () => {
    const { handlers, deps } = await harness([], {
      systemStartup: startupPort({ read: async () => true }),
    });
    const setDomain = vi.spyOn(deps.config, 'setDomain');
    const settings = await handlers.get(IPC_CHANNELS.SETTINGS_GET)?.({}) as { autostart: boolean };
    expect(settings.autostart).toBe(true);
    // The mirror was stale (config default `false`) — reconciled to the truth.
    expect(setDomain).toHaveBeenCalledWith('general', { autostart: true });
    expect(deps.config.get('general', 'autostart')).toBe(true);
  });

  it('shows a removed registry entry as off and reconciles the mirror too', async () => {
    const { handlers, deps } = await harness([], {
      systemStartup: startupPort({ read: async () => false }),
    });
    await deps.config.set('general', 'autostart', true);
    const settings = await handlers.get(IPC_CHANNELS.SETTINGS_GET)?.({}) as { autostart: boolean };
    expect(settings.autostart).toBe(false);
    expect(deps.config.get('general', 'autostart')).toBe(false);
  });

  it('still shows the registry value when the reconciliation write-back fails', async () => {
    const { handlers, deps } = await harness([], {
      systemStartup: startupPort({ read: async () => true }),
    });
    vi.spyOn(deps.config, 'setDomain').mockRejectedValue(new Error('read-only config'));
    const settings = await handlers.get(IPC_CHANNELS.SETTINGS_GET)?.({}) as { autostart: boolean };
    expect(settings.autostart).toBe(true);
  });

  it('falls back to the config value and still resolves when read() throws', async () => {
    const { handlers, deps } = await harness([], {
      systemStartup: startupPort({ read: async () => { throw new Error('reg exited 1'); } }),
    });
    await deps.config.set('general', 'autostart', true);
    const setDomain = vi.spyOn(deps.config, 'setDomain');
    const settings = await handlers.get(IPC_CHANNELS.SETTINGS_GET)?.({}) as { autostart: boolean };
    expect(settings.autostart).toBe(true);
    // Unknown state is never reconciled — a guess would make config lie twice.
    expect(setDomain).not.toHaveBeenCalled();
  });

  it('falls back to the config mirror when the port is absent (non-Windows builds)', async () => {
    const { handlers, deps } = await harness([]);
    await deps.config.set('general', 'autostart', true);
    const settings = await handlers.get(IPC_CHANNELS.SETTINGS_GET)?.({}) as { autostart: boolean };
    expect(settings.autostart).toBe(true);
  });

  it('SETTINGS_SET keeps the registry-first order and the mirror follows', async () => {
    const applied: boolean[] = [];
    const { handlers, deps } = await harness([], {
      systemStartup: startupPort({
        read: async () => applied[applied.length - 1] === true,
        apply: async (enabled) => { applied.push(enabled); return { ok: true }; },
      }),
    });
    const snapshot = await handlers.get(IPC_CHANNELS.SETTINGS_SET)?.({ autostart: true }) as { autostart: boolean };
    expect(applied).toEqual([true]);
    expect(snapshot.autostart).toBe(true);
    expect(deps.config.get('general', 'autostart')).toBe(true);
  });

  it('refuses to flip the mirror when the registry write fails', async () => {
    const { handlers, deps } = await harness([], {
      systemStartup: startupPort({
        read: async () => false,
        apply: async () => ({ ok: false, reason: 'reg exited 1' }),
      }),
    });
    await expect(handlers.get(IPC_CHANNELS.SETTINGS_SET)?.({ autostart: true }))
      .rejects.toThrow(/autostart failed/);
    expect(deps.config.get('general', 'autostart')).toBe(false);
  });
});

/**
 * D-173: the clipboard is written by the MAIN process. Since D-170 the session
 * denies every renderer permission (including the `clipboard-sanitized-write`
 * check behind `navigator.clipboard`), so the renderer hands over bounded TEXT
 * and the injected `ClipboardPort` performs the real write. Success/failure is
 * an explicit `{ok}` answer — never a silent void.
 */
describe('m5 ipc · CLIPBOARD_WRITE (D-173)', () => {
  function clipboardPort(write?: (text: string) => Promise<void>): {
    port: ClipboardPort;
    written: string[];
  } {
    const written: string[] = [];
    return {
      written,
      port: { writeText: write ?? (async (text: string) => { written.push(text); }) },
    };
  }

  it('writes the text through the injected port and answers {ok:true}', async () => {
    const fake = clipboardPort();
    const { handlers } = await harness([], { clipboard: fake.port });
    const result = await handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)?.({ text: 'line1\nline2' });
    expect(result).toEqual({ ok: true });
    expect(fake.written).toEqual(['line1\nline2']);
  });

  it('reports CLIPBOARD_UNAVAILABLE when no clipboard port is injected', async () => {
    const { handlers } = await harness([]);
    const result = await handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)?.({ text: 'x' });
    expect(result).toEqual({ ok: false, code: 'CLIPBOARD_UNAVAILABLE' });
    expect(handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)).toBeDefined();
  });

  it('reports CLIPBOARD_WRITE_FAILED when the port rejects', async () => {
    const { handlers } = await harness([], {
      clipboard: clipboardPort(async () => { throw new Error('clipboard busy'); }).port,
    });
    const result = await handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)?.({ text: 'x' });
    expect(result).toEqual({ ok: false, code: 'CLIPBOARD_WRITE_FAILED' });
  });

  it('accepts exactly ONE payload key (text) and nothing else', async () => {
    const fake = clipboardPort();
    const { handlers } = await harness([], { clipboard: fake.port });
    expect(() => validateM5Payload(IPC_CHANNELS.CLIPBOARD_WRITE, { evil: 1 }))
      .toThrow(/key not allowed/);
    expect(() => validateM5Payload(IPC_CHANNELS.CLIPBOARD_WRITE, { text: 'x', extra: 1 }))
      .toThrow(/key not allowed/);
    await expect(handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)?.({ text: 42 }))
      .rejects.toThrow(/bounded text/);
    await expect(handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)?.({}))
      .rejects.toThrow(/bounded text/);
    expect(fake.written).toEqual([]);
  });

  it('rejects a payload above the 1,000,000-char cap', async () => {
    const fake = clipboardPort();
    const { handlers } = await harness([], { clipboard: fake.port });
    await expect(handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)?.({ text: 'x'.repeat(1_000_001) }))
      .rejects.toThrow(/bounded text/);
    expect(fake.written).toEqual([]);
  });

  it('accepts a payload exactly at the cap and an empty string', async () => {
    const fake = clipboardPort();
    const { handlers } = await harness([], { clipboard: fake.port });
    const atCap = await handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)?.({ text: 'x'.repeat(1_000_000) });
    expect(atCap).toEqual({ ok: true });
    const empty = await handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)?.({ text: '' });
    expect(empty).toEqual({ ok: true });
  });
});

/**
 * external online audit P2 · 单删无痕记录的封面当场回收（TASK_ACTION remove）。
 *
 * 关窗清理（D-252）之外的第二条回收触发：privateMode 记录被用户单独删除且
 * `queue.remove` 成功时， handler 立即调用与关窗同款的 `purgeCovers([id])` ——
 * 同一套独占判定（陈旧记账不拦截、活引用保留）、trash 端口与标记先行守卫，
 * 不另造删除原语。普通记录的删除行为零变化；删除失败不触发。
 */
describe('external online audit P2 · 单删无痕记录的封面当场回收', () => {
  const COVER_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const noopLogger: ILogger = {
    log: async () => undefined, info: async () => undefined, warn: async () => undefined,
    error: async () => undefined, logArgv: () => undefined,
    writeCrashReport: async () => '', exportLogs: async () => '',
  };

  /** Seeds a real cover-cache dir with one index entry and its bytes. */
  function seedCover(dir: string, name: string, taskIds: readonly string[]): void {
    writeFileSync(join(dir, name), COVER_PNG);
    writeFileSync(join(dir, 'index.json'), JSON.stringify({
      version: 1,
      entries: { [name]: { bytes: COVER_PNG.byteLength, lastUsedAt: Date.now(), taskIds: [...taskIds] } },
      lastPrunedAt: null,
    }));
  }

  function coverDir(): string {
    return mkdtempSync(join(tmpdir(), 'ytvdlt-single-purge-'));
  }

  /** A taskDetail that actually takes the record out of the queue's list. */
  const removingDetail = (records: TaskRecord[]) => ({
    async perform(taskId: string, action: TaskDetailAction): Promise<TaskDetailResult> {
      if (action === 'remove') {
        const index = records.findIndex((item) => item.id === taskId);
        if (index >= 0) records.splice(index, 1);
      }
      return { action, ok: true, code: 'OK', message: '' };
    },
  });

  it('removing a private-mode record recycles its exclusively owned cover at once', async () => {
    const dir = coverDir();
    const name = `${createHash('sha1').update('https://cdn.example/private-only.png').digest('hex')}.png`;
    seedCover(dir, name, ['p1']);
    const trashed: string[] = [];
    const records = [record('p1', { state: 'Completed', privateMode: true })];
    const { handlers } = await harness(records, {
      taskDetail: removingDetail(records),
      thumbnails: createThumbnailCache({
        dir,
        logger: noopLogger,
        liveTaskIds: () => records.map((item) => item.id),
        trash: async (path) => {
          trashed.push(path);
          renameSync(path, `${path}.trashed`); // fake recycle bin: never unlink
          return true;
        },
      }),
    });

    const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({ taskId: 'p1', action: 'remove' }) as { ok: boolean };
    expect(result.ok).toBe(true);
    expect(trashed).toEqual([join(dir, name)]);
    expect(existsSync(join(dir, name))).toBe(false);
  });

  it('the cover shared with a still-live task is kept (live guard)', async () => {
    const dir = coverDir();
    const name = `${createHash('sha1').update('https://cdn.example/single-shared.png').digest('hex')}.png`;
    seedCover(dir, name, ['p1', 'n1']);
    const trashed: string[] = [];
    const records = [
      record('p1', { state: 'Completed', privateMode: true }),
      record('n1', { state: 'Completed' }),
    ];
    const { handlers } = await harness(records, {
      taskDetail: removingDetail(records),
      thumbnails: createThumbnailCache({
        dir,
        logger: noopLogger,
        liveTaskIds: () => records.map((item) => item.id),
        trash: async (path) => {
          trashed.push(path);
          renameSync(path, `${path}.trashed`);
          return true;
        },
      }),
    });

    const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({ taskId: 'p1', action: 'remove' }) as { ok: boolean };
    expect(result.ok).toBe(true);
    expect(trashed).toEqual([]); // n1's card still needs the cover
    expect(existsSync(join(dir, name))).toBe(true);
  });

  it('a plain record removal keeps the exact previous behaviour (forget, no purge)', async () => {
    const forgotten: string[] = [];
    const purged: string[][] = [];
    const records = [record('t9', { state: 'Completed', privateMode: false })];
    const { handlers } = await harness(records, {
      thumbnails: {
        pathOf: () => null,
        forget: (taskId) => { forgotten.push(taskId); },
        purgeCovers: async (ids) => {
          purged.push([...ids]);
          return { marked: 0, removed: 0, failed: 0, keptReferenced: 0, deferred: 0 };
        },
      },
    });

    const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({ taskId: 't9', action: 'remove' }) as { ok: boolean };
    expect(result.ok).toBe(true);
    expect(forgotten).toEqual(['t9']); // the pre-P2 behaviour is untouched
    expect(purged).toEqual([]);       // and no cover purge is triggered
  });

  it('a failed removal never triggers the cover purge (even for a private record)', async () => {
    const purged: string[][] = [];
    const records = [record('p1', { state: 'Completed', privateMode: true })];
    const { handlers } = await harness(records, {
      taskDetail: {
        async perform(taskId: string, action: TaskDetailAction): Promise<TaskDetailResult> {
          return { action, ok: false, code: 'ERROR', message: 'snapshot write failed' };
        },
      },
      thumbnails: {
        pathOf: () => null,
        purgeCovers: async (ids) => {
          purged.push([...ids]);
          return { marked: 0, removed: 0, failed: 0, keptReferenced: 0, deferred: 0 };
        },
      },
    });

    const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({ taskId: 'p1', action: 'remove' }) as { ok: boolean };
    expect(result.ok).toBe(false);
    expect(purged).toEqual([]);
  });

  it('the withFiles removal path purges a private record\'s cover too', async () => {
    const forgotten: string[] = [];
    const purged: string[][] = [];
    // D-203: a withFiles removal needs a usable request for its roots; the
    // record carries no artifacts, so the recycle port runs on an empty batch.
    const records = [record('p1', { state: 'Completed', privateMode: true, request: REQUEST, artifacts: [] })];
    const { handlers } = await harness(records, {
      trashFiles: { trash: async (paths) => [...paths] },
      thumbnails: {
        pathOf: () => null,
        forget: (taskId) => { forgotten.push(taskId); },
        purgeCovers: async (ids) => {
          purged.push([...ids]);
          return { marked: 0, removed: 0, failed: 0, keptReferenced: 0, deferred: 0 };
        },
      },
    });

    const result = await handlers.get(IPC_CHANNELS.TASK_ACTION)?.({
      taskId: 'p1', action: 'remove', withFiles: true,
    }) as { ok: boolean };
    expect(result.ok).toBe(true);
    expect(forgotten).toEqual(['p1']);
    expect(purged).toEqual([['p1']]);
  });
});
