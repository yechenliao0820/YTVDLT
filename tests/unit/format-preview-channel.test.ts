/** T06 / T08 / T17 · format preview IPC boundary: keys, URLs, ticket isolation, no leaks. */
import { describe, it, expect, vi } from 'vitest';
import { IPC_CHANNELS } from '@ytvdlt/shared';
import type { MediaFormat, TaskRecord } from '@ytvdlt/shared';
import { CommandTemplateStore, ConfigStore } from '@ytvdlt/core';
import type { TaskDetailAction, TaskDetailResult } from '@ytvdlt/core';
import {
  M5_CHANNELS, createM5Handlers, type M5ChannelDeps, type SystemAppearancePort,
} from '../../apps/desktop/src/main/m5-channels.js';
import { createFormatPreviewService } from '../../apps/desktop/src/main/format-preview-service.js';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';
import { findUrlLeaks, mediaInfo } from './helpers/subtitle-media.js';

const WATCH = 'https://example.org/watch?v=abc';
const OTHER = 'https://example.org/watch?v=other';
const appearance: SystemAppearancePort = {
  prefersDark: () => false,
  prefersReducedMotion: () => false,
  accent: () => null,
};

const fmt = (format_id: string, extra: Partial<MediaFormat> = {}): MediaFormat => ({
  format_id, ext: 'mp4', width: 1920, height: 1080, vcodec: 'h264', acodec: 'none',
  filesize: 1000, filesize_approx: null, tbr: 4000, fps: 30, format_note: null,
  url: 'https://cdn.example.org/video.mp4?token=SUPERSECRET',
  ...extra,
});

async function harness(options: { withService?: boolean } = {}) {
  const { ports } = createInMemoryPorts();
  const config = new ConfigStore({ ports });
  await config.load();
  const templates = new CommandTemplateStore({ ports });
  await templates.init();
  const probe = vi.fn(async () => mediaInfo({
    formats: [fmt('137'), fmt('251', { vcodec: 'none', acodec: 'opus' })],
  }));
  let seq = 0;
  const service = createFormatPreviewService({
    probe,
    clock: { nowIso: () => '2026-11-10T00:00:00.000Z', nowEpochMs: () => 1_000_000 },
    newId: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
  });
  const deps: M5ChannelDeps = {
    queue: { list: (): readonly TaskRecord[] => [], get: () => undefined },
    taskDetail: {
      perform: async (_taskId: string, action: TaskDetailAction): Promise<TaskDetailResult> => ({
        action, ok: true, code: 'OK', message: '',
      }),
    },
    templates,
    config,
    systemAppearance: appearance,
    ...(options.withService === false ? {} : { formatPreview: service }),
  };
  return { handlers: createM5Handlers(deps), service, probe };
}

describe('format preview ipc · channel inventory', () => {
  it('exposes both new channels and keeps them in the shared list', () => {
    expect(M5_CHANNELS).toContain(IPC_CHANNELS.FORMAT_PREVIEW);
    expect(M5_CHANNELS).toContain(IPC_CHANNELS.FORMAT_PREVIEW_CANCEL);
    expect(IPC_CHANNELS.FORMAT_PREVIEW).toBe('ytvdlt:format:preview');
    expect(IPC_CHANNELS.FORMAT_PREVIEW_CANCEL).toBe('ytvdlt:format:previewCancel');
  });

  it('offers no channel that could SPEND a ticket', async () => {
    expect(Object.values(IPC_CHANNELS).filter((channel) => /consume/i.test(channel))).toEqual([]);
    const { handlers } = await harness();
    const formatChannels = [...handlers.keys()].filter((channel) => channel.startsWith('ytvdlt:format:'));
    expect(formatChannels.sort()).toEqual([
      IPC_CHANNELS.FORMAT_PREVIEW,
      IPC_CHANNELS.FORMAT_PREVIEW_CANCEL,
    ].sort());
  });
});

describe('format preview ipc · input validation', () => {
  it('forwards a valid URL and returns the real DTO', async () => {
    const { handlers, probe } = await harness();
    const result = await handlers.get(IPC_CHANNELS.FORMAT_PREVIEW)?.({ url: WATCH }) as {
      ok: true; preview: { previewId: string; formats: unknown[] };
    };
    expect(probe).toHaveBeenCalledWith(WATCH, undefined, expect.anything());
    expect(result.ok).toBe(true);
    expect(result.preview.previewId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.preview.formats).toHaveLength(2);
  });

  it('rejects any key the renderer is not allowed to send', async () => {
    const { handlers } = await harness();
    const preview = handlers.get(IPC_CHANNELS.FORMAT_PREVIEW);
    for (const payload of [
      { url: WATCH, mediaInfo: {} },
      { url: WATCH, formats: [] },
      { url: WATCH, videoFormatId: '137' },
      { url: WATCH, argv: ['-f', '137'] },
      { url: WATCH, paths: { videoDir: 'C:/x' } },
    ]) {
      await expect(preview?.(payload)).rejects.toThrow(/payload key not allowed/);
    }
  });

  it('rejects non-http(s), non-string, empty and over-long URLs', async () => {
    const { handlers, probe } = await harness();
    const preview = handlers.get(IPC_CHANNELS.FORMAT_PREVIEW);
    for (const url of ['file:///C:/x.txt', 'javascript:alert(1)', 42, '   ', `https://example.org/${'a'.repeat(2100)}`]) {
      await expect(preview?.({ url })).rejects.toThrow(/invalid|http\(s\)|string url/);
    }
    expect(probe).not.toHaveBeenCalled();
  });

  it('releases the superseded ticket when a new preview replaces it', async () => {
    const { handlers, service } = await harness();
    const preview = handlers.get(IPC_CHANNELS.FORMAT_PREVIEW);
    const first = await preview?.({ url: WATCH }) as { preview: { previewId: string } };
    const second = await preview?.({ url: OTHER, previousPreviewId: first.preview.previewId }) as {
      preview: { previewId: string };
    };
    expect(service.consume(first.preview.previewId, WATCH)).toEqual({ ok: false, code: 'PREVIEW_UNKNOWN' });
    expect(service.consume(second.preview.previewId, OTHER).ok).toBe(true);
  });

  it('cancels a live ticket and reports a second cancel honestly', async () => {
    const { handlers } = await harness();
    const preview = await handlers.get(IPC_CHANNELS.FORMAT_PREVIEW)?.({ url: WATCH }) as {
      preview: { previewId: string };
    };
    const cancel = handlers.get(IPC_CHANNELS.FORMAT_PREVIEW_CANCEL);
    await expect(cancel?.({ previewId: preview.preview.previewId }))
      .resolves.toEqual({ ok: true, canceled: true });
    await expect(cancel?.({ previewId: preview.preview.previewId }))
      .resolves.toEqual({ ok: true, canceled: false });
  });
});

describe('format preview ipc · no service / no leaks', () => {
  it('answers PREVIEW_UNAVAILABLE instead of falling back to a fixture', async () => {
    const { handlers, probe } = await harness({ withService: false });
    expect(await handlers.get(IPC_CHANNELS.FORMAT_PREVIEW)?.({ url: WATCH }))
      .toEqual({ ok: false, code: 'PREVIEW_UNAVAILABLE', message: '当前构建未启用格式预览' });
    expect(await handlers.get(IPC_CHANNELS.FORMAT_PREVIEW_CANCEL)?.({
      previewId: '00000000-0000-4000-8000-000000000001',
    })).toEqual({ ok: false, canceled: false });
    expect(probe).not.toHaveBeenCalled();
  });

  it('the DTO returned to the renderer contains no signed URL or credential', async () => {
    const { handlers } = await harness();
    const result = await handlers.get(IPC_CHANNELS.FORMAT_PREVIEW)?.({ url: WATCH });
    expect(findUrlLeaks(result)).toEqual([]);
    const serialised = JSON.stringify(result);
    for (const secret of ['SUPERSECRET', 'cdn.example.org', 'webpage_url', 'thumbnail', '"url"']) {
      expect(serialised).not.toContain(secret);
    }
  });
});
