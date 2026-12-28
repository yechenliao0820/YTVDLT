/** T05 · format preview tickets: URL binding, single use, TTL, cancel, capacity. */
import { describe, it, expect } from 'vitest';
import type { MediaInfo } from '@ytvdlt/shared';
import { FormatPreviewCache, toFormatConsumption } from '@ytvdlt/core';

const WATCH = 'https://example.org/watch?v=abc';
const OTHER = 'https://example.org/watch?v=other';
const media: MediaInfo = {
  id: 'x', title: 'Fixture', uploader: null, uploader_id: null, duration: 10,
  thumbnail: null, webpage_url: WATCH, extractor_key: 'youtube', description: null,
  upload_date: null, ext: 'mp4', formats: [], subtitles: {}, automatic_captions: {},
  chapters: null, _type: 'video',
};

function harness(options: { ttlMs?: number; maxEntries?: number } = {}) {
  let now = 1_000_000;
  const cache = new FormatPreviewCache({
    now: () => now,
    ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
    ...(options.maxEntries === undefined ? {} : { maxEntries: options.maxEntries }),
  });
  return { cache, advance: (ms: number) => { now += ms; } };
}

describe('format preview cache · ticket contract', () => {
  it('binds a ticket to its URL and consumes it exactly once', () => {
    const { cache } = harness();
    const entry = cache.put({ id: 'ticket-1', urlKey: WATCH, media, profileId: 'p1' });
    expect(entry.expiresAtMs).toBe(1_000_000 + cache.ttlMs);
    expect(cache.consume('ticket-1', OTHER)).toEqual({ ok: false, code: 'PREVIEW_URL_MISMATCH' });
    expect(cache.size).toBe(1);
    const found = cache.consume('ticket-1', WATCH);
    expect(found.ok).toBe(true);
    expect(toFormatConsumption(found)).toEqual({
      ok: true, consumption: { media, profileId: 'p1' },
    });
    expect(cache.size).toBe(0);
    expect(cache.consume('ticket-1', WATCH)).toEqual({ ok: false, code: 'PREVIEW_CONSUMED' });
    expect(cache.consume('never-issued', WATCH)).toEqual({ ok: false, code: 'PREVIEW_UNKNOWN' });
  });

  it('expires tickets against the injected clock', () => {
    const { cache, advance } = harness({ ttlMs: 5_000 });
    cache.put({ id: 'ticket-1', urlKey: WATCH, media });
    advance(4_999);
    expect(cache.peek('ticket-1').ok).toBe(true);
    advance(1);
    expect(cache.peek('ticket-1')).toEqual({ ok: false, code: 'PREVIEW_EXPIRED' });
    expect(cache.size).toBe(0);
  });

  it('cancels cleanly and evicts the oldest past the capacity ceiling', () => {
    const { cache } = harness({ maxEntries: 2 });
    cache.put({ id: 't1', urlKey: WATCH, media });
    cache.put({ id: 't2', urlKey: WATCH, media });
    expect(cache.cancel('t1')).toBe(true);
    expect(cache.cancel('t1')).toBe(false);
    cache.put({ id: 't3', urlKey: WATCH, media });
    cache.put({ id: 't4', urlKey: WATCH, media });
    expect(cache.size).toBe(2);
    expect(cache.peek('t2').ok).toBe(false);
    expect(cache.peek('t3').ok).toBe(true);
    expect(cache.peek('t4').ok).toBe(true);
    cache.clear();
    expect(cache.size).toBe(0);
  });
});
