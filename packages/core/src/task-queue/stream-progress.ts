/**
 * Per-task multi-stream progress tracking + task-level aggregation (D-345).
 *
 * Why this module exists: with a merged `bestvideo+bestaudio` download yt-dlp
 * runs two independent transfers and prints two 0→100% runs. The queue used to
 * overwrite its single "last progress" slot on every line, so the card jumped
 * back to 0% (and to the second stream's size) halfway through. This tracker
 * keeps ONE state per stream and derives a byte-weighted task percent from
 * yt-dlp's OWN metadata:
 *
 *     P = Σ downloaded_i / Σ total_i  × 100          (only when exact)
 *
 * Hard rules (see D-345 / the owner's task sheet):
 *   - Never average or sum per-stream percentages.
 *   - A stream that finished keeps its bytes; a later stream starting at 0
 *     can never overwrite it.
 *   - No aggregation unless the expected stream set AND every exact size are
 *     known; otherwise the mode degrades and the caller shows the current
 *     stream instead of an invented total.
 *   - When the denominator would have to change (unknown stream appears, or a
 *     stream's real size disagrees with the manifest), the mode latches to
 *     `degraded` ONCE for the run — it never shrinks a bar that was already
 *     shown as a total.
 *   - Byte watermarks are monotonic per stream: yt-dlp can re-report a lower
 *     offset after a fragment retry, and "bytes already on disk" must not
 *     oscillate. This is a lower bound of real bytes, not a smoothing trick.
 *
 * Pure state machine: no I/O, no timers, no node imports (core layering).
 */
import type {
  EngineEvent, ExpectedStream, StreamAggregateMode, StreamKind, StreamProgressSnapshot,
} from '@ytvdlt/shared';

/** One stream of the current run — the serializable shape published on the record. */
export type StreamProgress = StreamProgressSnapshot;

export interface StreamAggregate {
  readonly streams: readonly StreamProgress[];
  readonly mode: StreamAggregateMode;
  /** Byte-weighted task percent; null unless `mode === 'exact'`. */
  readonly overallPercent: number | null;
  readonly overallDownloadedBytes: number | null;
  readonly overallTotalBytes: number | null;
}

const UNKNOWN_ID = 'unknown';
/** A size that disagrees with the manifest by more than 1% (min 1 KiB) means
 *  the denominator moved — the run degrades instead of silently rescaling. */
const SIZE_TOLERANCE_RATIO = 0.01;
const SIZE_TOLERANCE_MIN_BYTES = 1024;

type ProgressPayload = Extract<EngineEvent, { type: 'progress' }>;

function positive(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function roundPercent(value: number): number {
  const bounded = value > 100 ? 100 : value < 0 ? 0 : value;
  return Math.round(bounded * 10) / 10;
}

/** Can this expected set serve as an exact denominator? */
function exactDenominator(streams: readonly ExpectedStream[]): boolean {
  if (streams.length < 2) return false;
  const seen = new Set<string>();
  for (const stream of streams) {
    if (stream.streamId === UNKNOWN_ID || stream.streamId.trim() === '') return false;
    if (!positive(stream.totalBytes)) return false;
    if (seen.has(stream.streamId)) return false;
    seen.add(stream.streamId);
  }
  return true;
}

export interface StreamTracker {
  /** Feed one progress event; returns the aggregate to publish on the record. */
  update(event: ProgressPayload): StreamAggregate;
  /** Current state without a new event (used after stage changes). */
  snapshot(): StreamAggregate;
  reset(): void;
}

export function createStreamTracker(): StreamTracker {
  /** Expected set, once yt-dlp published it. `null` = never seen. */
  let expected: readonly ExpectedStream[] | null = null;
  /** Latch: the denominator is not trustworthy for the rest of this run. */
  let degraded = false;
  /** Stream states in first-seen order. */
  const streams: StreamProgress[] = [];
  let activeId: string | null = null;

  function mode(): StreamAggregateMode {
    if (expected === null) {
      // No manifest at all: an identifiable single stream is still `single`
      // (the card then shows exactly what it showed before D-345).
      if (streams.length > 1) return 'degraded';
      return streams.length === 0 ? 'unknown' : 'single';
    }
    if (expected.length <= 1) {
      // yt-dlp said `[]` (single format) — but if a SECOND stream really shows
      // up, the manifest was wrong: degrade, never invent a denominator.
      return streams.length > 1 ? 'degraded' : 'single';
    }
    return exactDenominator(expected) && !degraded ? 'exact' : 'degraded';
  }

  function aggregate(): StreamAggregate {
    const current = mode();
    if (current !== 'exact' || expected === null) {
      return {
        streams: streams.map((stream) => ({ ...stream })),
        mode: current,
        overallPercent: null,
        overallDownloadedBytes: null,
        overallTotalBytes: null,
      };
    }
    const totals = new Map<string, number>();
    for (const stream of expected) {
      if (positive(stream.totalBytes)) totals.set(stream.streamId, stream.totalBytes);
    }
    let downloaded = 0;
    let total = 0;
    for (const stream of streams) {
      const streamTotal = stream.totalBytes ?? totals.get(stream.streamId) ?? null;
      if (!positive(streamTotal)) return { ...aggregateWithoutTotal(), mode: 'degraded' };
      total += streamTotal;
      downloaded += stream.downloadedBytes ?? 0;
    }
    // Streams that have not started yet still count in the denominator.
    for (const stream of expected) {
      if (streams.some((entry) => entry.streamId === stream.streamId)) continue;
      const streamTotal = stream.totalBytes;
      if (!positive(streamTotal)) return { ...aggregateWithoutTotal(), mode: 'degraded' };
      total += streamTotal;
    }
    if (total <= 0) return { ...aggregateWithoutTotal(), mode: 'degraded' };
    return {
      streams: streams.map((stream) => ({ ...stream })),
      mode: 'exact',
      overallPercent: roundPercent((downloaded / total) * 100),
      overallDownloadedBytes: downloaded,
      overallTotalBytes: total,
    };
  }

  function aggregateWithoutTotal(): StreamAggregate {
    return {
      streams: streams.map((stream) => ({ ...stream })),
      mode: 'degraded',
      overallPercent: null,
      overallDownloadedBytes: null,
      overallTotalBytes: null,
    };
  }

  function adoptExpected(next: readonly ExpectedStream[]): void {
    if (expected !== null) {
      // yt-dlp repeats the same list on every line; a DIFFERENT list mid-run
      // means the denominator moved. Freeze what we already published.
      if (next.length !== expected.length) degraded = true;
      return;
    }
    expected = next;
  }

  function markPreviousComplete(nextActiveId: string): void {
    for (const stream of streams) {
      if (stream.streamId !== nextActiveId && stream.status === 'downloading') {
        // A different stream started after this one: yt-dlp runs requested
        // formats sequentially, so the previous transfer is over.
        replace(stream.streamId, { ...stream, status: 'complete' });
      }
    }
  }

  function replace(streamId: string, next: StreamProgress): void {
    const index = streams.findIndex((stream) => stream.streamId === streamId);
    if (index >= 0) streams[index] = next;
    else streams.push(next);
  }

  function find(streamId: string): StreamProgress | undefined {
    return streams.find((stream) => stream.streamId === streamId);
  }

  return {
    update(event: ProgressPayload): StreamAggregate {
      if (event.expectedStreams !== undefined) adoptExpected(event.expectedStreams);
      const identity = event.stream;
      const streamId = identity?.streamId ?? UNKNOWN_ID;

      // An id we were not told about: the set is not what yt-dlp promised.
      if (expected !== null && expected.length > 0
        && !expected.some((stream) => stream.streamId === streamId)) {
        degraded = true;
      }

      const previous = find(streamId);
      if (streamId !== activeId) {
        markPreviousComplete(streamId);
        activeId = streamId;
      }

      const watermark = event.downloadedBytes === null ? null : Math.max(
        previous?.downloadedBytes ?? 0,
        event.downloadedBytes,
      );
      const reportedTotal = positive(event.totalBytes) ? event.totalBytes : null;
      const planned = expected?.find((stream) => stream.streamId === streamId) ?? null;
      if (reportedTotal !== null && planned !== null && positive(planned.totalBytes)) {
        const drift = Math.abs(reportedTotal - planned.totalBytes);
        if (drift > Math.max(SIZE_TOLERANCE_MIN_BYTES, planned.totalBytes * SIZE_TOLERANCE_RATIO)) {
          degraded = true;
        }
      }
      const totalBytes = reportedTotal ?? planned?.totalBytes ?? previous?.totalBytes ?? null;
      const totalBytesEstimate = positive(event.totalBytesEstimate)
        ? event.totalBytesEstimate
        : (positive(planned?.totalBytesEstimate)
          ? planned.totalBytesEstimate
          : previous?.totalBytesEstimate ?? null);

      const percent = event.percent !== null && Number.isFinite(event.percent)
        ? roundPercent(event.percent) : previous?.percent ?? null;
      const complete = (positive(totalBytes) && watermark !== null && watermark >= totalBytes)
        || (percent !== null && percent >= 100);

      replace(streamId, {
        streamId,
        kind: identity === undefined ? (previous?.kind ?? 'unknown') : identity.kind,
        formatId: identity?.formatId ?? previous?.formatId ?? null,
        downloadedBytes: watermark ?? previous?.downloadedBytes ?? null,
        totalBytes,
        totalBytesEstimate,
        percent,
        status: complete ? 'complete' : 'downloading',
      });
      return aggregate();
    },

    snapshot(): StreamAggregate {
      return aggregate();
    },

    reset(): void {
      expected = null;
      degraded = false;
      streams.length = 0;
      activeId = null;
    },
  };
}
