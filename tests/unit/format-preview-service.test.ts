/** T10 / T13 / T17 · live format preview service: account keys, error folding, abort. */
import { describe, it, expect, vi } from 'vitest';
import type { MediaFormat } from '@ytvdlt/shared';
import {
  createFormatPreviewService, normalizePreviewUrl,
  type FormatPreviewServiceOptions,
} from '../../apps/desktop/src/main/format-preview-service.js';
import { findUrlLeaks, mediaInfo } from './helpers/subtitle-media.js';

const WATCH = 'https://example.org/watch?v=abc';
const OTHER = 'https://example.org/watch?v=other';

const fmt = (format_id: string, extra: Partial<MediaFormat> = {}): MediaFormat => ({
  format_id, ext: 'mp4', width: 1920, height: 1080, vcodec: 'avc1', acodec: 'none',
  filesize: 1000, filesize_approx: null, tbr: 4000, fps: 30, format_note: null,
  url: 'https://cdn.example.org/video.mp4?token=SUPERSECRET',
  ...extra,
});

function harness(overrides: Partial<FormatPreviewServiceOptions> = {}) {
  const media = mediaInfo({
    formats: [
      fmt('137', { vcodec: 'h264', acodec: 'none', tbr: 800 }),
      fmt('251', { vcodec: 'none', acodec: 'opus', tbr: 128 }),
      fmt('22', { vcodec: 'h264', acodec: 'aac', tbr: 500 }),
    ],
  });
  let now = 1_000_000;
  const clock = {
    nowIso: () => new Date(now).toISOString(),
    nowEpochMs: () => now,
    advance: (ms: number) => { now += ms; },
  };
  const probe = vi.fn(async () => media);
  const logs: Array<Record<string, unknown>> = [];
  let seq = 0;
  const service = createFormatPreviewService({
    probe,
    clock,
    newId: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
    logger: { info: async (_scope, _message, data) => { logs.push(data ?? {}); } },
    ...overrides,
  });
  return { service, probe, clock, media, logs };
}

describe('format preview service · happy path', () => {
  it('returns a whitelisted DTO and keeps the full MediaInfo for consume()', async () => {
    const { service, media, probe } = harness();
    const result = await service.preview(WATCH);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(findUrlLeaks(result)).toEqual([]);
    expect(result.preview.formats).toHaveLength(3);
    expect(result.preview.counts).toEqual({ videoOnly: 1, audioOnly: 1, merged: 1 });
    const consumed = service.consume(result.preview.previewId, WATCH);
    expect(consumed.ok).toBe(true);
    if (!consumed.ok) return;
    expect(consumed.consumption.media).toBe(media);
    expect(consumed.consumption.profileId).toBeNull();
    expect(service.consume(result.preview.previewId, WATCH)).toEqual({ ok: false, code: 'PREVIEW_CONSUMED' });
  });

  it('rejects invalid URLs before probing', async () => {
    const { service, probe } = harness();
    expect(normalizePreviewUrl('file:///C:/x')).toBeNull();
    expect(normalizePreviewUrl(`https://example.org/${'a'.repeat(2100)}`)).toBeNull();
    expect(await service.preview('javascript:alert(1)'))
      .toEqual({ ok: false, code: 'PREVIEW_INVALID_URL', message: '格式预览需要合法的 http(s) 链接' });
    expect(probe).not.toHaveBeenCalled();
  });

  it('reports an empty format list as a SUCCESS', async () => {
    const { service } = harness({ probe: async () => mediaInfo({ formats: [] }) });
    const result = await service.preview(WATCH);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preview.empty).toBe(true);
    expect(result.preview.formats).toEqual([]);
  });
});

describe('format preview service · account binding, cancellation and errors', () => {
  it('shares one probe for the same account+URL, never across accounts', async () => {
    let profile: string | null = 'p1';
    const probe = vi.fn(async () => mediaInfo());
    const { service } = harness({
      probe,
      withAuth: async (_url, run) => ({ value: await run(null), profileId: profile }),
      profileOf: async () => ({ ok: true, profileId: profile }),
    });
    const [a, b] = await Promise.all([service.preview(WATCH), service.preview(WATCH)]);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(a.ok && b.ok && a.preview.previewId !== b.preview.previewId).toBe(true);
    profile = 'p2';
    const c = await service.preview(WATCH);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(c.ok).toBe(true);
    if (a.ok && c.ok) {
      expect(service.consume(a.preview.previewId, WATCH).ok).toBe(true);
      expect(service.consume(c.preview.previewId, WATCH).ok).toBe(true);
    }
  });

  it('folds probe errors into a stable code and logs ONLY the bucket', async () => {
    const error = Object.assign(new Error(`failed: ${WATCH}&token=SUPERSECRET`), { code: 'NETWORK_TIMEOUT' });
    const { service, logs } = harness({ probe: async () => { throw error; } });
    const result = await service.preview(WATCH);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('PREVIEW_FAILED');
    expect(result.message).not.toContain('SUPERSECRET');
    expect(result.message).not.toContain('http');
    expect(logs).toEqual([{ code: 'NETWORK_TIMEOUT' }]);
  });

  it('a failed probe never poisons the slot: the next preview probes again and succeeds', async () => {
    // Regression: a rejected in-flight promise used to stay in the map, so
    // every later preview for the same account+URL failed without probing.
    let fail = true;
    const probe = vi.fn(async () => {
      if (fail) throw Object.assign(new Error('ENGINE_FAILED'), { code: 'ENGINE_FAILED' });
      return mediaInfo({ formats: [fmt('137')] });
    });
    const { service, logs } = harness({ probe });
    const first = await service.preview(WATCH);
    expect(first).toMatchObject({ ok: false, code: 'PREVIEW_FAILED' });
    expect(service.pendingProbes).toBe(0);
    fail = false;
    const second = await service.preview(WATCH);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(second.ok).toBe(true);
    expect(service.pendingProbes).toBe(0);
    expect(logs).toEqual([{ code: 'ENGINE_FAILED' }]);
  });

  it('concurrent callers share one failing probe, then the key recovers', async () => {
    let fail = true;
    const probe = vi.fn(async () => {
      if (fail) throw new Error('boom');
      return mediaInfo({ formats: [fmt('137')] });
    });
    const { service } = harness({ probe });
    const [a, b] = await Promise.all([service.preview(WATCH), service.preview(WATCH)]);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(a.ok).toBe(false);
    expect(b.ok).toBe(false);
    expect(service.pendingProbes).toBe(0);
    fail = false;
    const c = await service.preview(WATCH);
    expect(c.ok).toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('keeps the failed account key isolated: another account probes independently', async () => {
    let profile: string | null = 'p1';
    const probe = vi.fn(async () => {
      if (profile === 'p1') throw new Error('boom');
      return mediaInfo({ formats: [fmt('137')] });
    });
    const { service } = harness({
      probe,
      withAuth: async (_url, run) => ({ value: await run(null), profileId: profile }),
      profileOf: async () => ({ ok: true, profileId: profile }),
    });
    expect((await service.preview(WATCH)).ok).toBe(false);
    profile = 'p2';
    expect((await service.preview(WATCH)).ok).toBe(true);
    profile = 'p1';
    expect((await service.preview(WATCH)).ok).toBe(false);
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('cancel releases a ticket without touching a different one; dispose clears all', async () => {
    const { service } = harness();
    const first = await service.preview(WATCH);
    const second = await service.preview(OTHER);
    if (!first.ok || !second.ok) return;
    expect(await service.cancel(first.preview.previewId)).toEqual({ ok: true, canceled: true });
    expect(await service.cancel(first.preview.previewId)).toEqual({ ok: true, canceled: false });
    expect(service.consume(second.preview.previewId, OTHER).ok).toBe(true);
    const third = await service.preview(WATCH);
    expect(third.ok).toBe(true);
    service.dispose();
    expect(service.size).toBe(0);
    expect(service.pendingProbes).toBe(0);
  });

  it('passes an abort signal to probe and never writes back a post-dispose result', async () => {
    let signal: { aborted: boolean } | undefined;
    let release!: (info: ReturnType<typeof mediaInfo>) => void;
    const probe = vi.fn((_url: string, _cookies?: string, control?: { signal?: { aborted: boolean } }) =>
      new Promise<ReturnType<typeof mediaInfo>>((resolve) => {
        signal = control?.signal;
        release = resolve;
      }));
    const { service } = harness({ probe });
    const pending = service.preview(WATCH);
    await Promise.resolve();
    await Promise.resolve();
    expect(service.pendingProbes).toBe(1);
    expect(signal?.aborted).toBe(false);
    service.dispose();
    expect(signal?.aborted).toBe(true);
    release(mediaInfo());
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(service.size).toBe(0);
    expect(service.pendingProbes).toBe(0);
  });
});
