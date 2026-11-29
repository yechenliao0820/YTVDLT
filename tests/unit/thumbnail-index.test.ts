/**
 * P8 8B (D-307) · thumbnail-index — the pure index DTO layer of the cover
 * cache, extracted verbatim from `thumbnail-cache.ts` (parse / validate /
 * index DTO / cache-name guard / image signature sniffing).
 *
 * The state-machine behaviours that CONSUME this layer (corrupt backup,
 * element-level quarantine wiring, prune/purge passes) stay pinned in
 * thumbnail-cache.test.ts; here the pure helpers are exercised directly.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyIndex, isSafeCacheName, parseIndex, signatureOf, INDEX_NAME,
  type IndexEntry, type IndexFile,
} from '../../apps/desktop/src/main/thumbnail-index.js';

const entry = (overrides: Partial<IndexEntry> = {}): IndexEntry => ({
  bytes: 1234, lastUsedAt: 1700000000000, taskIds: ['t1'], ...overrides,
});

describe('P8 8B · thumbnail-index parse (D-103/D-276 pure core)', () => {
  it('parses a valid index: entries, flags and lastPrunedAt round-trip', () => {
    const raw = JSON.stringify({
      version: 1,
      lastPrunedAt: '2026-11-29T00:00:00.000Z',
      entries: {
        'abc.jpg': { bytes: 1024, lastUsedAt: 5, taskIds: ['t1', 't2'], purgePending: true, purgeSticky: true },
        'def.png': { bytes: 0, lastUsedAt: 6, taskIds: [], untracked: true },
      },
    });
    const index = parseIndex(raw);
    expect(index.version).toBe(1);
    expect(index.lastPrunedAt).toBe('2026-11-29T00:00:00.000Z');
    expect(index.entries['abc.jpg']).toEqual({
      bytes: 1024, lastUsedAt: 5, taskIds: ['t1', 't2'], purgePending: true, purgeSticky: true,
    });
    expect(index.entries['def.png']).toEqual({ bytes: 0, lastUsedAt: 6, taskIds: [], untracked: true });
  });

  it('a TOP-LEVEL unusable file THROWS so the raw bytes get backed up (D-276)', () => {
    // Unparsable JSON: JSON.parse's own SyntaxError — still a throw, still
    // triggering the caller's corrupt-file backup path.
    expect(() => parseIndex('not json at all')).toThrow();
    // Parses but is not a JSON object: the guard's own marker error.
    expect(() => parseIndex('[]')).toThrow('not a JSON object');
    expect(() => parseIndex('null')).toThrow('not a JSON object');
    expect(() => parseIndex('"just a string"')).toThrow('not a JSON object');
    expect(() => parseIndex('42')).toThrow('not a JSON object');
  });

  it('per-ENTRY problems stay quarantined: one malformed entry never poisons the rest', () => {
    const raw = JSON.stringify({
      entries: {
        'good.jpg': { bytes: 7, lastUsedAt: 1, taskIds: ['t1'] },
        '../evil.jpg': { bytes: 8, lastUsedAt: 2, taskIds: ['t9'] }, // traversal name
        'sub/inner.jpg': { bytes: 9, lastUsedAt: 3, taskIds: [] }, // subdir name
        'index.json': { bytes: 10, lastUsedAt: 4, taskIds: [] }, // the index itself
        'noext': { bytes: 11, lastUsedAt: 5, taskIds: [] }, // no extension
        'video.mp4': { bytes: 12, lastUsedAt: 6, taskIds: [] }, // not an image ext
        'flagless.jpg': 'not an object', // value shape
        'nullish.jpg': null, // value shape
      },
    });
    const index = parseIndex(raw);
    expect(Object.keys(index.entries)).toEqual(['good.jpg']);
  });

  it('field-level defaults: bad bytes/lastUsedAt/taskIds fall back safely', () => {
    const before = Date.now();
    const raw = JSON.stringify({
      entries: {
        'weird.jpg': { bytes: 'many', lastUsedAt: 'yesterday', taskIds: 't1', purgePending: 'yes' },
        'negative.jpg': { bytes: -50, taskIds: ['ok', 42, null, 'also-ok'] },
      },
    });
    const index = parseIndex(raw);
    const weird = index.entries['weird.jpg'];
    expect(weird?.bytes).toBe(0);
    expect(weird?.lastUsedAt).toBeGreaterThanOrEqual(before); // Date.now() fallback
    expect(weird?.taskIds).toEqual([]);
    expect(weird?.purgePending).toBeUndefined(); // only the boolean true counts
    const negative = index.entries['negative.jpg'];
    expect(negative?.bytes).toBe(0); // Math.max(0, …)
    expect(negative?.taskIds).toEqual(['ok', 'also-ok']);
    expect(negative?.lastUsedAt).toBeGreaterThanOrEqual(before);
  });

  it('missing entries container and non-string lastPrunedAt degrade to the empty shape', () => {
    expect(parseIndex('{}')).toEqual({ version: 1, entries: {}, lastPrunedAt: null });
    expect(parseIndex(JSON.stringify({ entries: null, lastPrunedAt: 5 })))
      .toEqual({ version: 1, entries: {}, lastPrunedAt: null });
    expect(parseIndex(JSON.stringify({ entries: [], lastPrunedAt: null })))
      .toEqual({ version: 1, entries: {}, lastPrunedAt: null });
  });

  it('emptyIndex is the neutral factory', () => {
    const empty: IndexFile = emptyIndex();
    expect(empty).toEqual({ version: 1, entries: {}, lastPrunedAt: null });
  });
});

describe('P8 8B · isSafeCacheName — the ONLY names that may reach the trash port', () => {
  it('accepts cache image names (case-insensitive extension)', () => {
    expect(isSafeCacheName('abc.jpg')).toBe(true);
    expect(isSafeCacheName('a-b_c.JPEG')).toBe(true);
    expect(isSafeCacheName('x.y.png')).toBe(true);
    expect(isSafeCacheName('deadbeef.webp')).toBe(true);
    expect(isSafeCacheName('up.GIF')).toBe(true);
  });

  it('rejects traversal, subdirs, the index itself, non-images and extensionless names', () => {
    expect(isSafeCacheName('../evil.jpg')).toBe(false);
    expect(isSafeCacheName('sub/inner.jpg')).toBe(false);
    expect(isSafeCacheName('sub\\inner.jpg')).toBe(false);
    expect(isSafeCacheName(INDEX_NAME)).toBe(false);
    expect(isSafeCacheName('video.mp4')).toBe(false);
    expect(isSafeCacheName('archive.zip')).toBe(false);
    expect(isSafeCacheName('noext')).toBe(false);
    expect(isSafeCacheName('.jpg')).toBe(false); // dot at position 0
    expect(isSafeCacheName('spaced name.jpg')).toBe(false);
    expect(isSafeCacheName('')).toBe(false);
  });
});

describe('P8 8B · signatureOf — image format sniffing from leading bytes', () => {
  const buf = (first: number[]): Uint8Array => new Uint8Array([...first, ...new Array(12 - first.length).fill(0)]);

  it('sniffs jpg / png / webp / gif', () => {
    expect(signatureOf(buf([0xff, 0xd8, 0xff]))).toBe('jpg');
    expect(signatureOf(buf([0x89, 0x50, 0x4e, 0x47]))).toBe('png');
    expect(signatureOf(buf([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe('webp');
    expect(signatureOf(buf([0x47, 0x49, 0x46, 0x38]))).toBe('gif');
  });

  it('RIFF without WEBP at offset 8 is not a webp', () => {
    expect(signatureOf(buf([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x00, 0x00, 0x00, 0x00]))).toBeNull();
  });

  it('short buffers and unknown formats return null', () => {
    expect(signatureOf(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(signatureOf(new Uint8Array(12))).toBeNull();
  });
});
