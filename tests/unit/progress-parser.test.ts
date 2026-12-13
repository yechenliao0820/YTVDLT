/**
 * A-M2-05 / A-M2-06 / A-M2-07 · progress parsing.
 * Covers NA/empty/negative/malformed lines, the 3-tier percent fallback,
 * `speed === 0` legality, and the documented multi-stream rollback.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  parseProgressLine, parseProgressChunk, parseNumericField, PROGRESS_LINE_PREFIX,
} from '@ytvdlt/engine-ytdlp';

const fixture = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8');

describe('A-M2-05 progress parser · line filtering & tolerance', () => {
  it('parses a well-formed line into all 6 numeric fields + percent', () => {
    const event = parseProgressLine('YTVDLT|150000|308666|NA|1900000|9|1.5', 't1');
    expect(event).not.toBeNull();
    expect(event?.taskId).toBe('t1');
    expect(event?.stage).toBe('downloading');
    expect(event?.downloadedBytes).toBe(150000);
    expect(event?.totalBytes).toBe(308666);
    expect(event?.speedBps).toBe(1900000);
    expect(event?.etaSec).toBe(9);
    expect(event?.elapsedSec).toBe(1.5);
    expect(event?.percent).toBeCloseTo(48.6, 1);
    expect(event?.rawLine).toBe('YTVDLT|150000|308666|NA|1900000|9|1.5');
  });

  it('ignores every non-prefixed human-readable line', () => {
    for (const line of [
      '[download]  48.6% of 301.43KiB at 1.81MiB/s ETA 00:09',
      '[info] fixture: Downloading 1 format(s): 0',
      '[youtube] extracting',
      '',
      '   ',
    ]) {
      expect(parseProgressLine(line, 't1'), line).toBeNull();
    }
    expect(PROGRESS_LINE_PREFIX).toBe('YTVDLT|');
  });

  it('returns null for a wrong segment count', () => {
    expect(parseProgressLine('YTVDLT|100|200|300', 't1')).toBeNull();
    expect(parseProgressLine('YTVDLT|1|2|3|4|5|6|7|8', 't1')).toBeNull();
  });

  it('is defensive against a non-string input (never throws)', () => {
    expect(parseProgressLine(null as never, 't1')).toBeNull();
    expect(parseProgressLine(undefined as never, 't1')).toBeNull();
    expect(parseProgressLine(42 as never, 't1')).toBeNull();
  });

  it('treats NA / N/A / None / null / empty as null', () => {
    for (const token of ['NA', 'N/A', 'None', 'null', 'undefined', '', '  ']) {
      expect(parseNumericField(token), token).toBeNull();
    }
    const event = parseProgressLine('YTVDLT|NA|NA|NA|NA|NA|NA', 't1');
    expect(event?.downloadedBytes).toBeNull();
    expect(event?.totalBytes).toBeNull();
    expect(event?.percent).toBeNull();
    expect(event?.speedBps).toBeNull();
    expect(event?.etaSec).toBeNull();
  });

  it('rejects negatives, NaN and Infinity', () => {
    expect(parseNumericField('-5')).toBeNull();
    expect(parseNumericField('NaN')).toBeNull();
    expect(parseNumericField('Infinity')).toBeNull();
    const event = parseProgressLine('YTVDLT|-5|308666|NA|-100|-3|0', 't1');
    expect(event?.downloadedBytes).toBeNull();
    expect(event?.speedBps).toBeNull();
    expect(event?.etaSec).toBeNull();
    expect(event?.percent).toBeNull();
  });
});

describe('A-M2-06 percent · three-tier fallback', () => {
  it('prefers total, then total_estimate, then null', () => {
    // tier 1: total present
    expect(parseProgressLine('YTVDLT|50|100|999|10|5|1', 't1')?.percent).toBe(50);
    // tier 2: total missing, estimate present
    expect(parseProgressLine('YTVDLT|100|NA|200|10|5|1', 't1')?.percent).toBe(50);
    // tier 3: neither usable
    expect(parseProgressLine('YTVDLT|100|NA|NA|10|5|1', 't1')?.percent).toBeNull();
  });

  it('clamps to 0..100 and rounds to one decimal', () => {
    expect(parseProgressLine('YTVDLT|999|100|NA|10|0|1', 't1')?.percent).toBe(100);
    expect(parseProgressLine('YTVDLT|1|3|NA|10|0|1', 't1')?.percent).toBe(33.3);
  });

  it('keeps speed === 0 as a legal value (not null)', () => {
    const event = parseProgressLine('YTVDLT|50|100|NA|0|0|0.5', 't1');
    expect(event?.speedBps).toBe(0);
    expect(event?.etaSec).toBe(0);
  });
});

describe('A-4.4-11 / A-4.4-12 progress · recorded fixtures', () => {
  it('progress-basic.log yields monotonically increasing percent (single stream)', () => {
    const { events, rest } = parseProgressChunk(fixture('progress-basic.log'), 't1');
    expect(rest).toBe('');
    expect(events.length).toBeGreaterThanOrEqual(5);
    const percents = events.map((e) => e.percent ?? -1);
    for (let index = 1; index < percents.length; index += 1) {
      expect(percents[index]).toBeGreaterThanOrEqual(percents[index - 1] as number);
    }
    expect(percents.at(-1)).toBe(100);
    // speed/eta are present (A-4.4-12), first line legitimately null.
    expect(events.some((e) => e.speedBps !== null)).toBe(true);
    expect(events.some((e) => e.etaSec !== null)).toBe(true);
  });

  it('progress-edge.log tolerates garbage and shows the documented rollback', () => {
    const { events } = parseProgressChunk(fixture('progress-edge.log'), 't1');
    // 10 prefixed lines have 7 segments; the 4-segment one is dropped.
    expect(events.length).toBe(10);
    const percents = events.map((e) => e.percent);
    expect(percents[0]).toBeNull();          // all NA
    expect(percents[1]).toBeNull();          // empty downloaded
    expect(percents[2]).toBeNull();          // negatives
    expect(percents[3]).toBe(50);            // total_estimate fallback
    expect(percents[4]).toBe(50);
    expect(percents[5]).toBe(100);
    // multi-stream: 100 -> 0 -> 100 (rollback is real, hence the D-18 limit)
    expect(percents[6]).toBe(0);
    expect(percents[7]).toBe(100);
    expect(percents[8]).toBeNull();          // NaN/Infinity
    expect(percents[9]).toBeNull();          // None/null/undefined
  });

  it('keeps a trailing partial line in `rest` (chunk boundary safe)', () => {
    const out = parseProgressChunk('YTVDLT|1|2|NA|3|4|5\nYTVDLT|6|7', 't1');
    expect(out.events).toHaveLength(1);
    expect(out.rest).toBe('YTVDLT|6|7');
    expect(parseProgressLine('YTVDLT|6|7|NA|8|9|10', 't1')?.downloadedBytes).toBe(6);
  });
});

/**
 * D-345 · stream identity from the extended line.
 *
 * The four appended fields are the ONLY source of stream identity: yt-dlp's
 * `info.format_id` / `info.vcodec` / `info.acodec` and its own
 * `info.requested_downloads`. Nothing here is inferred from size or order.
 */
describe('D-345 · stream identity & expected streams', () => {
  const line = (fields: string): string => `YTVDLT|${fields}`;

  it('reads a video-only transfer (acodec=none) as `video`', () => {
    const event = parseProgressLine(line('100|200|NA|1|1|1|137|avc1.640028|none|[]'), 't1');
    expect(event?.stream).toEqual({ streamId: '137', kind: 'video', formatId: '137' });
    // D-353: an EMPTY list is not an answer. The bundled 2026.10.26 build emits
    // `[]` on a two-stream run (`-f 100022+30216`), so `[]` means "no manifest",
    // exactly like `NA` — treating it as "one format" degraded every merge.
    expect(event?.expectedStreams).toBeUndefined();
  });

  it('reads an audio-only transfer (vcodec=none) as `audio`', () => {
    const event = parseProgressLine(line('10|20|NA|1|1|1|140|none|opus|[]'), 't1');
    expect(event?.stream?.kind).toBe('audio');
  });

  it('reads both codecs as `muxed`, never split by a guess', () => {
    const event = parseProgressLine(line('10|20|NA|1|1|1|18|avc1|mp4a|[]'), 't1');
    expect(event?.stream?.kind).toBe('muxed');
  });

  it('missing codec fields stay `unknown` (no size/extension guessing)', () => {
    const event = parseProgressLine(line('10|20|NA|1|1|1|NA|NA|NA|[]'), 't1');
    expect(event?.stream).toEqual({ streamId: 'unknown', kind: 'unknown', formatId: null });
  });

  it('parses requested_downloads into the expected set with exact sizes', () => {
    const expected = JSON.stringify([
      { format_id: '137', vcodec: 'avc1', acodec: 'none', filesize: 900 },
      { format_id: '140', vcodec: 'none', acodec: 'opus', filesize_approx: 100 },
    ]);
    const event = parseProgressLine(line(`10|20|NA|1|1|1|137|avc1|none|${expected}`), 't1');
    expect(event?.expectedStreams).toHaveLength(2);
    expect(event?.expectedStreams?.[0]).toMatchObject({ streamId: '137', kind: 'video', totalBytes: 900 });
    // An estimate is NOT promoted to an exact size.
    expect(event?.expectedStreams?.[1]).toMatchObject({
      streamId: '140', kind: 'audio', totalBytes: null, totalBytesEstimate: 100,
    });
  });

  it('an unusable expected list is `undefined`, not an invented single stream', () => {
    expect(parseProgressLine(line('1|2|NA|1|1|1|137|avc1|none|NA'), 't1')?.expectedStreams).toBeUndefined();
    expect(parseProgressLine(line('1|2|NA|1|1|1|137|avc1|none|{broken'), 't1')?.expectedStreams).toBeUndefined();
  });

  it('keeps a JSON value containing the field separator intact (split limit)', () => {
    const expected = JSON.stringify([{ format_id: 'a|b', vcodec: 'avc1', acodec: 'none', filesize: 5 }]);
    const event = parseProgressLine(line(`1|2|NA|1|1|1|a|avc1|none|${expected}`), 't1');
    // The `|` lives inside the LAST field, so the split limit keeps it whole and
    // the numeric columns never shift.
    expect(event?.downloadedBytes).toBe(1);
    expect(event?.expectedStreams?.[0]?.streamId).toBe("a|b");
  });

  it('still accepts a pre-D-345 line, with NO identity attached', () => {
    const event = parseProgressLine('YTVDLT|150000|308666|NA|1900000|9|1.5', 't1');
    expect(event).not.toBeNull();
    expect(event?.stream).toBeUndefined();
    expect(event?.expectedStreams).toBeUndefined();
    expect(event?.totalBytesEstimate).toBeNull();
  });

  it('exposes total_bytes_estimate separately from the exact total', () => {
    const event = parseProgressLine(line('5|NA|100|1|1|1|140|none|opus|[]'), 't1');
    expect(event?.totalBytes).toBeNull();
    expect(event?.totalBytesEstimate).toBe(100);
    expect(event?.percent).toBe(5);
  });
});
