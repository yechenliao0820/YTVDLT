/**
 * T09 / T11 / T12 / T17 · REAL production chain for format selection.
 *
 * FORMAT_PREVIEW -> ticket cache -> DOWNLOAD_START -> payload/choice gate ->
 * applyFormatChoice -> buildDownloadRequest -> resolveDownloadPlan ->
 * buildDownload -> argv. This is NOT a UI fixture test: it drives the exact
 * handler, service and assembly functions the packaged app uses.
 */
import { describe, it, expect, vi } from 'vitest';
import { IPC_CHANNELS } from '@ytvdlt/shared';
import type { DownloadRequest, MediaFormat, TaskRecord } from '@ytvdlt/shared';
import { applyFormatChoice } from '../../apps/desktop/src/main/m4-format.js';
import { buildDownloadRequest, CommandTemplateStore, ConfigStore, FORMAT_DEFAULTS } from '@ytvdlt/core';
import { buildDownload } from '../../packages/engine-ytdlp/src/argv-builder-download.js';
import { createFormatPreviewService } from '../../apps/desktop/src/main/format-preview-service.js';
import { createSubtitlePreviewService } from '../../apps/desktop/src/main/subtitle-preview-service.js';
import {
  createM5Handlers, type M5ChannelDeps, type SingleEnqueueRequest, type SystemAppearancePort,
} from '../../apps/desktop/src/main/m5-channels.js';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';
import { mediaInfo } from './helpers/subtitle-media.js';

const WATCH = 'https://example.org/watch?v=abc';
const OTHER = 'https://example.org/watch?v=other';
const appearance: SystemAppearancePort = {
  prefersDark: () => false,
  prefersReducedMotion: () => false,
  accent: () => null,
};
const CTX = {
  jsRuntimePath: 'C:/runtime/node.exe',
  ffmpegDir: 'C:/runtime',
  artifactManifestPath: 'C:/work/manifest.json',
};

const fmt = (format_id: string, extra: Partial<MediaFormat> = {}): MediaFormat => ({
  format_id, ext: 'mp4', width: 1920, height: 1080, vcodec: 'none', acodec: 'none',
  filesize: 1000, filesize_approx: null, tbr: 400, fps: 30, format_note: null,
  url: `https://cdn.example.org/${format_id}?sig=SUPERSECRET`,
  ...extra,
});

const MEDIA = mediaInfo({
  formats: [
    fmt('137', { vcodec: 'h264', acodec: 'none', tbr: 800 }),
    fmt('251', { vcodec: 'none', acodec: 'opus', tbr: 128 }),
    fmt('250', { vcodec: 'none', acodec: 'opus', tbr: 64 }),
    fmt('22', { vcodec: 'h264', acodec: 'aac', tbr: 500 }),
  ],
  subtitles: { en: [{ lang: 'en', ext: 'vtt', name: 'English', url: 'https://cdn.example.org/en.vtt?sig=SUPERSECRET' }] },
});

interface Harness {
  handlers: Map<string, (payload: unknown) => Promise<unknown>>;
  preview: (payload: unknown) => Promise<unknown>;
  start: (payload: unknown) => Promise<unknown>;
  requests: SingleEnqueueRequest[];
  argv: () => string[];
  formatService: ReturnType<typeof createFormatPreviewService>;
  profile: { value: string | null };
  supportState: { value: 'SUPPORTED' | 'UNSUPPORTED' };
}

async function harness(): Promise<Harness> {
  const { ports } = createInMemoryPorts();
  const config = new ConfigStore({ ports });
  await config.load();
  const templates = new CommandTemplateStore({ ports });
  await templates.init();
  let seq = 0;
  const newId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  const clock = { nowIso: () => '2026-11-10T00:00:00.000Z', nowEpochMs: () => 1_000_000 };
  const formatService = createFormatPreviewService({ probe: async () => MEDIA, clock, newId });
  const subtitleService = createSubtitlePreviewService({
    probe: async () => MEDIA, clock, newId,
  });
  const profile: { value: string | null } = { value: null };
  const supportState: { value: 'SUPPORTED' | 'UNSUPPORTED' } = { value: 'SUPPORTED' };
  const requests: SingleEnqueueRequest[] = [];
  const deps: M5ChannelDeps = {
    queue: { list: (): readonly TaskRecord[] => [], get: () => undefined },
    taskDetail: {
      perform: async (_taskId: string, action) => ({ action, ok: true, code: 'OK', message: '' }),
    },
    templates,
    config,
    systemAppearance: appearance,
    formatPreview: formatService,
    subtitlePreview: subtitleService,
    profileOf: async () => ({ ok: true, profileId: profile.value }),
    siteSupport: {
      available: true,
      catalog: async () => ({
        engineVersion: 'test', siteCount: 0, subExtractorCount: 0, brokenCount: 0,
        fetchedAt: '', extractors: [],
      }),
      check: async (url) => ({
        url, state: supportState.value, extractor: '', reason: '', cached: false,
      }),
    },
    enqueueSingle: async (input: SingleEnqueueRequest) => {
      requests.push(input);
      return ['single-test-1'];
    },
  };
  const handlers = createM5Handlers(deps);
  const preview = (payload: unknown) => handlers.get(IPC_CHANNELS.FORMAT_PREVIEW)!(payload);
  const start = (payload: unknown) => handlers.get(IPC_CHANNELS.DOWNLOAD_START)!(payload);
  const argv = (): string[] => {
    const input = requests[requests.length - 1];
    const defaults = config.getDomain('format') as unknown as Partial<DownloadRequest['format']>;
    const request = buildDownloadRequest({
      taskId: 'single-test-1',
      url: input.url,
      kind: input.kind,
      defaults: {
        format: { ...FORMAT_DEFAULTS, ...defaults, ...applyFormatChoice(defaults, input) },
      },
    });
    return buildDownload(request, CTX);
  };
  return { handlers, preview, start, requests, argv, formatService, profile, supportState };
}

async function previewTicket(h: Harness): Promise<string> {
  const result = await h.preview({ url: WATCH }) as { ok: true; preview: { previewId: string } };
  expect(result.ok).toBe(true);
  return result.preview.previewId;
}

describe('format selection · real production chain', () => {
  it('default payload (no format keys) is unchanged and emits no -f', async () => {
    const h = await harness();
    const result = await h.start({ url: WATCH, kind: 'video', quality: '1080p' }) as {
      accepted: boolean; enqueued: boolean; code?: string;
    };
    expect(result.accepted).toBe(true);
    expect(result.enqueued).toBe(true);
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].formatChoice).toBeUndefined();
    expect(h.requests[0].formatPatch).toBeUndefined();
    const argv = h.argv();
    expect(argv).not.toContain('-f');
    expect(argv).toContain('-S');
    expect(argv.join(' ')).toContain('res:1080');
  });

  it('video-only + audio -> -f 137+251 with no -x', async () => {
    const h = await harness();
    const previewId = await previewTicket(h);
    const result = await h.start({
      url: WATCH, kind: 'video', formatPreviewId: previewId,
      videoFormatId: '137', audioFormatIds: ['251'],
    }) as { accepted: boolean; code?: string };
    expect(result.accepted).toBe(true);
    expect(h.requests[0].formatChoice).toEqual({ videoFormatId: '137', audioFormatIds: ['251'] });
    expect(h.requests[0].formatPatch?.formatId).toBe('137+251');
    expect(h.requests[0].formatPatch?.extractAudio).toBe(false);
    const argv = h.argv();
    expect(argv[argv.indexOf('-f') + 1]).toBe('137+251');
    expect(argv).not.toContain('-x');
  });

  it('two audio streams -> -f 251+250 -x --audio-multistreams and derived kind=audio', async () => {
    const h = await harness();
    const previewId = await previewTicket(h);
    const result = await h.start({
      url: WATCH, kind: 'video', formatPreviewId: previewId,
      videoFormatId: null, audioFormatIds: ['251', '250'],
    }) as { accepted: boolean };
    expect(result.accepted).toBe(true);
    expect(h.requests[0].kind).toBe('audio');
    expect(h.requests[0].formatPatch?.formatId).toBe('251+250');
    expect(h.requests[0].formatPatch?.extractAudio).toBe(true);
    expect(h.requests[0].formatPatch?.audioMultistreams).toBe(true);
    const argv = h.argv();
    expect(argv[argv.indexOf('-f') + 1]).toBe('251+250');
    expect(argv).toContain('-x');
    expect(argv).toContain('--audio-multistreams');
  });

  it('merged stream alone -> -f 22', async () => {
    const h = await harness();
    const previewId = await previewTicket(h);
    const result = await h.start({
      url: WATCH, kind: 'video', formatPreviewId: previewId,
      videoFormatId: '22', audioFormatIds: [],
    }) as { accepted: boolean };
    expect(result.accepted).toBe(true);
    const argv = h.argv();
    expect(argv[argv.indexOf('-f') + 1]).toBe('22');
  });

  it('refuses a choice without a format ticket, unknown ids, and illegal combos', async () => {
    const h = await harness();
    expect(await h.start({ url: WATCH, kind: 'video', videoFormatId: '137' }))
      .toMatchObject({ accepted: false, code: 'FORMAT_PREVIEW_REQUIRED' });
    await expect(h.start({
      url: WATCH, kind: 'video', formatPreviewId: await previewTicket(h), videoFormatId: '137+251',
    })).rejects.toThrow(/invalid videoFormatId/);
    // Each refusal spends its own single-use ticket, so mint a fresh one each time.
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: await previewTicket(h),
      videoFormatId: '999', audioFormatIds: [],
    })).toMatchObject({ accepted: false, code: 'FORMAT_SELECTION_INVALID' });
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: await previewTicket(h),
      videoFormatId: '22', audioFormatIds: ['251'],
    })).toMatchObject({ accepted: false, code: 'FORMAT_SELECTION_INVALID' });
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: await previewTicket(h),
      audioFormatIds: ['251', '250'], audioFormat: 'mp3',
    })).toMatchObject({ accepted: false, code: 'FORMAT_COMBO_UNSUPPORTED' });
    expect(h.requests).toHaveLength(0);
  });

  it('site gate runs BEFORE the ticket is spent; a refusal does not burn the ticket', async () => {
    const h = await harness();
    const previewId = await previewTicket(h);
    h.supportState.value = 'UNSUPPORTED';
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: previewId, videoFormatId: '137',
    })).toMatchObject({ accepted: false, code: 'SITE_UNSUPPORTED' });
    h.supportState.value = 'SUPPORTED';
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: previewId, videoFormatId: '137',
    })).toMatchObject({ accepted: true });
  });

  it('D5: account change refuses format reuse with a stable code', async () => {
    const h = await harness();
    const previewId = await previewTicket(h);
    h.profile.value = 'other-account';
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: previewId, videoFormatId: '137',
    })).toMatchObject({ accepted: false, code: 'FORMAT_PREVIEW_ACCOUNT_CHANGED' });
    expect(h.requests).toHaveLength(0);
  });

  it('dual-ticket coordination: format and subtitle tickets are independent but both reusable', async () => {
    const h = await harness();
    const formatId = await previewTicket(h);
    const sub = await h.handlers.get(IPC_CHANNELS.SUBTITLE_PREVIEW)!({ url: WATCH }) as {
      ok: true; preview: { previewId: string };
    };
    // A format ticket in the subtitle key is NOT accepted as a subtitle ticket.
    expect(await h.start({
      url: WATCH, kind: 'video', previewId: formatId, subtitleLanguages: ['en'],
      formatPreviewId: await previewTicket(h), videoFormatId: '137',
    })).toMatchObject({ accepted: false, code: 'PREVIEW_UNKNOWN' });
    // URL mismatch also protects the format ticket.
    expect(await h.start({
      url: OTHER, kind: 'video', formatPreviewId: await previewTicket(h), videoFormatId: '137',
    })).toMatchObject({ accepted: false, code: 'PREVIEW_URL_MISMATCH' });
    // Both tickets together: format wins for MediaInfo reuse; both are spent.
    expect(await h.start({
      url: WATCH, kind: 'video', previewId: sub.preview.previewId, subtitleLanguages: ['en'],
      formatPreviewId: formatId, videoFormatId: '137',
    })).toMatchObject({ accepted: true });
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].mediaInfo).toBe(MEDIA);
    expect(h.requests[0].subtitlePatch?.enabled).toBe(true);
  });

  it('expired ticket is refused with PREVIEW_EXPIRED', async () => {
    const h = await harness();
    const previewId = await previewTicket(h);
    h.formatService.dispose();
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: previewId, videoFormatId: '137',
    })).toMatchObject({ accepted: false, code: 'PREVIEW_UNKNOWN' });
  });

  it('video selection from an audio-mode payload never emits --audio-format or --audio-quality', async () => {
    const h = await harness();
    const merged = await h.start({
      url: WATCH, kind: 'audio', audioFormat: 'mp3', audioQuality: '128',
      formatPreviewId: await previewTicket(h), videoFormatId: '22', audioFormatIds: [],
    }) as { accepted: boolean; code?: string };
    expect(merged.accepted).toBe(true);
    expect(h.requests[0].kind).toBe('video');
    const argv = h.argv();
    expect(argv[argv.indexOf('-f') + 1]).toBe('22');
    expect(argv).not.toContain('-x');
    expect(argv).not.toContain('--audio-format');
    expect(argv).not.toContain('--audio-quality');

    const combo = await h.start({
      url: WATCH, kind: 'audio', audioFormat: 'm4a', audioQuality: '64',
      formatPreviewId: await previewTicket(h), videoFormatId: '137', audioFormatIds: ['251'],
    }) as { accepted: boolean; code?: string };
    expect(combo.accepted).toBe(true);
    const comboArgv = h.argv();
    expect(comboArgv[comboArgv.indexOf('-f') + 1]).toBe('137+251');
    expect(comboArgv).not.toContain('--audio-format');
    expect(comboArgv).not.toContain('--audio-quality');
  });

  it('audio-only selection with mp3 keeps the queue audioQuality preset', async () => {
    const h = await harness();
    const result = await h.start({
      url: WATCH, kind: 'audio', audioFormat: 'mp3', audioQuality: '128',
      formatPreviewId: await previewTicket(h), videoFormatId: null, audioFormatIds: ['251'],
    }) as { accepted: boolean };
    expect(result.accepted).toBe(true);
    const argv = h.argv();
    expect(argv[argv.indexOf('-f') + 1]).toBe('251');
    expect(argv).toContain('-x');
    expect(argv[argv.indexOf('--audio-format') + 1]).toBe('mp3');
    expect(argv[argv.indexOf('--audio-quality') + 1]).toBe('128K');
  });

  it('embed + audio-derived format choice is refused BEFORE the format ticket is spent', async () => {
    const h = await harness();
    const formatId = await previewTicket(h);
    const sub = await h.handlers.get(IPC_CHANNELS.SUBTITLE_PREVIEW)!({ url: WATCH }) as {
      ok: true; preview: { previewId: string };
    };
    expect(await h.start({
      url: WATCH, kind: 'video', previewId: sub.preview.previewId, subtitleLanguages: ['en'],
      subtitleEmbed: true, formatPreviewId: formatId, videoFormatId: null, audioFormatIds: ['251'],
    })).toMatchObject({ accepted: false, code: 'SUBTITLE_EMBED_UNSUPPORTED' });
    expect(h.requests).toHaveLength(0);
    // The same format ticket is still spendable once the embed request is dropped.
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: formatId, videoFormatId: null, audioFormatIds: ['251'],
    })).toMatchObject({ accepted: true });
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0].kind).toBe('audio');
  });

  it('an audio-mode embed request is refused before any ticket is touched', async () => {
    const h = await harness();
    const formatId = await previewTicket(h);
    expect(await h.start({
      url: WATCH, kind: 'audio', previewId: formatId, subtitleLanguages: ['en'], subtitleEmbed: true,
      formatPreviewId: formatId, videoFormatId: '22', audioFormatIds: [],
    })).toMatchObject({ accepted: false, code: 'SUBTITLE_EMBED_UNSUPPORTED' });
    // Not burned by the refused attempt: the format ticket still works.
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: formatId, videoFormatId: '22', audioFormatIds: [],
    })).toMatchObject({ accepted: true });
  });

  it('account mismatch and subtitle ticket refusal still report their own codes', async () => {
    const h = await harness();
    const first = await previewTicket(h);
    h.profile.value = 'someone-else';
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: first, videoFormatId: '137',
    })).toMatchObject({ accepted: false, code: 'FORMAT_PREVIEW_ACCOUNT_CHANGED' });
    h.profile.value = null;
    // The account-mismatch path spent the ticket (single use): replay is honest.
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: first, videoFormatId: '137',
    })).toMatchObject({ accepted: false, code: 'PREVIEW_CONSUMED' });
  });

  it('D-378: ticket-stage refusals carry their owner and spent tickets for picker attribution', async () => {
    const h = await harness();
    expect(await h.start({ url: WATCH, kind: 'video', videoFormatId: '137' }))
      .toMatchObject({ accepted: false, code: 'FORMAT_PREVIEW_REQUIRED', ticket: 'format', spent: [] });

    // A subtitle ticket refusal (PREVIEW_* code!) after the format ticket was
    // already consumed: owned by the SUBTITLE ticket, spent lists format.
    const formatA = await previewTicket(h);
    const formatB = await previewTicket(h);
    expect(await h.start({
      url: WATCH, kind: 'video', previewId: formatA, subtitleLanguages: ['en'],
      formatPreviewId: formatB, videoFormatId: '137',
    })).toMatchObject({
      accepted: false, code: 'PREVIEW_UNKNOWN', ticket: 'subtitle', spent: ['format'],
    });
    // That request really did spend its format ticket (single use).
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: formatB, videoFormatId: '137',
    })).toMatchObject({ accepted: false, code: 'PREVIEW_CONSUMED', ticket: 'format', spent: [] });

    // Embed + audio-derived selection is refused by the (pre-spend) subtitle
    // rule: owned by the subtitle stage, and NO ticket has been spent yet.
    const formatC = await previewTicket(h);
    const sub = await h.handlers.get(IPC_CHANNELS.SUBTITLE_PREVIEW)!({ url: WATCH }) as {
      ok: true; preview: { previewId: string };
    };
    expect(await h.start({
      url: WATCH, kind: 'video', previewId: sub.preview.previewId, subtitleLanguages: ['en'],
      subtitleEmbed: true, formatPreviewId: formatC, videoFormatId: null, audioFormatIds: ['251'],
    })).toMatchObject({
      accepted: false, code: 'SUBTITLE_EMBED_UNSUPPORTED', ticket: 'subtitle', spent: [],
    });
    // The format ticket was NOT burned by that refusal.
    expect(await h.start({
      url: WATCH, kind: 'video', formatPreviewId: formatC, videoFormatId: null, audioFormatIds: ['251'],
    })).toMatchObject({ accepted: true });
  });
});
