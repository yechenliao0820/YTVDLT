/**
 * Progress template constants (D-18 / D-345).
 *
 * yt-dlp is told to emit exactly these 10 fields behind a unique prefix, so the
 * parser can ignore all human-readable `[download]` / `[info]` lines.
 *
 * D-345: the last four fields exist to identify the STREAM a line belongs to
 * without guessing. Verified against the bundled 2026.10.26 build (`--help`:
 * "The video's fields are accessible under the `info` key"):
 *   - `info.format_id`   — that transfer's format id (e.g. `137` / `140`)
 *   - `info.vcodec`      — `none` for an audio-only transfer
 *   - `info.acodec`      — `none` for a video-only transfer
 *   - `info.requested_downloads` — JSON list of the formats this task will
 *     download, each with `filesize` / `filesize_approx`; empty (`[]`) when the
 *     task is a single format. This is what lets the queue know the denominator
 *     BEFORE the first stream finishes instead of shrinking the bar mid-run.
 */

/** Unique line prefix; only lines starting with this enter the event stream. */
export const PROGRESS_LINE_PREFIX = 'YTVDLT|';

/** Separator used by the template. */
export const PROGRESS_FIELD_SEPARATOR = '|';

/**
 * Value for `--progress-template`.
 * NOTE: this string already carries the `download:` stage prefix, so `buildDownload`
 * passes it verbatim (adding another `download:` would double the prefix).
 */
export const YTVDLT_PROGRESS_TEMPLATE =
  'download:YTVDLT|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|'
  + '%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|'
  + '%(progress.elapsed)s|%(info.format_id)s|%(info.vcodec)s|%(info.acodec)s|'
  + '%(info.requested_downloads.:.{format_id,vcodec,acodec,filesize,filesize_approx})#j';

/** `--progress-delta` value: throttle line rate to avoid flooding the stdout pipe. */
export const PROGRESS_DELTA_SECONDS = '0.5';

/**
 * Number of `|`-separated segments in a progress line (prefix + 10 fields).
 * The separator is `|`, which never appears inside the four metadata fields;
 * the parser still splits with a limit so a pathological value cannot shift
 * the numeric columns.
 */
export const PROGRESS_SEGMENT_COUNT = 11;
