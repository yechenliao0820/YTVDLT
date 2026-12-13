/**
 * Pure progress-line parser (D-18, A-4.4-11 / A-4.4-12 / A-M2-05..07).
 *
 * Only lines beginning with `YTVDLT|` are considered; every human-readable
 * `[download]` / `[info]` line is ignored. Any unusable field becomes `null`,
 * never NaN / Infinity / negative.
 *
 * D-345: the line also carries the stream's identity — but ONLY as yt-dlp
 * reported it (`info.format_id` / `info.vcodec` / `info.acodec`). This parser
 * never guesses a kind from size, extension or order: when the codec fields
 * are unusable the kind is `unknown`.
 */
import type {
  ExpectedStream, ProgressEvent, ProgressStage, StreamIdentity, StreamKind,
} from '@ytvdlt/shared';
import {
  PROGRESS_LINE_PREFIX, PROGRESS_FIELD_SEPARATOR, PROGRESS_SEGMENT_COUNT,
} from './progress-template.js';

/** Tokens yt-dlp emits when a value is unavailable. */
const NULL_TOKENS = new Set(['', 'NA', 'N/A', 'None', 'null', 'undefined']);

/** Pre-D-345 line: prefix + 6 numeric fields, no stream identity. */
const LEGACY_SEGMENT_COUNT = 7;

/** Same set, case-insensitive: yt-dlp prints `none` for an absent codec. */
function isAbsentToken(raw: string | undefined): boolean {
  const token = (raw ?? '').trim();
  return token === '' || token.toLowerCase() === 'none' || NULL_TOKENS.has(token);
}

/** Parse one numeric field; unusable values (incl. negatives) become null. */
export function parseNumericField(raw: string): number | null {
  const token = raw.trim();
  if (NULL_TOKENS.has(token)) return null;
  const value = Number(token);
  if (!Number.isFinite(value)) return null;
  if (value < 0) return null;
  // `0` is a legal observation (e.g. stalled speed) and is returned as-is.
  return value;
}

/**
 * D-345: stream kind from the codec fields ONLY.
 * `vcodec`/`acodec` are `none` (or NA) on the side that is not in the file, so
 * "both present" means a muxed file, not a guess.
 */
export function streamKindOf(vcodec: string | undefined, acodec: string | undefined): StreamKind {
  const hasVideo = !isAbsentToken(vcodec);
  const hasAudio = !isAbsentToken(acodec);
  if (hasVideo && hasAudio) return 'muxed';
  if (hasVideo) return 'video';
  if (hasAudio) return 'audio';
  return 'unknown';
}

/** A non-empty format id, or null. `NA`/`none` are not ids. */
function formatIdOf(raw: string | undefined): string | null {
  if (isAbsentToken(raw)) return null;
  return (raw as string).trim();
}

/**
 * D-345: parse `info.requested_downloads` (already rendered as JSON by the
 * template). Returns:
 *   - `undefined`  — yt-dlp did not publish it (or it is unusable) → unknown set
 *   - `[]`         — yt-dlp's own answer for a single-format task
 *   - entries      — the streams this task will download, in download order
 * Malformed entries are dropped, never invented; duplicate ids are kept so the
 * aggregator can refuse to use an ambiguous set.
 *
 * D-353: an EMPTY list is not an answer either. Measured on the bundled
 * 2026.10.26 build (`-f 100022+30216`, i.e. two streams): the rendered field is
 * `[]` on every line, and `%(info.requested_downloads)j` / `.0.filesize` /
 * `.:j` all render `NA` — the key is simply not reachable from the progress
 * template. Treating that `[]` as "yt-dlp says one format" latched the run to
 * `degraded` for every merged download, so the card could never show a task
 * total. `[]` therefore means "no manifest", exactly like `NA`.
 */
export function parseExpectedStreams(raw: string | undefined): ExpectedStream[] | undefined {
  const token = (raw ?? '').trim();
  if (token === '' || NULL_TOKENS.has(token)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(token);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  if (parsed.length === 0) return undefined;
  const streams: ExpectedStream[] = [];
  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const rawId = typeof record['format_id'] === 'string' ? record['format_id'] : undefined;
    const formatId = formatIdOf(rawId);
    const vcodec = typeof record['vcodec'] === 'string' ? record['vcodec'] : undefined;
    const acodec = typeof record['acodec'] === 'string' ? record['acodec'] : undefined;
    const totalBytes = parseNumericField(String(record['filesize'] ?? ''));
    const totalBytesEstimate = parseNumericField(String(record['filesize_approx'] ?? ''));
    streams.push({
      streamId: formatId ?? 'unknown',
      kind: streamKindOf(vcodec, acodec),
      formatId,
      totalBytes: totalBytes !== null && totalBytes > 0 ? totalBytes : null,
      totalBytesEstimate: totalBytesEstimate !== null && totalBytesEstimate > 0
        ? totalBytesEstimate : null,
    });
  }
  return streams;
}

/** Identity from one line; always present so the queue never has to guess. */
function streamOf(
  formatIdRaw: string | undefined,
  vcodec: string | undefined,
  acodec: string | undefined,
): StreamIdentity {
  const formatId = formatIdOf(formatIdRaw);
  return { streamId: formatId ?? 'unknown', kind: streamKindOf(vcodec, acodec), formatId };
}

function clampPercent(value: number): number {
  // Inputs are built from two non-negative values, so only the upper bound
  // can ever be exceeded (downloaded > total while yt-dlp settles estimates).
  if (value > 100) return 100;
  return Math.round(value * 10) / 10;
}

/**
 * Parse a single stdout line.
 * @returns a ProgressEvent, or null when the line is not a progress line.
 */
export function parseProgressLine(line: string, taskId: string): ProgressEvent | null {
  // Defensive: chunk callbacks are typed, but a bad caller must not crash the run.
  if (typeof line !== 'string') return null;
  const trimmed = line.trim();
  if (!trimmed.startsWith(PROGRESS_LINE_PREFIX)) return null;

  // D-345: the LAST field is a JSON list, and JSON string values may contain
  // the separator. Split without a limit, then re-join everything from the
  // expected-stream column on — `String.split(sep, limit)` would DROP the tail
  // instead of keeping it (measured on this runtime), which silently loses the
  // manifest. The numeric columns stay at their own indices.
  const parts = trimmed.split(PROGRESS_FIELD_SEPARATOR);
  let segments: string[];
  if (parts.length === LEGACY_SEGMENT_COUNT) {
    // Pre-D-345 line: no stream identity.
    segments = parts;
  } else if (parts.length >= PROGRESS_SEGMENT_COUNT) {
    segments = parts.slice(0, PROGRESS_SEGMENT_COUNT - 1);
    segments.push(parts.slice(PROGRESS_SEGMENT_COUNT - 1).join(PROGRESS_FIELD_SEPARATOR));
  } else {
    return null;
  }
  if (segments.length !== PROGRESS_SEGMENT_COUNT && segments.length !== LEGACY_SEGMENT_COUNT) {
    return null;
  }

  // Segment count is exact, so indices 1..6 always exist.
  const downloadedBytes = parseNumericField(segments[1] as string);
  const totalBytes = parseNumericField(segments[2] as string);
  const totalEstimate = parseNumericField(segments[3] as string);
  const speedBps = parseNumericField(segments[4] as string);
  const etaSec = parseNumericField(segments[5] as string);
  const elapsedSec = parseNumericField(segments[6] as string);

  let percent: number | null = null;
  if (downloadedBytes !== null && totalBytes !== null && totalBytes > 0) {
    percent = clampPercent((downloadedBytes / totalBytes) * 100);
  } else if (downloadedBytes !== null && totalEstimate !== null && totalEstimate > 0) {
    percent = clampPercent((downloadedBytes / totalEstimate) * 100);
  }

  const expected = segments.length === PROGRESS_SEGMENT_COUNT
    ? parseExpectedStreams(segments[10]) : undefined;
  return {
    taskId,
    stage: 'downloading',
    percent,
    downloadedBytes,
    totalBytes,
    totalBytesEstimate: totalEstimate,
    speedBps,
    etaSec,
    elapsedSec,
    // D-345: identity is always reported for a new-format line; a legacy line
    // has no metadata columns at all, so it stays `undefined` (never guessed).
    ...(segments.length === PROGRESS_SEGMENT_COUNT
      ? { stream: streamOf(segments[7], segments[8], segments[9]) }
      : {}),
    ...(expected === undefined ? {} : { expectedStreams: expected }),
    rawLine: trimmed,
  };
}

/**
 * Parse a whole stdout buffer into events.
 * Keeps a trailing partial line in `rest` so chunk boundaries are lossless.
 */
export function parseProgressChunk(
  buffer: string,
  taskId: string,
): { events: ProgressEvent[]; rest: string } {
  const lines = buffer.split(/\r?\n/);
  // split() always yields at least one element, so pop() is never undefined.
  const rest = lines.pop() as string;
  const events: ProgressEvent[] = [];
  for (const line of lines) {
    const event = parseProgressLine(line, taskId);
    if (event !== null) events.push(event);
  }
  return { events, rest };
}

/**
 * M3 B3 / D-18 · split a multi-stream progress stream into monotonic stages.
 *
 * With `bestvideo+bestaudio` yt-dlp prints two independent 0->100% runs, so a
 * naive "percent must increase" assertion fails at the stream boundary. A new
 * segment starts when the stage changes OR percent drops. Callers can then
 * assert monotonicity PER SEGMENT instead of across the whole run.
 */
export interface ProgressStageSegment {
  readonly index: number;
  readonly stage: ProgressStage;
  /** Index of the first event in this segment (inclusive). */
  readonly startEvent: number;
  /** Index after the last event in this segment (exclusive). */
  readonly endEvent: number;
  readonly percents: readonly number[];
  /** True when every observed percent in the segment is non-decreasing. */
  readonly monotonic: boolean;
}

function finalizeSegment(
  index: number,
  stage: ProgressStage,
  startEvent: number,
  endEvent: number,
  percents: readonly number[],
): ProgressStageSegment {
  let monotonic = true;
  for (let i = 1; i < percents.length; i += 1) {
    if ((percents[i] as number) < (percents[i - 1] as number)) {
      monotonic = false;
      break;
    }
  }
  return { index, stage, startEvent, endEvent, percents, monotonic };
}

export function segmentProgressByStage(
  events: readonly ProgressEvent[],
): ProgressStageSegment[] {
  if (!Array.isArray(events) || events.length === 0) return [];
  const segments: ProgressStageSegment[] = [];
  let stage: ProgressStage = 'downloading';
  let startEvent = 0;
  let percents: number[] = [];
  let lastPercent: number | null = null;
  let open = false;

  events.forEach((event, index) => {
    const eventStage: ProgressStage = event?.stage === 'postprocess' ? 'postprocess' : 'downloading';
    const raw = event?.percent;
    const percent = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    const needsNewSegment = !open
      || eventStage !== stage
      || (percent !== null && lastPercent !== null && percent < lastPercent);
    if (needsNewSegment) {
      if (open) {
        segments.push(finalizeSegment(segments.length, stage, startEvent, index, percents));
      }
      stage = eventStage;
      startEvent = index;
      percents = [];
      lastPercent = null;
      open = true;
    }
    if (percent !== null) {
      percents.push(percent);
      lastPercent = percent;
    }
  });
  if (open) {
    segments.push(finalizeSegment(segments.length, stage, startEvent, events.length, percents));
  }
  return segments;
}
