/** Task state machine + serializable snapshots. Pure types only. */
import type { AppError, ErrorCode } from './errors.js';
import type { MediaInfo } from './media.js';
import type { DownloadRequest } from './request.js';
import type { EngineEvent, EngineStage } from './events.js';
import type { StreamAggregateMode, StreamProgressSnapshot } from './progress.js';
import type { SubtitleFileLink, SubtitleOutcome } from './subtitle-artifact.js';

/**
 * 8 states, aligned with Seal `Task.kt` (the original 7) plus D-383 `Paused`.
 * `Completed` is terminal. `Paused` is a resting state: not terminal, not a
 * failure, not canceled — it keeps its partial files and resumes through the
 * ordinary FIFO (Paused -> ReadyWithInfo -> Running).
 */
export type TaskState =
  | 'Idle' | 'FetchingInfo' | 'ReadyWithInfo'
  | 'Running' | 'Completed' | 'Error' | 'Canceled'
  | 'Paused';

export type DownloadKind = 'video' | 'audio';

/** Serializable task snapshot (no functions / CancelHandle). */
export interface TaskRecord {
  id: string;
  url: string;
  kind: DownloadKind;
  state: TaskState;
  createdAt: string;
  updatedAt: string;
  /** Cached after a successful probe; `restart` can skip re-probing. */
  mediaInfo: MediaInfo | null;
  /** Immutable DownloadRequest snapshot (five domains). */
  request: DownloadRequest | null;
  /** Absolute artifact paths, filled after manifest parsing. */
  artifacts: string[];
  /**
   * Last progress percent; preserved across cancel/failure so a stopped task
   * still shows where it stopped. `restart()` clears it (D-107): a retry is a
   * new run, and the previous attempt's number must not be shown as this one's.
   * `null` = unknown — never coerce it to 0.
   */
  lastPercent: number | null;
  /**
   * 0.2.1 (D-95): the last observed transfer numbers, so the queue card can
   * show "12.3 MB / 48.0 MB · 4.2 MB/s · 剩余 1:32" instead of a bare percent.
   * All optional: an old `tasks.json` simply has none of them, and `null`
   * always means "unknown", never zero.
   */
  lastDownloadedBytes?: number | null;
  lastTotalBytes?: number | null;
  lastSpeedBps?: number | null;
  lastEtaSec?: number | null;
  /**
   * D-345: per-stream progress of the CURRENT run, in the order yt-dlp started
   * the streams. Empty/absent = no stream identity was ever reported (legacy
   * engine output, old snapshot), and the card then keeps its pre-D-345 shape.
   */
  streams?: readonly StreamProgressSnapshot[];
  /**
   * D-345: how trustworthy `overallPercent` is for this run:
   * `single` (one stream), `exact` (byte-weighted total), `degraded` (multi
   * stream but no reliable denominator) or `unknown` (no identity at all).
   */
  streamMode?: StreamAggregateMode;
  /**
   * D-345: byte-weighted TASK percent. Set only in `exact` mode — never a
   * per-stream percent renamed, and never computed by averaging percentages.
   */
  overallPercent?: number | null;
  overallDownloadedBytes?: number | null;
  overallTotalBytes?: number | null;
  /**
   * D-353: the real size of what this run LEFT ON DISK — the sum of the verified
   * artifact sizes (after subtitle cleanup), measured by the engine when it
   * handed each file over. `null`/absent = never measured.
   *
   * This is not the same number as `overallTotalBytes`: streams are downloaded
   * separately and then merged, so the stream sum is a transfer figure while
   * this is the file the user actually gets. The card shows THIS at completion,
   * which is why a 245 MB merged video no longer reports its 50 MB audio track.
   */
  artifactBytes?: number | null;
  /**
   * D-115: the furthest real stage this run has reached, so a card that is
   * still `Running` can say "merging / finalizing" instead of pretending the
   * transfer is still going. Optional: an older `tasks.json` has no value and
   * the UI then keeps the previous behaviour.
   */
  lastStage?: EngineStage | null;
  error: AppError | null;
  /** When true, completion does NOT write history. */
  privateMode: boolean;
  /** Whether post-processing happened (decides C2 vs C8). */
  postprocessed: boolean;
  /**
   * Stage 4: subtitle files this run produced, each linked to its media.
   * Optional so every pre-existing `tasks.json` / test fixture stays valid; the
   * queue only fills it after a successful verification. `restart()` clears it
   * — a retry is a NEW run and must not inherit the previous attempt's list.
   */
  subtitleFiles?: readonly SubtitleFileLink[];
  /**
   * Stage 4: requested-vs-produced reconciliation. `none` = no subtitles were
   * asked for; absent = older record that predates this field.
   */
  subtitleOutcome?: SubtitleOutcome;
  /**
   * A2 (D-343): the Cookie Profile this task was bound to at intake.
   *
   * Optional and append-only: an older `tasks.json` has no `auth` at all and
   * means "no binding". The binding is resolved ONCE, before enqueue; the run
   * never re-resolves it from the URL, so a profile deleted afterwards makes
   * the task fail with `AUTH_PROFILE_MISSING` instead of silently switching
   * to another account. No path, no cookie value, no vault location.
   */
  auth?: TaskAuthBinding;
}

/** Non-sensitive, stable credential binding carried by a task (A2 · D-343). */
export interface TaskAuthBinding {
  readonly profileId: string;
  readonly providerId: string;
  /** ISO timestamp of the intake resolution. */
  readonly boundAt: string;
}

export interface TaskSnapshot {
  schemaVersion: 1;
  savedAt: string;
  tasks: TaskRecord[];
}

/**
 * D-382: runtime auto-retry lifecycle signal (never persisted, no TaskRecord
 * field). `waiting` = a timer is armed; `requeueing` = the timer fired and the
 * task is re-entering the FIFO; `exhausted` = all automatic retries were used
 * and the last failure is still retryable; `stopped` = the cycle ended for any
 * other reason (non-retryable error, allowlist miss, snapshot write failure).
 */
export type AutoRetryEventPhase = 'waiting' | 'requeueing' | 'exhausted' | 'stopped';

export interface AutoRetryEvent {
  readonly type: 'auto-retry';
  readonly taskId: string;
  readonly phase: AutoRetryEventPhase;
  readonly errorCode?: ErrorCode;
}

/** TaskQueue outward events: state changes + auto-retry lifecycle + frozen engine events. */
export type TaskEvent =
  | { type: 'state-changed'; taskId: string; from: TaskState; to: TaskState }
  | AutoRetryEvent
  | EngineEvent;
