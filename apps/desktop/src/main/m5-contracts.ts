/**
 * M5 IPC contracts (task 3, low-risk pure-logic extraction).
 *
 * Extracted VERBATIM from `m5-channels.ts` — the payload whitelist, the M5
 * channel list, the URL-free task DTO projections and the trash-outcome
 * normalisation. Pure logic only: no ports, no `electron`, no `node:*`, no
 * timers, no closure state — every function here maps or validates its
 * arguments and nothing else. `m5-channels.ts` re-exports everything under
 * the ORIGINAL import path, so `m5-host`, `main/index` and the 16 test files
 * that deep-import from `m5-channels.js` keep their exact old surface.
 */
import { IPC_CHANNELS } from '@ytvdlt/shared';
import type { SubtitleArtifactSource, SubtitleOutcome, TaskRecord } from '@ytvdlt/shared';
import type { StreamProgressSnapshot } from '@ytvdlt/shared';
import { classifyFailure, maskUrlSecrets } from '@ytvdlt/core';
import type { FailureKind, TaskAutoRetryState } from '@ytvdlt/core';
import type { LocalFileState, LocalFileStatus as FileStatusBucket } from './local-file-status.js';

/**
 * D-120: one answer per requested path, so "already gone" can never be
 * mistaken for "could not be deleted".
 *
 *   trashed — existed and was moved to the OS recycle bin
 *   missing — ENOENT/ENOTDIR: local cleanup is already complete (idempotent)
 *   error   — a real failure (locked, no permission, volume unavailable…)
 *
 * Legacy adapters may still return plain path strings; those count as
 * `trashed`, preserving the D-87 contract and every existing fake port.
 */
export type TrashFileStatus = 'trashed' | 'missing' | 'error';

export interface TrashFileOutcome {
  readonly path: string;
  readonly status: TrashFileStatus;
  /** The real OS reason; only present for `error`, never a guessed cause. */
  readonly reason?: string;
}

/** Normalise D-87 string replies and D-120 structured replies into one shape. */
export function normalizeTrashOutcomes(
  results: readonly (string | TrashFileOutcome)[],
): readonly TrashFileOutcome[] {
  return results.map((entry) => (typeof entry === 'string'
    ? { path: entry, status: 'trashed' as const }
    : entry));
}

/** Windows path equality: case-insensitive, slash-insensitive. */
export function samePathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase();
}

const PAYLOAD_KEYS: Readonly<Record<string, readonly string[]>> = {
  // D-120: `refreshFileStatus` only asks for a fresh stat; it grants no path
  // access and cannot widen any deletion.
  [IPC_CHANNELS.TASK_LIST]: ['tab', 'query', 'refreshFileStatus'],
  [IPC_CHANNELS.TASK_DETAIL]: ['taskId'],
  // D-87: `withFiles: true` asks the host to recycle the task's artifacts
  // before removing the record. Only valid together with `action: 'remove'`.
  [IPC_CHANNELS.TASK_ACTION]: ['taskId', 'action', 'withFiles'],
  [IPC_CHANNELS.TEMPLATE_LIST]: [],
  [IPC_CHANNELS.TEMPLATE_SAVE]: ['id', 'name', 'args'],
  [IPC_CHANNELS.TEMPLATE_DELETE]: ['id'],
  [IPC_CHANNELS.SETTINGS_GET]: [],
  [IPC_CHANNELS.SETTINGS_SET]: [
    'theme', 'accent', 'motion', 'language', 'privateMode',
    'autoCheckAppUpdate', 'autoCheckEngineUpdate', 'autostart',
    // D-286: installer cleanup after a successful update.
    'autoCleanUpdateInstaller',
  ],
  [IPC_CHANNELS.COMPONENT_STATUS]: [],
  [IPC_CHANNELS.COMPONENT_UPDATE]: [],
  [IPC_CHANNELS.COMPONENT_CHECK]: [],
  [IPC_CHANNELS.COMPONENT_DOWNLOAD]: [],
  [IPC_CHANNELS.COMPONENT_CANCEL]: [],
  [IPC_CHANNELS.APP_UPDATE_STATUS]: [],
  [IPC_CHANNELS.APP_UPDATE_ACTION]: ['action'],
  [IPC_CHANNELS.PATH_ACTION]: ['action', 'kind'],
  [IPC_CHANNELS.DOWNLOAD_START]: [
    'url', 'kind', 'quality', 'audioQuality', 'audioFormat',
    // D-160: opaque id of THIS user submission; the main process binds every
    // pre-check controller of the submission to it. Not a URL / path / ticket.
    'operationId',
    // Stage 3: the subtitle ticket + the per-task subtitle intent. Flat keys on
    // purpose — `validateM5Payload` only sees the top level, so a nested
    // `subtitle: {...}` object would smuggle unvalidated fields past it.
    'previewId', 'subtitleLanguages', 'subtitleAutoCaptions',
    'subtitleConvertTo', 'subtitleEmbed', 'subtitleKeepFile',
    // Task 3: format ticket + structured selection (never a raw `-f` expression).
    'formatPreviewId', 'videoFormatId', 'audioFormatIds',
  ],
  // D-103: the renderer may read occupancy, ask for a manual prune, or change
  // two policy values. It can NEVER pass a file path to this channel.
  [IPC_CHANNELS.THUMBNAIL_CACHE]: ['action', 'enabled', 'maxBytes'],
  // D-114: read-only identity; no input at all.
  [IPC_CHANNELS.APP_INFO]: [],
  // Subtitle preview (stage 2): a link, plus the ticket it replaces (optional).
  // Deliberately NOT accepted: mediaInfo, tracks, formats, paths, argv — the
  // renderer proposes a URL, the main process decides what may be known about
  // it. `previousPreviewId` only releases the superseded ticket.
  [IPC_CHANNELS.SUBTITLE_PREVIEW]: ['url', 'previousPreviewId'],
  [IPC_CHANNELS.SUBTITLE_PREVIEW_CANCEL]: ['previewId'],
  // Task 3: URL + superseded ticket only; never mediaInfo, formats, paths or argv.
  [IPC_CHANNELS.FORMAT_PREVIEW]: ['url', 'previousPreviewId'],
  [IPC_CHANNELS.FORMAT_PREVIEW_CANCEL]: ['previewId'],
  // TXT import: PICK accepts NOTHING (no path, ever). ENQUEUE accepts an opaque
  // single-use id plus the three download enums — never a URL or a file name.
  [IPC_CHANNELS.TXT_IMPORT_PICK]: [],
  [IPC_CHANNELS.TXT_IMPORT_ENQUEUE]: [
    'importId', 'kind', 'quality', 'audioQuality', 'audioFormat', 'operationId',
  ],
  // Playlist batch import: the renderer may name a URL and a ticket, never a
  // PlaylistInfo, an entry URL, a path or an argv token.
  [IPC_CHANNELS.PLAYLIST_PREVIEW]: ['url', 'previousPreviewId'],
  [IPC_CHANNELS.PLAYLIST_PREVIEW_CANCEL]: ['previewId'],
  [IPC_CHANNELS.PLAYLIST_BATCH_ENQUEUE]: [
    'previewId', 'url', 'selectedIds', 'kind', 'quality', 'audioQuality', 'audioFormat',
    'operationId',
  ],
  // D-134: supported-site discovery. LIST takes an optional `refresh` boolean
  // and NOTHING else — the renderer can ask "ask the engine again", never
  // "here is the list". CHECK takes the url being submitted (or, for a batch
  // entry, the one line about to be enqueued) plus an optional `refresh`.
  // Deliberately absent: enginePath, engineVersion, argv, cookies, a format
  // selection, an extractor name — none of them are the renderer's to choose.
  [IPC_CHANNELS.SUPPORTED_SITES]: ['refresh'],
  [IPC_CHANNELS.URL_SUPPORT_CHECK]: ['url', 'refresh', 'operationId'],
  // D-160: CANCEL / STATUS take ONE opaque `operationId` (the renderer's own
  // submission scope). Omitting it keeps the LEGACY scope, never an isolated one.
  [IPC_CHANNELS.URL_SUPPORT_CHECK_CANCEL]: ['operationId'],
  [IPC_CHANNELS.URL_SUPPORT_CHECK_STATUS]: ['operationId'],
  // D-148: CHECK takes NOTHING; ACTION takes ONLY the action enum (no URL).
  [IPC_CHANNELS.STAR_PROMPT_CHECK]: [],
  [IPC_CHANNELS.STAR_PROMPT_ACTION]: ['action'],
  // D-173: exactly ONE key, `text`, and nothing else — no paths, no argv, no
  // html. The value itself is length-capped below.
  [IPC_CHANNELS.CLIPBOARD_WRITE]: ['text'],
  // D-324: the queue page may ask for the shutdown state and may ARM/DISARM
  // it. `armed` is a boolean and `seconds` is an allowlisted integer — no
  // command, no argv, no free-form delay ever reaches this channel.
  [IPC_CHANNELS.POWER_OFF_STATUS]: [],
  [IPC_CHANNELS.POWER_OFF_ARM]: ['armed', 'seconds'],
  // D-327: GET takes NOTHING; SET takes the four control values only (no path,
  // argv, proxy or cookie field — network domain stays unreachable).
  [IPC_CHANNELS.DOWNLOAD_CONTROL_GET]: [],
  [IPC_CHANNELS.DOWNLOAD_CONTROL_SET]: [
    'maxRate', 'concurrency', 'concurrentFragments', 'ipv4Only',
  ],
  // D-342: auth profiles. LIST / IMPORT take NOTHING — the native dialog and the
  // bounded file read live in the main process, so the renderer can never name
  // a path (same rule as TXT_IMPORT_PICK / PATH_ACTION). CONFIRM takes the
  // opaque ticket plus the display name and the domain scope the user picked;
  // DELETE takes one opaque profile id. No path, no cookie value, no URL and no
  // argv token exists on this surface.
  [IPC_CHANNELS.AUTH_PROFILE_LIST]: [],
  [IPC_CHANNELS.AUTH_PROFILE_IMPORT]: [],
  [IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM]: ['importId', 'displayName', 'domains'],
  [IPC_CHANNELS.AUTH_PROFILE_DELETE]: ['profileId'],
  // D-346 (append-only): the in-app sign-in surface. `providerId` is a registry
  // id and `profileId` an opaque UUID — never a URL, an origin, a path or a
  // cookie value, exactly like the four A1 channels above.
  [IPC_CHANNELS.AUTH_PROVIDER_LIST]: [],
  [IPC_CHANNELS.AUTH_LOGIN_START]: ['providerId'],
  [IPC_CHANNELS.AUTH_LOGIN_COMPLETE]: ['providerId'],
  [IPC_CHANNELS.AUTH_LOGIN_CANCEL]: ['providerId'],
  [IPC_CHANNELS.AUTH_LOGOUT]: ['profileId'],
};

export function validateM5Payload(channel: string, payload: unknown): Record<string, unknown> {
  const allowed = PAYLOAD_KEYS[channel];
  if (allowed === undefined) throw new Error(`[m5-ipc] unregistered channel: ${channel}`);
  const record = payload ?? {};
  if (typeof record !== 'object' || Array.isArray(record)) {
    throw new Error(`[m5-ipc] payload must be an object for ${channel}`);
  }
  for (const key of Object.keys(record as Record<string, unknown>)) {
    if (!allowed.includes(key)) throw new Error(`[m5-ipc] payload key not allowed: ${key}`);
  }
  return record as Record<string, unknown>;
}

export interface TaskListItemDto {
  readonly id: string;
  readonly state: string;
  /** D-164: parked in the FIFO; present only when true (old snapshots stay lean). */
  readonly pending?: boolean;
  readonly kind: string;
  readonly title: string;
  readonly uploader: string | null;
  readonly duration: number | null;
  readonly percent: number | null;
  readonly errorCode: string | null;
  /**
   * D-109: stable bucket for the one-line failure brief. `null` when the task
   * holds no error at all; the human sentence is resolved by the renderer from
   * `queue.failure.<kind>`, so switching language needs no new IPC round trip.
   */
  readonly failureKind: FailureKind | null;
  readonly artifactCount: number;
  /** 0.2.1 (D-95): transfer numbers; `null` = unknown, never "zero". */
  readonly downloadedBytes: number | null;
  readonly totalBytes: number | null;
  readonly speedBps: number | null;
  readonly etaSec: number | null;
  /**
   * D-345: the CURRENT STREAM's percent, kept separate from `percent`.
   * `percent` above is the TASK number (`overallPercent ?? lastPercent`), so a
   * multi-stream task never shows a stream number as if it were the task's.
   */
  readonly streamPercent?: number | null;
  /** D-345: `single|exact|degraded|unknown` — how `percent` was derived. */
  readonly streamMode?: string;
  /** D-345: per-stream rows, present only when yt-dlp reported stream identity. */
  readonly streams?: readonly StreamProgressSnapshot[];
  /**
   * D-359: present (true) only while a Running task has reported ONE
   * video-only stream and its request still expects a separate audio stream
   * (auto `bv*+ba/b`, or an explicit `a+b` selector). The card then shows
   * "视频流 · 正在下载 / 音频流 · 尚未开始" instead of hiding every stream row
   * until the audio transfer starts. Absent in every other state — old DTO
   * shapes stay byte-identical.
   */
  readonly awaitsAudioStream?: true;
  /** D-345: byte-weighted task bytes (exact mode only) — `downloadedBytes` /
   *  `totalBytes` above stay the CURRENT stream's numbers. */
  readonly overallDownloadedBytes?: number | null;
  readonly overallTotalBytes?: number | null;
  /**
   * D-353: the REAL size of this run's output (verified artifacts, engine-
   * measured). Present only once a run completed; `null` = never measured.
   * The card uses it for a finished task instead of a per-stream transfer size.
   */
  readonly artifactBytes?: number | null;
  /** D-345: the current stream's speed/ETA. Task-level fields above go null
   *  when several streams are involved — a stream number must not pose as the
   *  task's speed. */
  readonly streamSpeedBps?: number | null;
  readonly streamEtaSec?: number | null;
  /**
   * D-115: how far the run has actually got. `null` / absent means "no reliable
   * information" — the renderer then keeps the previous behaviour rather than
   * assuming a merge. Values: `fetching|downloading|merging|postprocess|verifying`.
   */
  readonly stage?: string | null;
  /** 0.2.1 (D-96): absolute local cover path, or null for the letter badge. */
  readonly thumbPath: string | null;
  /**
   * D-120: stable bucket, never a sentence. Absent when the build has no
   * probe or the task is not `Completed` — the renderer then paints nothing.
   * It is a FILE-system observation and must never change the download state.
   */
  readonly fileStatus?: FileStatusBucket | null;
  /** D-120: same buckets for the containing directory (open-folder branch). */
  readonly dirStatus?: FileStatusBucket | null;
  /**
   * Stage 4: how many subtitle files this run produced. Additive; absent on
   * records that predate subtitle artifacts.
   */
  readonly subtitleCount?: number;
  /** Stage 4: requested-vs-produced verdict (`none|ok|partial|missing`). */
  readonly subtitleOutcome?: SubtitleOutcome;
  /** Stage 4: language tags actually produced, in artifact order, de-duplicated. */
  readonly subtitleLanguages?: readonly string[];
  /** D-381: runtime-only auto-retry view; absent when no plan/counter applies. */
  readonly autoRetry?: TaskAutoRetryState;
}

export interface TaskDetailDto {
  readonly id: string;
  readonly state: string;
  /** D-164: parked in the FIFO; present only when true. */
  readonly pending?: boolean;
  readonly kind: string;
  readonly title: string;
  /** Masked: `token=***REDACTED***`, never the raw signed URL. */
  readonly url: string;
  readonly artifacts: readonly string[];
  readonly percent: number | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  /**
   * Stage 4: subtitle files with their language / format / source. Paths are
   * already exposed through `artifacts`, so this adds no new exposure — it adds
   * the classification the renderer must not try to derive from a file name.
   */
  readonly subtitleFiles?: readonly {
    readonly path: string;
    readonly language: string;
    readonly ext: string;
    readonly source: SubtitleArtifactSource;
  }[];
  readonly subtitleOutcome?: SubtitleOutcome;
  /** D-381: runtime-only auto-retry view; absent when no plan/counter applies. */
  readonly autoRetry?: TaskAutoRetryState;
}

/**
 * D-345: stream rows + the current-stream numbers.
 *
 * Returns an EMPTY object when the run never reported stream identity, so an
 * old snapshot / a single-stream task keeps the exact pre-D-345 DTO shape
 * (no `streams: []` noise for the UI or the screenshot baselines to react to).
 */
/**
 * D-359: will a separate audio stream still follow the single observed stream?
 *
 * True only for a Running task with ONE observed `video`-only stream whose
 * request expects an audio companion:
 *   - `format.formatId === null` → yt-dlp default `bv*+ba/b`; a `video`-only
 *     first stream can only come from the `bv*+ba` branch, so `ba` follows
 *     (a `muxed` first stream never matches this predicate);
 *   - explicit `a+b` selector → the second part is still due;
 *   - explicit single format (`137`, `bestvideo`) is a deliberate video-only
 *     request and must NOT promise an audio stream.
 * A single `audio` / `muxed` / `unknown` stream, any other task state, two or
 * more observed streams, or a missing request all return false.
 */
function awaitsAudioAfterVideo(record: TaskRecord): boolean {
  const streams = record.streams ?? [];
  if (record.state !== 'Running' || streams.length !== 1) return false;
  const only = streams[0];
  if (only === undefined || only.kind !== 'video') return false;
  const request = record.request;
  if (request === null) return false;
  const formatId = request.format.formatId;
  if (formatId === null || formatId.trim() === '') return true;
  return formatId.includes('+');
}

function projectStreams(record: TaskRecord): Partial<TaskListItemDto> {
  const streams = record.streams ?? [];
  if (streams.length === 0) return {};
  const awaiting = awaitsAudioAfterVideo(record);
  const multi = streams.length > 1 || awaiting;
  return {
    ...(awaiting ? { awaitsAudioStream: true as const } : {}),
    streamPercent: record.lastPercent,
    streamMode: record.streamMode ?? 'unknown',
    streams: streams.map((stream) => ({ ...stream })),
    ...(multi
      ? {
        streamSpeedBps: record.lastSpeedBps ?? null,
        streamEtaSec: record.lastEtaSec ?? null,
        overallDownloadedBytes: record.overallDownloadedBytes ?? null,
        overallTotalBytes: record.overallTotalBytes ?? null,
      }
      : {}),
  };
}

/** URL-free projection: the list never needs a link to render a card. */
export function toTaskListItem(
  record: TaskRecord,
  thumbnailPath: string | null = null,
  fileState?: LocalFileState,
  pending = false,
  autoRetry?: TaskAutoRetryState,
): TaskListItemDto {
  // D-359: a pending audio stream makes this a multi-stream presentation even
  // while only the video stream is observed — its speed must not pose as the
  // task's either.
  const awaitingAudio = awaitsAudioAfterVideo(record);
  return {
    id: record.id,
    state: record.state,
    // D-164: `state` alone cannot express "waiting for a slot" — a parked task
    // is `Idle`, exactly like a restored task that will never start on its own.
    // The UI needs the distinction to offer a cancel that actually works.
    ...(pending ? { pending: true } : {}),
    kind: record.kind,
    title: record.mediaInfo?.title ?? record.id,
    uploader: record.mediaInfo?.uploader ?? null,
    duration: record.mediaInfo?.duration ?? null,
    // D-345: `percent` is the TASK number. With a reliable multi-stream
    // denominator that is the byte-weighted total; otherwise it stays the
    // current stream's percent exactly as before (single-stream UX unchanged).
    percent: record.overallPercent ?? record.lastPercent,
    ...(projectStreams(record)),
    errorCode: record.error?.code ?? null,
    // D-109: derived from the stable code only — never from yt-dlp text, and
    // never a localized string (the renderer owns the copy).
    failureKind: record.error === null ? null : classifyFailure(record.error.code),
    artifactCount: record.artifacts.length,
    downloadedBytes: record.lastDownloadedBytes ?? null,
    totalBytes: record.lastTotalBytes ?? null,
    // D-353: the measured output size; `undefined` (not `null`) for records that
    // predate it keeps old snapshots byte-identical.
    ...(record.artifactBytes === undefined ? {} : { artifactBytes: record.artifactBytes }),
    // D-345: a multi-stream run must not present one stream's speed / ETA as the
    // task's. Those move to `streamSpeedBps` / `streamEtaSec` below; the
    // task-level fields stay `null` because the task's real throughput is not
    // observable from separate sequential transfers.
    speedBps: (record.streams?.length ?? 0) > 1 || awaitingAudio ? null : record.lastSpeedBps ?? null,
    etaSec: (record.streams?.length ?? 0) > 1 || awaitingAudio ? null : record.lastEtaSec ?? null,
    // D-115: only the queue knows how far the run got; the renderer must not
    // infer a phase from `percent === 100` (two streams each reach 100%).
    stage: record.lastStage ?? null,
    thumbPath: thumbnailPath,
    // D-120: only a real observation is sent. `undefined` keeps old snapshots
    // byte-identical (no invented "all present" state for unprobed builds).
    ...(fileState === undefined ? {} : { fileStatus: fileState.status, dirStatus: fileState.dirStatus }),
    // Stage 4: subtitle bookkeeping is derived from the task's own manifest;
    // absent (not `0`) when the record predates it, so old snapshots keep
    // painting exactly what they painted before.
    ...(autoRetry === undefined ? {} : { autoRetry }),
    ...(record.subtitleFiles === undefined
      ? {}
      : {
        subtitleCount: record.subtitleFiles.length,
        subtitleLanguages: [...new Set(record.subtitleFiles
          .map((file) => file.language)
          .filter((language) => language !== ''))],
        ...(record.subtitleOutcome === undefined ? {} : { subtitleOutcome: record.subtitleOutcome }),
      }),
  };
}

/** Detail view keeps the URL but masked — same rule as the error report. */
export function toTaskDetail(record: TaskRecord, pending = false, autoRetry?: TaskAutoRetryState): TaskDetailDto {
  return {
    id: record.id,
    state: record.state,
    ...(pending ? { pending: true } : {}),
    kind: record.kind,
    title: record.mediaInfo?.title ?? record.id,
    url: maskUrlSecrets(record.url),
    artifacts: [...record.artifacts],
    percent: record.lastPercent,
    errorCode: record.error?.code ?? null,
    errorMessage: record.error?.message ?? null,
    ...(record.subtitleFiles === undefined
      ? {}
      : {
        subtitleFiles: record.subtitleFiles.map((file) => ({
          path: file.path,
          language: file.language,
          ext: file.ext,
          source: file.source,
        })),
      }),
    ...(record.subtitleOutcome === undefined ? {} : { subtitleOutcome: record.subtitleOutcome }),
    ...(autoRetry === undefined ? {} : { autoRetry }),
  };
}

/** Channel list the preload whitelist must expose (asserted by the tests). */
export const M5_CHANNELS: readonly string[] = [
  IPC_CHANNELS.TASK_LIST,
  IPC_CHANNELS.TASK_DETAIL,
  IPC_CHANNELS.TASK_ACTION,
  IPC_CHANNELS.TEMPLATE_LIST,
  IPC_CHANNELS.TEMPLATE_SAVE,
  IPC_CHANNELS.TEMPLATE_DELETE,
  IPC_CHANNELS.SETTINGS_GET,
  IPC_CHANNELS.COMPONENT_STATUS,
  IPC_CHANNELS.COMPONENT_UPDATE,
  IPC_CHANNELS.COMPONENT_CHECK,
  IPC_CHANNELS.COMPONENT_DOWNLOAD,
  IPC_CHANNELS.COMPONENT_CANCEL,
  IPC_CHANNELS.APP_UPDATE_STATUS,
  IPC_CHANNELS.APP_UPDATE_ACTION,
  IPC_CHANNELS.PATH_ACTION,
  IPC_CHANNELS.SETTINGS_SET,
  IPC_CHANNELS.DOWNLOAD_START,
  IPC_CHANNELS.THUMBNAIL_CACHE,
  IPC_CHANNELS.APP_INFO,
  // Subtitle preview (stage 2, append-only; the fixture PROBE is untouched).
  IPC_CHANNELS.SUBTITLE_PREVIEW,
  IPC_CHANNELS.SUBTITLE_PREVIEW_CANCEL,
  // Task 3: live format preview (append-only).
  IPC_CHANNELS.FORMAT_PREVIEW,
  IPC_CHANNELS.FORMAT_PREVIEW_CANCEL,
  // TXT batch import (append-only).
  IPC_CHANNELS.TXT_IMPORT_PICK,
  IPC_CHANNELS.TXT_IMPORT_ENQUEUE,
  // Playlist batch import (append-only; M3 PLAYLIST_ENQUEUE stays in the
  // fixture gateway and is NOT part of this list).
  IPC_CHANNELS.PLAYLIST_PREVIEW,
  IPC_CHANNELS.PLAYLIST_PREVIEW_CANCEL,
  IPC_CHANNELS.PLAYLIST_BATCH_ENQUEUE,
  // D-134 (append-only): supported-site discovery + per-url pre-check.
  IPC_CHANNELS.SUPPORTED_SITES,
  IPC_CHANNELS.URL_SUPPORT_CHECK,
  // T5 (append-only): user-level pre-check cancellation + batch progress.
  IPC_CHANNELS.URL_SUPPORT_CHECK_CANCEL,
  IPC_CHANNELS.URL_SUPPORT_CHECK_STATUS,
  // D-148 (append-only): the "Star on GitHub" nudge.
  IPC_CHANNELS.STAR_PROMPT_CHECK,
  IPC_CHANNELS.STAR_PROMPT_ACTION,
  // D-173 (append-only): main-process clipboard write (bounded text only).
  IPC_CHANNELS.CLIPBOARD_WRITE,
  // D-324 (append-only): arm/disarm "shut down when this queue finishes" and
  // poll its countdown. Windows-only; the renderer can neither name the
  // command nor choose an arbitrary delay.
  IPC_CHANNELS.POWER_OFF_STATUS,
  IPC_CHANNELS.POWER_OFF_ARM,
  // D-327 (append-only): the download-control panel. Four values the engine
  // already consumes (`-r`, `--concurrent-fragments`, `-4`) plus the queue's
  // live slot limit; the handler layer owns the clamping.
  IPC_CHANNELS.DOWNLOAD_CONTROL_GET,
  IPC_CHANNELS.DOWNLOAD_CONTROL_SET,
  // D-342 (append-only): the auth-profile surface (A1).
  IPC_CHANNELS.AUTH_PROFILE_LIST,
  IPC_CHANNELS.AUTH_PROFILE_IMPORT,
  IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM,
  IPC_CHANNELS.AUTH_PROFILE_DELETE,
  // D-346 (append-only): the in-app sign-in surface (A3).
  IPC_CHANNELS.AUTH_PROVIDER_LIST,
  IPC_CHANNELS.AUTH_LOGIN_START,
  IPC_CHANNELS.AUTH_LOGIN_COMPLETE,
  IPC_CHANNELS.AUTH_LOGIN_CANCEL,
  IPC_CHANNELS.AUTH_LOGOUT,
];

/** Longest URL the preview endpoint will look at (matches the service). */
export const MAX_PREVIEW_URL_LENGTH = 2048;
/**
 * Longest URL the renderer-submitted download channels accept — ONE shared
 * bound for `DOWNLOAD_START` and `URL_SUPPORT_CHECK`, so the pre-check can
 * never hard-reject a URL the enqueue path would have taken. 4096 UTF-16 code
 * units is ~4x the preview-probe bound and far above any real video or
 * playlist URL (long signed CDN tokens included), yet well below the Windows
 * ~32k-char command-line limit the value later reaches through argv — the cap
 * only bounds what can land in argv, logs and the task snapshot. Counted in
 * code units like `MAX_CLIPBOARD_TEXT_CHARS` (D-173): the string is not
 * decoded or truncated here, and the over-limit rejection never echoes the
 * value back.
 */
export const MAX_URL_CHARS = 4096;
/**
 * Opaque ticket shape. `crypto.randomUUID()` is 36 chars of `[0-9a-f-]`, and
 * the classes stay open enough for a future id scheme while still refusing
 * paths, dots, slashes and anything a caller could mistake for a filename.
 */
export const PREVIEW_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Subtitle preview URL: http(s), trimmed, bounded, printable.
 *
 * This is the transport guard only — the service re-validates with the engine's
 * own whitelist (credentials, host, scheme) before anything is spawned.
 */
export function assertPreviewUrl(value: unknown): string {
  if (typeof value !== 'string') throw new Error('[m5-ipc] subtitle preview requires a string url');
  const url = value.trim();
  if (url.length === 0 || url.length > MAX_PREVIEW_URL_LENGTH || /[\u0000-\u001f\u007f]/.test(url)) {
    throw new Error('[m5-ipc] invalid subtitle preview url');
  }
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('[m5-ipc] subtitle preview requires an http(s) url');
  }
  return url;
}

/** `''` is accepted by the caller as "no previous ticket", never as an id. */
export function assertPreviewId(value: unknown): string {
  if (typeof value !== 'string' || !PREVIEW_ID_RE.test(value)) {
    throw new Error('[m5-ipc] invalid previewId');
  }
  return value;
}
