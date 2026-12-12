/**
 * Structured progress DTO (replaces Seal's discarded second callback arg).
 * Pure types only — no I/O, no node imports.
 *
 * D-345 (multi-stream): a progress line describes ONE transfer. With a merged
 * `bestvideo+bestaudio` download yt-dlp runs two independent transfers, so the
 * line also carries the identity of the stream it belongs to, plus — when the
 * source provides it — the set of streams this task is expected to download.
 * Nothing here is inferred from file size, extension, order or a percent drop.
 */

export type ProgressStage = 'downloading' | 'postprocess';

/**
 * Which media stream a transfer belongs to, decided ONLY from yt-dlp's own
 * `info.vcodec` / `info.acodec` for that transfer:
 *   - video   : video codec present, audio codec absent/none
 *   - audio   : audio codec present, video codec absent/none
 *   - muxed   : both present (one file already carries picture + sound)
 *   - unknown : neither field usable — never guessed from size or order
 */
export type StreamKind = 'video' | 'audio' | 'muxed' | 'unknown';

/** Identity of the stream a single progress event belongs to. */
export interface StreamIdentity {
  /** Stable per-run id: `info.format_id` when yt-dlp reported one, else `unknown`. */
  streamId: string;
  kind: StreamKind;
  /** Raw `info.format_id`; null when the source did not provide one. */
  formatId: string | null;
}

/**
 * One stream the task is EXPECTED to download, as reported by yt-dlp before the
 * bytes move (`info.requested_downloads`). `totalBytes` is exact when the
 * source published `filesize`; an estimate stays in `totalBytesEstimate` and is
 * never used as an exact denominator (see `stream-progress.ts`).
 */
export interface ExpectedStream {
  streamId: string;
  kind: StreamKind;
  formatId: string | null;
  totalBytes: number | null;
  totalBytesEstimate: number | null;
}

/**
 * How trustworthy the task-level number is (D-345):
 *   single   — one stream; task percent IS the stream percent (pre-D-345 UX)
 *   exact    — ≥2 expected streams, every exact size known → byte-weighted
 *   degraded — multi-stream but the denominator is not reliable
 *   unknown  — no stream identity at all (legacy line / source without ids)
 */
export type StreamAggregateMode = 'single' | 'exact' | 'degraded' | 'unknown';

/**
 * D-345: one stream of the current run, as published on the task record and
 * over IPC. Field names match `StreamProgress` in core's stream tracker; this
 * is the serializable snapshot, not the tracker itself.
 */
export interface StreamProgressSnapshot {
  readonly streamId: string;
  readonly kind: StreamKind;
  readonly formatId: string | null;
  readonly downloadedBytes: number | null;
  readonly totalBytes: number | null;
  readonly totalBytesEstimate: number | null;
  /** This stream's own percent (never the task's). */
  readonly percent: number | null;
  readonly status: 'downloading' | 'complete';
}

export interface ProgressEvent {
  taskId: string;
  stage: ProgressStage;
  /** This STREAM's percent (0–100); null when both total and estimate are missing. */
  percent: number | null;
  downloadedBytes: number | null;
  totalBytes: number | null;
  /** yt-dlp's own `total_bytes_estimate`; never an exact denominator. */
  totalBytesEstimate: number | null;
  /** bytes/second; null when unknown (UI shows "—"). */
  speedBps: number | null;
  etaSec: number | null;
  elapsedSec: number | null;
  /**
   * D-345: this transfer's stream identity. Optional and append-only: an older
   * template / a test double may not carry it, and `undefined` means "this
   * build cannot tell", never "video" or "audio".
   */
  stream?: StreamIdentity;
  /**
   * D-345: every stream this task is expected to download. Parsed from the
   * same line (yt-dlp repeats `requested_downloads` on each progress line), so
   * the queue learns the denominator BEFORE the first byte of the first stream.
   * Absent when the source did not publish it.
   */
  expectedStreams?: readonly ExpectedStream[];
  /** Raw (already-redacted) line, kept for logs/troubleshooting. */
  rawLine: string;
}
