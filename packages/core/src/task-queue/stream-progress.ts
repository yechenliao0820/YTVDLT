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
 *   - D-353: when NO manifest is usable (this build's `requested_downloads` is
 *     unreachable — measured `[]` on a two-stream run) but every observed
 *     stream has finished and reported its own exact size, the denominator IS
 *     known: nothing can still be missing. That total is real, and it is the
 *     only reason a merged download can show a task-level size at all.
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
  /**
   * D-353: a task total has already been published from the OBSERVED set (no
   * manifest was available). If another stream then shows up, the denominator
   * would have to grow — the exact "bar shrinks" case D-345 forbids — so the
   * rest of the run degrades instead of recomputing a smaller total.
   */
  let publishedObservedTotal = false;

  /** D-353: every observed stream finished AND reported an exact size. */
  function observedSetComplete(): boolean {
    if (streams.length < 2) return false;
    return streams.every((stream) => stream.status === 'complete' && positive(stream.totalBytes));
  }

  function mode(): StreamAggregateMode {
    if (expected === null || expected.length <= 1) {
      // D-353: no usable manifest (yt-dlp's `requested_downloads` is not
      // reachable in this build, see `parseExpectedStreams`) or an explicit
      // single-format answer. A second stream really showing up still means the
      // manifest was not an answer — but once EVERY observed stream has
      // finished and reported its own exact size, the denominator is known with
      // certainty: nothing can still be missing. That is a real total, derived
      // from yt-dlp's own numbers, not an invented one.
      if (streams.length > 1) {
        return !degraded && observedSetComplete() ? 'exact' : 'degraded';
      }
      return streams.length === 0 ? 'unknown' : 'single';
    }
    return exactDenominator(expected) && !degraded ? 'exact' : 'degraded';
  }

  function aggregate(): StreamAggregate {
    const current = mode();
    if (current !== 'exact') {
      return {
        streams: streams.map((stream) => ({ ...stream })),
        mode: current,
        overallPercent: null,
        overallDownloadedBytes: null,
        overallTotalBytes: null,
      };
    }
    const planned = new Map<string, number>();
    if (expected !== null) {
      for (const stream of expected) {
        if (positive(stream.totalBytes)) planned.set(stream.streamId, stream.totalBytes);
      }
    }
    let downloaded = 0;
    let total = 0;
    for (const stream of streams) {
      const streamTotal = stream.totalBytes ?? planned.get(stream.streamId) ?? null;
      if (!positive(streamTotal)) return aggregateWithoutTotal();
      total += streamTotal;
      downloaded += stream.downloadedBytes ?? 0;
    }
    // Streams that have not started yet still count in the denominator — only
    // possible when a manifest exists; the observed-set path has none.
    if (expected !== null) {
      for (const stream of expected) {
        if (streams.some((entry) => entry.streamId === stream.streamId)) continue;
        const streamTotal = stream.totalBytes;
        if (!positive(streamTotal)) return aggregateWithoutTotal();
        total += streamTotal;
      }
    }
    if (total <= 0) return aggregateWithoutTotal();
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
      // D-353: a total already published from the observed set must not be
      // recomputed against a denominator that just grew — a stream appearing
      // after the earlier ones reported complete is the "bar shrinks" case.
      if (publishedObservedTotal && find(streamId) === undefined) degraded = true;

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
      const next = aggregate();
      // D-353: remember whether this total came from the observed set alone —
      // only that path can be invalidated by a later stream.
      if (next.mode === 'exact' && (expected === null || expected.length <= 1)) {
        publishedObservedTotal = true;
      }
      return next;
    },

    snapshot(): StreamAggregate {
      return aggregate();
    },

    reset(): void {
      expected = null;
      degraded = false;
      streams.length = 0;
      activeId = null;
      publishedObservedTotal = false;
    },
  };
}
