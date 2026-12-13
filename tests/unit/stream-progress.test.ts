/**
 * D-345 · multi-stream progress tracking + byte-weighted task aggregation.
 *
 * The tracker is the ONE place that decides what the task percent means. These
 * cases pin every rule the owner's task sheet lists, without any I/O:
 *   single / audio-only / muxed / video+audio handover / weighting /
 *   unknown sizes / estimates / unknown identity / duplicate + out-of-order
 *   events / one stream at 100% / degrade-on-drift.
 */
import { describe, expect, it } from 'vitest';
import type { EngineEvent, ExpectedStream, StreamKind } from '@ytvdlt/shared';
import { createStreamTracker } from '../../packages/core/src/task-queue/stream-progress.js';

type Progress = Extract<EngineEvent, { type: 'progress' }>;

function progress(overrides: Partial<Progress> & {
  formatId?: string | null;
  kind?: StreamKind;
} = {}): Progress {
  const { formatId = null, kind, ...rest } = overrides;
  const base: Progress = {
    type: 'progress', taskId: 't1', percent: 0, downloadedBytes: 0,
    totalBytes: null, totalBytesEstimate: null, speedBps: 1, etaSec: 1, rawLine: 'YTVDLT|',
  };
  const merged = { ...base, ...rest };
  if (kind !== undefined) {
    merged.stream = { streamId: formatId ?? 'unknown', kind, formatId };
  }
  return merged;
}

function expected(formatId: string, kind: StreamKind, totalBytes: number | null, estimate: number | null = null): ExpectedStream {
  return { streamId: formatId, kind, formatId, totalBytes, totalBytesEstimate: estimate };
}

describe('D-345 · single-stream tasks keep the old number', () => {
  it('a muxed single stream is `single`: overall stays null, percent is the stream', () => {
    const tracker = createStreamTracker();
    const state = tracker.update(progress({ kind: 'muxed', formatId: '18', percent: 42, downloadedBytes: 42, totalBytes: 100 }));
    expect(state.mode).toBe('single');
    expect(state.overallPercent).toBeNull();
    expect(state.streams).toHaveLength(1);
    expect(state.streams[0]?.kind).toBe('muxed');
    expect(state.streams[0]?.percent).toBe(42);
  });

  it('an audio-only task is one `audio` stream, never treated as video', () => {
    const tracker = createStreamTracker();
    const state = tracker.update(progress({ kind: 'audio', formatId: '140', percent: 10, downloadedBytes: 10, totalBytes: 100 }));
    expect(state.mode).toBe('single');
    expect(state.streams[0]?.kind).toBe('audio');
  });

  it('yt-dlp’s own empty expected list still means single', () => {
    const tracker = createStreamTracker();
    const state = tracker.update(progress({ kind: 'muxed', formatId: '18', expectedStreams: [], downloadedBytes: 5, totalBytes: 10 }));
    expect(state.mode).toBe('single');
    expect(state.overallPercent).toBeNull();
  });
});

describe('D-345 · exact two-stream aggregation', () => {
  const plan = [expected('137', 'video', 900), expected('140', 'audio', 100)];

  it('weights by BYTES, not by averaging percentages', () => {
    const tracker = createStreamTracker();
    tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, percent: 100, downloadedBytes: 900, totalBytes: 900 }));
    const state = tracker.update(progress({ kind: 'audio', formatId: '140', expectedStreams: plan, percent: 50, downloadedBytes: 50, totalBytes: 100 }));
    // 950 / 1000 = 95% — averaging 100 and 50 would say 75.
    expect(state.mode).toBe('exact');
    expect(state.overallPercent).toBe(95);
    expect(state.overallDownloadedBytes).toBe(950);
    expect(state.overallTotalBytes).toBe(1000);
  });

  it('a stream that finished keeps its bytes and its complete status', () => {
    const tracker = createStreamTracker();
    tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, percent: 100, downloadedBytes: 900, totalBytes: 900 }));
    const state = tracker.update(progress({ kind: 'audio', formatId: '140', expectedStreams: plan, percent: 0, downloadedBytes: 0, totalBytes: 100 }));
    expect(state.streams).toHaveLength(2);
    expect(state.streams[0]).toMatchObject({ streamId: '137', downloadedBytes: 900, status: 'complete' });
    expect(state.overallPercent).toBe(90);
  });

  it('the denominator includes streams that have not started yet', () => {
    const tracker = createStreamTracker();
    const state = tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, percent: 100, downloadedBytes: 900, totalBytes: 900 }));
    // Only the video ran so far: 900/1000, not 900/900 = 100%.
    expect(state.overallPercent).toBe(90);
  });

  it('never regresses when the second stream restarts at 0%', () => {
    const tracker = createStreamTracker();
    const first = tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, percent: 100, downloadedBytes: 900, totalBytes: 900 }));
    const second = tracker.update(progress({ kind: 'audio', formatId: '140', expectedStreams: plan, percent: 0, downloadedBytes: 0, totalBytes: 100 }));
    expect(second.overallPercent).toBeGreaterThanOrEqual(first.overallPercent ?? 0);
  });

  it('one stream reaching 100% never completes the task by itself', () => {
    const tracker = createStreamTracker();
    const state = tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, percent: 100, downloadedBytes: 900, totalBytes: 900 }));
    expect(state.overallPercent).toBe(90);
    expect(state.streams[0]?.status).toBe('complete');
    // The aggregate carries no "task complete" flag at all — only the queue's
    // state machine decides that (AC-07).
    expect(Object.keys(state)).not.toContain('completed');
  });
});

describe('D-345 · honest degradation', () => {
  it('refuses to aggregate when an expected size is only an estimate', () => {
    const tracker = createStreamTracker();
    const plan = [expected('137', 'video', 900), expected('140', 'audio', null, 100)];
    const state = tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, percent: 30, downloadedBytes: 270, totalBytes: 900 }));
    expect(state.mode).toBe('degraded');
    expect(state.overallPercent).toBeNull();
    expect(state.streams).toHaveLength(1);
  });

  it('refuses to aggregate when a size is missing entirely', () => {
    const tracker = createStreamTracker();
    const plan = [expected('137', 'video', 900), expected('140', 'audio', null)];
    const state = tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, percent: 10, downloadedBytes: 90 }));
    expect(state.mode).toBe('degraded');
    expect(state.overallPercent).toBeNull();
  });

  it('degrades (never guesses) when the stream identity is unknown', () => {
    const tracker = createStreamTracker();
    const state = tracker.update(progress({ downloadedBytes: 10, totalBytes: 100, percent: 10 }));
    expect(state.mode).toBe('single'); // one bucket, no invented kind
    expect(state.streams[0]?.kind).toBe('unknown');
    expect(state.overallPercent).toBeNull();
  });

  it('degrades when a stream the manifest never mentioned appears', () => {
    const tracker = createStreamTracker();
    const plan = [expected('137', 'video', 900), expected('140', 'audio', 100)];
    const state = tracker.update(progress({ kind: 'video', formatId: '999', expectedStreams: plan, downloadedBytes: 1, totalBytes: 10, percent: 10 }));
    expect(state.mode).toBe('degraded');
    expect(state.overallPercent).toBeNull();
  });

  it('degrades when a real size disagrees with the manifest beyond tolerance', () => {
    const tracker = createStreamTracker();
    const plan = [expected('137', 'video', 900), expected('140', 'audio', 100)];
    const state = tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, downloadedBytes: 5, totalBytes: 5000, percent: 0.1 }));
    expect(state.mode).toBe('degraded');
    expect(state.overallPercent).toBeNull();
  });

  it('tolerates small size drift so a container header does not degrade the run', () => {
    const tracker = createStreamTracker();
    const plan = [expected('137', 'video', 900), expected('140', 'audio', 100)];
    const state = tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, downloadedBytes: 5, totalBytes: 904, percent: 0.6 }));
    expect(state.mode).toBe('exact');
  });
});

describe('D-345 · duplicate / out-of-order / replayed events', () => {
  const plan = [expected('137', 'video', 900), expected('140', 'audio', 100)];

  it('duplicate lines are idempotent', () => {
    const tracker = createStreamTracker();
    const line = progress({ kind: 'audio', formatId: '140', expectedStreams: plan, percent: 40, downloadedBytes: 40, totalBytes: 100 });
    const first = tracker.update(line);
    const second = tracker.update(line);
    expect(second.overallPercent).toBe(first.overallPercent);
    expect(second.streams).toHaveLength(1);
  });

  it('an out-of-order (lower offset) line keeps the bytes already on disk', () => {
    const tracker = createStreamTracker();
    tracker.update(progress({ kind: 'audio', formatId: '140', expectedStreams: plan, percent: 60, downloadedBytes: 60, totalBytes: 100 }));
    const state = tracker.update(progress({ kind: 'audio', formatId: '140', expectedStreams: plan, percent: 55, downloadedBytes: 55, totalBytes: 100 }));
    expect(state.streams[0]?.downloadedBytes).toBe(60);
  });

  it('a late video line after the audio started does not lose the audio state', () => {
    const tracker = createStreamTracker();
    tracker.update(progress({ kind: 'audio', formatId: '140', expectedStreams: plan, percent: 100, downloadedBytes: 100, totalBytes: 100 }));
    const state = tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, percent: 100, downloadedBytes: 900, totalBytes: 900 }));
    expect(state.streams.map((stream) => stream.streamId)).toEqual(['140', '137']);
    expect(state.overallPercent).toBe(100);
  });

  it('a different expected list mid-run freezes the denominator', () => {
    const tracker = createStreamTracker();
    tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, percent: 50, downloadedBytes: 450, totalBytes: 900 }));
    const state = tracker.update(progress({
      kind: 'audio', formatId: '140',
      expectedStreams: [expected('137', 'video', 900), expected('140', 'audio', 100), expected('251', 'audio', 100)],
      percent: 10, downloadedBytes: 10, totalBytes: 100,
    }));
    expect(state.mode).toBe('degraded');
    expect(state.overallPercent).toBeNull();
  });
});

describe('D-345 · reset (retry / cancel path)', () => {
  it('reset clears streams, expected set and the degraded latch', () => {
    const tracker = createStreamTracker();
    const plan = [expected('137', 'video', 900), expected('140', 'audio', 100)];
    tracker.update(progress({ kind: 'video', formatId: '999', expectedStreams: plan, percent: 50, downloadedBytes: 5, totalBytes: 10 }));
    expect(tracker.snapshot().mode).toBe('degraded');
    tracker.reset();
    expect(tracker.snapshot()).toMatchObject({ streams: [], mode: 'unknown', overallPercent: null });
    const after = tracker.update(progress({ kind: 'video', formatId: '137', expectedStreams: plan, percent: 100, downloadedBytes: 900, totalBytes: 900 }));
    expect(after.mode).toBe('exact');
    expect(after.overallPercent).toBe(90);
  });
});

describe('D-345 · manifest validation edge cases', () => {
  const line = (patch: Record<string, unknown> = {}) => progress({
    kind: 'video', formatId: '137', percent: 10, downloadedBytes: 90, totalBytes: 900, ...patch,
  });

  it('a duplicated stream id in the manifest is not a denominator', () => {
    const tracker = createStreamTracker();
    const state = tracker.update(line({
      expectedStreams: [expected('137', 'video', 900), expected('137', 'video', 900)],
    }));
    expect(state.mode).toBe('degraded');
    expect(state.overallPercent).toBeNull();
  });

  it('a zero total is treated as unknown, never as an exact size', () => {
    const tracker = createStreamTracker();
    const state = tracker.update(line({
      expectedStreams: [expected('137', 'video', 0), expected('140', 'audio', 100)],
    }));
    expect(state.mode).toBe('degraded');
    expect(state.overallPercent).toBeNull();
  });

  it('a manifest entry without a format id cannot be matched, so the run degrades', () => {
    const tracker = createStreamTracker();
    const state = tracker.update(line({
      expectedStreams: [expected('137', 'video', 900), expected('', 'audio', 100)],
    }));
    expect(state.mode).toBe('degraded');
    expect(state.overallPercent).toBeNull();
  });

  it('snapshot() before any event is `unknown` with no invented numbers', () => {
    expect(createStreamTracker().snapshot()).toMatchObject({
      streams: [], mode: 'unknown', overallPercent: null, overallTotalBytes: null,
    });
  });

  it('a line without stream identity after a known one adds a second (unknown) bucket', () => {
    const tracker = createStreamTracker();
    tracker.update(line());
    const state = tracker.update(progress({ percent: 10, downloadedBytes: 1, totalBytes: 10 }));
    expect(state.streams.map((stream) => stream.kind)).toEqual(['video', 'unknown']);
    // Two buckets with no manifest → not an exact total.
    expect(state.mode).toBe('degraded');
  });
});

/**
 * D-353 · a task total WITHOUT a manifest.
 *
 * `info.requested_downloads` is unreachable from the progress template in the
 * bundled 2026.10.26 build (measured `[]` on `-f 100022+30216`), so `expected`
 * is never available in production. Refusing to aggregate without it made every
 * merged download end on the last stream's size — the 245 MB video that claimed
 * "50.8 MB / 50.8 MB". Once every observed stream has finished and reported its
 * own exact size, the denominator is known: nothing can still be missing.
 */
describe('D-353 · observed-set total when no manifest is available', () => {
  it('aggregates two finished streams from their OWN sizes', () => {
    const tracker = createStreamTracker();
    tracker.update(progress({ kind: 'video', formatId: '100022', percent: 100, downloadedBytes: 300, totalBytes: 300 }));
    const state = tracker.update(progress({ kind: 'audio', formatId: '30216', percent: 100, downloadedBytes: 50, totalBytes: 50 }));
    expect(state.mode).toBe('exact');
    expect(state.overallTotalBytes).toBe(350);
    expect(state.overallDownloadedBytes).toBe(350);
    expect(state.overallPercent).toBe(100);
  });

  it('stays `degraded` while any stream is still transferring', () => {
    const tracker = createStreamTracker();
    tracker.update(progress({ kind: 'video', formatId: '100022', percent: 100, downloadedBytes: 300, totalBytes: 300 }));
    const state = tracker.update(progress({ kind: 'audio', formatId: '30216', percent: 40, downloadedBytes: 20, totalBytes: 50 }));
    expect(state.mode).toBe('degraded');
    expect(state.overallPercent).toBeNull();
  });

  it('a stream that appears AFTER an observed total keeps it frozen', () => {
    const tracker = createStreamTracker();
    tracker.update(progress({ kind: 'video', formatId: '100022', percent: 100, downloadedBytes: 300, totalBytes: 300 }));
    tracker.update(progress({ kind: 'audio', formatId: '30216', percent: 100, downloadedBytes: 50, totalBytes: 50 }));
    // A third transfer appears: the published 350 B was a total of what had
    // finished, and the denominator growing must never shrink that bar.
    const state = tracker.update(progress({ kind: 'audio', formatId: '30232', percent: 10, downloadedBytes: 5, totalBytes: 40 }));
    expect(state.mode).toBe('degraded');
    expect(state.overallTotalBytes).toBeNull();
  });

  it('reset() forgets the observed-total latch for the next run', () => {
    const tracker = createStreamTracker();
    tracker.update(progress({ kind: 'video', formatId: '100022', percent: 100, downloadedBytes: 300, totalBytes: 300 }));
    tracker.update(progress({ kind: 'audio', formatId: '30216', percent: 100, downloadedBytes: 50, totalBytes: 50 }));
    tracker.reset();
    tracker.update(progress({ kind: 'video', formatId: '100022', percent: 100, downloadedBytes: 300, totalBytes: 300 }));
    const state = tracker.update(progress({ kind: 'audio', formatId: '30216', percent: 100, downloadedBytes: 50, totalBytes: 50 }));
    expect(state.mode).toBe('exact');
    expect(state.overallTotalBytes).toBe(350);
  });

  it('an estimate is still not a size: both streams must report exact bytes', () => {
    const tracker = createStreamTracker();
    tracker.update(progress({ kind: 'video', formatId: '100022', percent: 100, downloadedBytes: 300, totalBytes: 300 }));
    // The audio line only carries an estimate → its exact size stays unknown.
    const state = tracker.update(progress({ kind: 'audio', formatId: '30216', percent: 100, downloadedBytes: 50, totalBytesEstimate: 50 }));
    expect(state.mode).toBe('degraded');
    expect(state.overallTotalBytes).toBeNull();
  });
});
