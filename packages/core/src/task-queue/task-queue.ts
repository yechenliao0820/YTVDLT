/**
 * TaskQueue — concurrent execution with a bounded number of slots.
 *
 * M2 shipped a strictly serial queue; M4-2 (A-4.4-09 / 原始验收 ①) generalises
 * it: `concurrency` slots (default 3, clamped 1..8), FIFO auto-fill, and
 * `concurrency: 1` reproduces the M2 serial behaviour exactly.
 *
 * CD-12 ordering iron rule is unchanged: `history.add()` and `Completed` happen
 * ONLY after `verify().ok === true`. Cancel/failure/failed-verification never
 * write history.
 */
import type {
    DownloadEngine, EngineEvent, EngineStage, TaskRecord, TaskEvent, TaskState, AppError,
    CorePorts, ExpectedArtifactManifest, TaskSnapshot,
    SubtitleFileLink, DownloadRequest, ErrorCode, AutoRetryEventPhase,
  } from '@ytvdlt/shared';
import { isForwardStage } from '@ytvdlt/shared';
import type { ICancelHandle, IArtifactVerifier, IHistoryStore, ITaskQueue, ITaskStore } from '../ports.js';
import { detectPostprocessed } from '../download-flags.js';
import { resolveDownloadPlan } from '../decision/download-plan.js';
import {
  buildSubtitleLinks, evaluateSubtitleOutcome,
} from '../artifact-classify/index.js';
import { evaluateArtifactAcceptance } from './artifact-acceptance.js';
import {
  readOutputDirForCopySuffix, scanOutputTreeForCopySuffix, syntheticCopySuffixNames,
  withCopySuffix, type CopySuffixClaim,
} from './copy-suffix.js';
import { discardEmbeddedSubtitleArtifacts, isArtifactSharedWithOtherTasks } from './subtitle-ownership.js';
import { assertTransition } from './state-machine.js';
import { createProbeAbort } from './probe-abort.js';
import { normalizeConcurrency, DEFAULT_CONCURRENCY } from './concurrency.js';
import {
  snapshotFingerprint, buildPersistProjection, persistableRecords,
} from './snapshot-projection.js';
import { buildHistoryEntry, sumArtifactBytes } from './history-entry.js';
import { toAppError } from './app-error.js';
import {
  AUTO_RETRY_MAX_ATTEMPTS, createDefaultAutoRetryScheduler, decideAutoRetry,
  type AutoRetryScheduler, type AutoRetryTimerHandle, type TaskAutoRetryState,
} from './auto-retry.js';
import { CODE_META } from '../error-mapper/rules.js';
// D-345: per-stream tracking + byte-weighted task percent. The class below owns
// the tracker instances (one per task); the module owns the state machine.
import { createStreamTracker, type StreamTracker } from './stream-progress.js';

// Task-6 split compat: the concurrency rule moved verbatim to
// `./concurrency.js` — these re-exports keep every old import path working
// (deep `task-queue.js` importers and the `@ytvdlt/core` barrel alike).
export { MAX_CONCURRENCY, DEFAULT_CONCURRENCY, normalizeConcurrency } from './concurrency.js';

export interface TaskQueueDeps {
  ports: CorePorts;
  engine: DownloadEngine;
  verifier: IArtifactVerifier;
  history: IHistoryStore;
  taskStore?: ITaskStore;
  /** Absolute path of the bundled node.exe. */
  jsRuntimePath: string;
  /** Optional per-task expectation manifest (L2 fixture). */
  expectedManifestFor?: (record: TaskRecord) => ExpectedArtifactManifest | null;
  /**
   * Max simultaneous tasks (probe + download). Defaults to 3 (config
   * `general.concurrency`). Clamped to 1..MAX_CONCURRENCY.
   */
  concurrency?: number;
  /**
   * Throttle for mid-download snapshot persist ATTEMPTS (M4-3). Defaults to
   * 500 ms; a value <= 0 attempts on every progress event (L0 tests use 0).
   * D-163: an attempt only becomes a full-file rewrite when something
   * structural changed since the last write.
   */
  persistIntervalMs?: number;
  /**
   * D-131 (append-only): move the standalone subtitle files that were created
   * ONLY to feed `--embed-subs` into the OS recycle bin when the user chose
   * `keepSubtitleFile=false`. Receives the exact paths this task's own yt-dlp
   * process reported and MUST return the paths it actually removed; anything
   * it could not remove stays in the task's artifact list. Absent = the
   * pre-D-131 behaviour (no cleanup), which keeps core/L0 tests side-effect
   * free and lets a build without a recycle-bin adapter degrade safely.
   *
   * Never a permanent unlink: projects' §0 rule sends every deletion through
   * the recycle bin so a file that turns out to be pre-existing is recoverable.
   *
   * D-209 (append-only): `roots` are the task's own trusted output roots
   * (`trustedArtifactRoots()` of the request that drove THIS run). The
   * adapter needs them to run the SAME D-207 realpath pre-flight the
   * `withFiles` deletion branch runs — the intake gate is a STRING gate, and
   * on Windows a junction in a middle path component lets
   * `<videoDir>/link/clip.en.srt` resolve outside the output directory while
   * every name-level check passes. A recycler that ignores the argument keeps
   * the pre-D-209 behaviour (end-component lstat guard only).
   */
  recycleSubtitleFiles?: (
    paths: readonly string[],
    roots: readonly string[],
  ) => Promise<readonly string[]>;
  /**
   * D-236 (append-only): re-inject the CURRENT config network settings into a
   * request that just came back from `tasks.json`. The persisted projection
   * blanks `network.proxy` (a proxy value can carry `http://user:pass@host`,
   * and the snapshot is the file users attach to bug reports — the same
   * "never touch disk" principle as D-163's signed CDN links), so a restored
   * task would otherwise restart WITHOUT its proxy. The host supplies a hook
   * that re-reads the live config; current config wins, which also means a
   * proxy the user has since removed is not revived from the old snapshot.
   * Absent = restored requests are used verbatim (pre-D-236 behaviour, which
   * keeps core tests side-effect free and a build without config access safe).
   */
  repairRestoredRequest?: (request: DownloadRequest) => DownloadRequest;
  /**
   * A2 (D-343, append-only): the credential lease for THIS run.
   *
   * Acquired ONCE, before the probe, so the metadata probe and the transfer
   * read the SAME cookie working copy; released in `run()`'s `finally`, so
   * completion / cancel / failure / an unexpected throw all clean up. The
   * binding comes from `record.auth` (resolved at intake) — the run never
   * re-resolves which account to use, so a profile deleted in between fails
   * with `AUTH_PROFILE_MISSING` instead of quietly downloading as somebody
   * else. `cookiesFile: null` means "run without cookies" (public download).
   *
   * Absent = the pre-A2 behaviour, byte for byte: the request's own
   * `network.cookiesFile` (legacy config) reaches argv unchanged.
   */
  authLease?: {
    acquire(input: {
      readonly scopeId: string;
      readonly url: string;
      readonly profileId: string | null;
      readonly providerId: string | null;
    }): Promise<AuthLeaseAcquire>;
    release(scopeId: string): Promise<void>;
  };
  /**
   * D-381 (append-only): timer seam for Smart Automatic Retry. Absent = system
   * timers (`unref`ed so they never keep Electron alive); tests inject a manual
   * scheduler for deterministic time.
   */
  autoRetryScheduler?: AutoRetryScheduler;
}

/** D-381: one armed auto-retry plan — runtime only, never serialised. */
interface AutoRetryTimerPlan {
  readonly taskId: string;
  readonly errorCode: ErrorCode;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly delayMs: number;
  readonly scheduledAtMs: number;
  readonly dueAtMs: number;
  phase: 'waiting' | 'requeueing';
  timer: AutoRetryTimerHandle | null;
}

/** D-383: how a `pause()`-stopped run actually ended (resolved in `run().finally`). */
interface PausedRunOutcome {
  readonly state: TaskState;
  readonly persisted: boolean;
}

/** D-381: metadata of the auto-retry attempt currently executing (for logs). */
interface AutoRetryRunInfo {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly errorCode: ErrorCode;
  readonly delayMs: number;
}

/** A2: what `authLease.acquire()` answers. `ok: false` is a refusal, never a fallback. */
export type AuthLeaseAcquire =
  | { readonly ok: true; readonly cookiesFile: string | null }
  | { readonly ok: false; readonly code: ErrorCode };

const nowIso = (ports: CorePorts): string => ports.clock.nowIso();


/**
 * external online audit P2 · malformed request must not break restore/persist
 * (D-268): is a restored `request` structurally usable?
 *
 * `request === null` is the long-standing shape (a legacy request-less
 * record); what this guard adds is the DAMAGED shape — a non-null `request`
 * that is not a plain object, or whose consumed domains are missing / not
 * objects. Such a value can never drive a run (`run()` and every downstream
 * reader consume the `paths` / `format` / `subtitle` / `advanced` domains
 * directly) and used to poison `buildPersistProjection()` into throwing on
 * every snapshot write. Restore normalizes it to `null` — the D-203
 * semantics for a request-less record: the row is kept, every run / action on
 * it is refused, nothing is silently dropped. A request whose `network`
 * domain is missing stays usable ON PURPOSE: the host's
 * `repairRestoredRequest` hook rebuilds `network` from live config (spreading
 * `undefined` is safe), so both the projection's proxy strip and the run
 * itself still get a real domain to work with.
 *
 * external online audit follow-up (D-268 leftover): the guard checks ALL FOUR
 * consumed domains (`paths` + `format` + `subtitle` + `advanced`), aligned
 * with TaskStore's D-161 domain-level sanitize but WITHOUT clearing
 * `artifacts` and without touching the D-203 semantics. The original
 * paths-only check let a `{paths:{…}}` snapshot through restore and into
 * `run()`, where `detectPostprocessed()` reads the `format` / `advanced` /
 * `subtitle` domains and threw a TypeError — which landed in the same
 * stuck-card shape the `restart()` door-refusal now closes. A domain missing
 * here is normalized to `null` at the restore layer, before any reader.
 */
function restoredRequestIsUsable(
  value: DownloadRequest | null | undefined,
): value is DownloadRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const domains = value as unknown as Record<string, unknown>;
  for (const key of ['paths', 'format', 'subtitle', 'advanced'] as const) {
    const domain: unknown = domains[key];
    if (typeof domain !== 'object' || domain === null || Array.isArray(domain)) return false;
  }
  return true;
}

export class TaskQueue implements ITaskQueue {
  private readonly deps: TaskQueueDeps;
  private readonly records = new Map<string, TaskRecord>();
  private readonly handles = new Map<string, ICancelHandle>();
  private readonly listeners = new Set<(event: TaskEvent) => void>();
  /** FIFO of record ids waiting for a free slot. Never contains duplicates. */
  private readonly pending: string[] = [];
  /** Ids currently occupying a slot (probe or transfer in flight). */
  private readonly running = new Set<string>();
  /**
   * D-200: ids whose cancel arrived while NO handle existed — the window
   * between the probe's `finally` (probe handle removed) and `executeDownload`'s
   * engine handle registration. `cancel()` records the request here and
   * transitions the record to `Canceled` itself; the run consumes the id right
   * before it would start the transfer, so a download the user killed is never
   * spawned. `restart()` / `remove()` / `enqueue()` clear stale entries so a
   * recorded request can never kill a later run of the same id.
   */
  private readonly cancelRequested = new Set<string>();
  /**
   * D-383: ids whose in-flight run the user asked to PAUSE (not cancel). The
   * engine reports a killed process as `canceled` — it does not know why the
   * tree died — so the queue must remember the intent itself: `run()` turns
   * that `canceled` outcome into `Paused` only when this set holds the id, and
   * into `Canceled` otherwise (and a user cancel that wins the race clears it).
   * Cleared by `enqueue`, `remove`, `resume`, a successful pause settlement and
   * a winning cancel. Kept when the tree kill could NOT be confirmed: the
   * engine has already latched its cancel, so when that process finally dies
   * the honest end state is still `Paused` (partial data kept), never a
   * failure and never a silent cancel.
   */
  private readonly pauseRequested = new Set<string>();
  /**
   * D-383: `pause()` callers waiting for the run to reach its rest state.
   * Resolved ONCE in `run()`'s `finally`, after the snapshot write finished,
   * with the final state + whether that write succeeded — so a caller can
   * report a persistence failure instead of claiming the pause was saved.
   * Memory only; never serialised.
   */
  private readonly pauseWaiters = new Map<string, (outcome: PausedRunOutcome) => void>();
  private limit: number;
  /** M5: intake switch; only `pump()` reads it. */
  private intakePausedFlag = false;
  private readonly persistIntervalMs: number;
  private lastPersistAt = 0;
  /**
   * D-163: fingerprint of the last snapshot that actually reached disk.
   * `null` (not `''`) is the initial value on purpose: an empty queue's
   * fingerprint IS `''`, and starting from `''` made the very first
   * `restoreTasks()` write a no-op — which broke the D-159 guarantee that a
   * damaged `tasks.json` is only replaced AFTER the backup is verified.
   * Reserved BEFORE the awaited save (so identical progress bursts cannot
   * queue identical rewrites) and rolled back to `null` on failure (so the
   * next attempt retries instead of skipping a lost write).
   */
  private lastPersistedFingerprint: string | null = null;
  /**
   * T2: true while the latest persist attempt failed. Snapshot persistence
   * failures used to be swallowed silently; they are now logged — but only
   * ONCE per failure episode (reset by the next successful save), because a
   * persistently broken disk would otherwise emit one warning per progress
   * tick (persistIntervalMs can be 0).
   */
  private snapshotPersistFailed = false;
  /**
   * D-242: the reason behind the most recent failed write, cleared by the next
   * successful one. `persistSnapshot()` reports only a boolean; the mutations
   * that must surface a failure (`persistOrThrow`, `remove`) read the detail
   * from here so the message the user sees is the real error (EACCES, ENOSPC,
   * EBUSY…) instead of a generic sentence.
   */
  private lastPersistError: string | null = null;
  /**
   * Task-2 audit follow-up (checklist §14「同一序列化边界」): the snapshot
   * write itself. Every `persistSnapshot()` call snapshots the records and
   * computes its fingerprint SYNCHRONOUSLY, so each snapshot is a consistent
   * view — but two overlapping calls (a throttled `void` progress persist
   * racing another task's awaited `finally` persist) could previously complete
   * OUT OF ORDER, leaving the OLDER full snapshot as the last bytes on disk
   * until the next structural change. Writes are now chained through this
   * queue, so the NEWEST snapshot is always the last one written. The
   * fingerprint gate above is unchanged (identical content still never queues
   * a rewrite), a failed write still un-reserves the fingerprint, and a
   * rejected save must not poison later writes — the same chain shape as the
   * HistoryStore write queue (D-222).
   */
  private snapshotWriteQueue: Promise<void> = Promise.resolve();
  /**
   * D-231 (audit P2): nesting counter for `enqueueBatch()`. A batch member that
   * parks in the FIFO would otherwise trigger one full rewrite each (a 200-line
   * TXT import = 200 serialised snapshots); inside a batch the write is deferred
   * and issued ONCE at the end, while a standalone `enqueue()` still writes
   * before it returns.
   */
  private batchDepth = 0;
  /**
   * D-237 (audit P2): copy-suffix reservations for RUNNING tasks, keyed by
   * task id. `withCopySuffix` detects duplicates by scanning the OUTPUT
   * directory, but a concurrent twin's partials live in its own `tempDir`
   * (D-118) — invisible to that scan until the final move. With default
   * concurrency 3, queuing the same video twice sent two processes at the
   * SAME final file name (one file under two `Completed` cards, or a bogus
   * verification failure). A claim is registered the moment a suffix is
   * computed and released in `run()`'s `finally` — by then the artifact
   * either sits in the output directory (readdir takes over) or the attempt
   * produced nothing for a name to collide with. In-memory only: single-
   * instance (D-60) rules out cross-process twins, and a restored record
   * re-claims when the user restarts it.
   */
  private readonly copySuffixClaims = new Map<string, CopySuffixClaim>();

  /**
   * D-345: one stream tracker per RUNNING task. Lives only in memory — the
   * serializable result is written onto the record (`streams` / `overall*`),
   * so a restored snapshot needs no tracker and a retry starts a fresh one.
   */
  private readonly streamTrackers = new Map<string, StreamTracker>();
  /**
   * D-381: Smart Automatic Retry runtime state. All three maps are MEMORY
   * ONLY — no TaskRecord field exists, so `tasks.json` and the snapshot
   * fingerprint can never carry a timer or a pending plan (D-209: a restart
   * must not resume an automatic retry by itself).
   */
  private readonly autoRetryPlans = new Map<string, AutoRetryTimerPlan>();
  /** Auto retries already consumed for a task id (reset on manual retry / success / enqueue / remove). */
  private readonly autoRetryUsed = new Map<string, number>();
  /** The auto-retry attempt currently executing (used for success / final-failure logs). */
  private readonly autoRetryRuns = new Map<string, AutoRetryRunInfo>();
  /**
   * D-382: ids whose cycle ended because the retry budget was exhausted (not
   * because the final error was non-retryable). Drives the UI's
   * "auto retries exhausted" status without mislabelling a plain stop.
   */
  private readonly autoRetryExhausted = new Set<string>();
  private readonly autoRetryScheduler: AutoRetryScheduler;

  constructor(deps: TaskQueueDeps) {
    this.deps = deps;
    this.limit = normalizeConcurrency(deps.concurrency ?? DEFAULT_CONCURRENCY);
    this.persistIntervalMs = deps.persistIntervalMs ?? 500;
    this.autoRetryScheduler = deps.autoRetryScheduler ?? createDefaultAutoRetryScheduler();
  }

  /** Current slot limit (1..8). */
  get concurrency(): number {
    return this.limit;
  }

  /** Ids occupying a slot right now. */
  get activeTaskIds(): readonly string[] {
    return [...this.running];
  }

  /** How many tasks are waiting for a slot. */
  get pendingCount(): number {
    return this.pending.length;
  }

  /**
   * D-164: true while the record is parked in the FIFO and has not started.
   *
   * The UI needs this to know that the card can be cancelled *before* a slot
   * frees up. It cannot be derived from `state`: a parked record is `Idle`,
   * which is also what a restored-but-never-run task looks like.
   */
  isPending(taskId: string): boolean {
    return this.pending.includes(taskId);
  }

  /**
   * D-381: runtime auto-retry view for DTO projection. Memory only — never
   * written to a snapshot, so a restart cannot show a countdown for a timer
   * that no longer exists.
   */
  autoRetryOf(taskId: string): TaskAutoRetryState | undefined {
    const plan = this.autoRetryPlans.get(taskId);
    const record = this.records.get(taskId);
    if (plan !== undefined && record !== undefined) {
      if (plan.phase === 'waiting') {
        return {
          phase: 'waiting',
          attempt: plan.attempt,
          maxAttempts: plan.maxAttempts,
          remainingMs: Math.max(0, plan.dueAtMs - this.deps.ports.clock.nowEpochMs()),
        };
      }
      if (record.state === 'Error' || record.state === 'Idle' || record.state === 'ReadyWithInfo') {
        return { phase: 'requeueing', attempt: plan.attempt, maxAttempts: plan.maxAttempts };
      }
    }
    if (record !== undefined && record.state === 'Error' && this.autoRetryExhausted.has(taskId)) {
      return {
        phase: 'exhausted',
        attempt: AUTO_RETRY_MAX_ATTEMPTS,
        maxAttempts: AUTO_RETRY_MAX_ATTEMPTS,
      };
    }
    return undefined;
  }

  /**
   * D-382 (audit P1-1): drop every pending automatic retry without starting
   * anything — called by the quit pipeline BEFORE cancelling active downloads.
   * Without this a plan expiring inside the (up to 8 s) shutdown window would
   * re-queue its task and spawn a fresh yt-dlp child after the quit already
   * stopped waiting for children. Never throws; idempotent.
   */
  disposeAutoRetry(): void {
    for (const plan of [...this.autoRetryPlans.values()]) {
      this.cancelAutoRetryPlan(plan.taskId);
    }
    this.autoRetryUsed.clear();
    this.autoRetryRuns.clear();
    this.autoRetryExhausted.clear();
  }

  /**
   * Change the slot limit at runtime. Raising it starts parked tasks
   * immediately; lowering it never kills a running task — it just stops
   * starting new ones until the active count drops below the new limit.
   */
  setConcurrency(value: number): number {
    this.limit = normalizeConcurrency(value);
    this.pump();
    return this.limit;
  }

  /**
   * M5 append-only (D-62): intake switch for the engine self-updater.
   *
   * Pausing only stops `pump()` from pulling NEW work out of the FIFO. Running
   * tasks keep their slots and finish normally; nothing is canceled, no record
   * is removed, no state is written. That is the whole point — an update must
   * never look like a user-initiated cancellation.
   */
  get intakePaused(): boolean {
    return this.intakePausedFlag;
  }

  pauseIntake(): void {
    this.intakePausedFlag = true;
  }

  resumeIntake(): void {
    if (!this.intakePausedFlag) return;
    this.intakePausedFlag = false;
    this.pump();
  }

  onEvent(listener: (event: TaskEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(event: TaskEvent): void {
    for (const listener of [...this.listeners]) {
      try { listener(event); } catch { /* a bad listener must not break the queue */ }
    }
  }

  /** Apply a validated transition and emit `state-changed`. */
  private transition(record: TaskRecord, to: TaskState): void {
    const from = record.state;
    assertTransition(from, to);
    record.state = to;
    record.updatedAt = nowIso(this.deps.ports);
    this.emit({ type: 'state-changed', taskId: record.id, from, to });
  }

  get(taskId: string): TaskRecord | undefined {
    const record = this.records.get(taskId);
    return record === undefined ? undefined : { ...record };
  }

  list(): readonly TaskRecord[] {
    return [...this.records.values()].map((record) => ({ ...record }));
  }

  async enqueue(record: TaskRecord): Promise<void> {
    const stored: TaskRecord = {
      ...record,
      state: 'Idle',
      createdAt: record.createdAt || nowIso(this.deps.ports),
      updatedAt: nowIso(this.deps.ports),
      artifacts: [...record.artifacts],
      lastPercent: record.lastPercent ?? null,
      error: null,
    };
    // Re-enqueueing an id must not leave a stale FIFO entry behind — nor a
    // stale cancel request that would abort the fresh run (D-200). Both old
    // values are captured first so a failed write below can restore the EXACT
    // pre-enqueue state (D-259).
    const pendingIndex = this.pending.indexOf(stored.id);
    this.dropFromPending(stored.id);
    this.cancelRequested.delete(stored.id);
    // D-381: a re-enqueued id starts clean — no leftover timer/counter.
    this.clearAutoRetryState(stored.id);
    // D-383: a paused run's markers belong to the OLD record shape; the fresh
    // enqueue replaces it, so a stale pause intent must not colour the new run.
    this.pauseRequested.delete(stored.id);
    this.pauseWaiters.delete(stored.id);
    const previous = this.records.get(stored.id);
    this.records.set(stored.id, stored);
    // D-231 (audit P2) + D-242 (audit P2) + D-259 (audit P3): EVERY standalone
    // enqueue is written before it returns — and, since D-259, BEFORE the task
    // can start. The previous order (pending → pump() → persist) let a free
    // slot spawn the download first, so a failed write threw "未能加入队列"
    // about a download that was already running: the caller could trust
    // neither the error nor the queue. Now the write GATES the start — failure
    // rolls the intake back (memory matches the unchanged disk again) and the
    // error is thrown before pump(); success lets pump() fill the slots as
    // before. The D-163 write-count contract is untouched: still exactly one
    // structural write per standalone enqueue, only taken while the record is
    // `Idle` instead of just-after-pump.
    //
    // Two deliberate exemptions keep audited contracts intact:
    //   * D-231 batch members (`batchDepth > 0`): park + pump per member, ONE
    //     write at batch end whose failure is reported for members that
    //     legitimately already started. That ordering IS the audited D-231
    //     contract, not this defect.
    //   * no `taskStore` (core/L0 degradation, side-effect free): nothing to
    //     await, so the fully synchronous pump the M4-2 pins describe is kept.
    if (this.batchDepth === 0 && this.deps.taskStore !== undefined) {
      try {
        await this.persistOrThrow('任务未能加入队列：队列快照未能写入磁盘');
      } catch (error) {
        // Roll the intake back to the exact pre-enqueue state: the record the
        // disk still holds (or none), and — for a re-enqueue — the old FIFO
        // slot. The task never entered the FIFO while the write was in flight,
        // so nothing could have started it.
        if (previous === undefined) this.records.delete(stored.id);
        else this.records.set(stored.id, previous);
        if (previous !== undefined && pendingIndex !== -1) {
          this.pending.splice(pendingIndex, 0, stored.id);
        }
        this.cancelRequested.delete(stored.id);
        // D-380: a concurrent write already in the queue may have executed
        // before this rollback; re-persist the restored state so tasks.json
        // cannot keep a ghost row that no longer exists in memory.
        await this.persistSnapshot().catch(() => undefined);
        throw error;
      }
    }
    // Durable (or inside a D-231 batch / no store): now it may compete for a
    // slot. `pump()` stays synchronous; the bounded-starts invariant lives in
    // pump()/run() and is unchanged.
    this.pending.push(stored.id);
    this.pump();
  }

  /**
   * Enqueue N independent tasks (M4-4 batch). Each `enqueue` only parks the
   * task and lets `pump()` fill the available slots, so a 50-item batch never
   * starts 50 downloads.
   *
   * D-231: the parked members were previously invisible on disk until some
   * OTHER task emitted a progress tick — the exact window the audit hit
   * ("already enqueued, killed before the next snapshot"). One write covers
   * the whole batch; the D-163 fingerprint gate makes it a no-op when every
   * member started and already persisted itself.
   */
  async enqueueBatch(records: readonly TaskRecord[]): Promise<readonly string[]> {
    const ids: string[] = [];
    this.batchDepth += 1;
    // D-242: a failed final write must reach the caller, but it must never
    // MASK an earlier per-record failure — a `throw` inside `finally` would
    // replace the original reason. The first error wins and is re-thrown after
    // the batch write has been attempted (so the already-parked members still
    // land on disk, which is why the write lives in `finally`).
    let failure: unknown = null;
    try {
      for (const record of records) {
        await this.enqueue(record);
        ids.push(record.id);
      }
    } catch (error) {
      failure = error;
    } finally {
      this.batchDepth -= 1;
      if (this.batchDepth === 0) {
        const persisted = await this.persistSnapshot();
        if (failure === null && !persisted) {
          failure = new Error(`批量任务已入队，但队列快照未能写入磁盘（${this.lastPersistError ?? '写入失败'}），重启后可能丢失`);
        }
      }
    }
    if (failure !== null) throw failure;
    return ids;
  }

  /**
   * Kick tasks from the FIFO into free slots. Synchronous on purpose: `run()`
   * registers the slot before its first `await`, so the loop can never start
   * more than `limit` tasks.
   */
  private pump(): void {
    if (this.intakePausedFlag) return;
    while (this.running.size < this.limit) {
      const nextId = this.pending.shift();
      if (nextId === undefined) return;
      const next = this.records.get(nextId);
      if (next === undefined) continue;
      if (next.state !== 'Idle' && next.state !== 'ReadyWithInfo') continue;
      // D-142 invariant: a task that already occupies a slot must never be
      // started a second time. A FIFO entry for a running id can only be
      // stale; drop it — the task is executing and needs no slot.
      if (this.running.has(nextId)) continue;
      void this.runSafely(next);
    }
  }

  private dropFromPending(taskId: string): void {
    const index = this.pending.indexOf(taskId);
    if (index !== -1) this.pending.splice(index, 1);
  }

  /** Start a run without letting an unexpected throw become an unhandled rejection. */
  private async runSafely(record: TaskRecord): Promise<void> {
    try {
      await this.run(record);
    } catch (error) {
      record.error = toAppError(error);
      if (record.state !== 'Error' && record.state !== 'Completed') {
        try { this.transition(record, 'Error'); } catch { /* already terminal */ }
      }
      // Audit fix ("错误设置发生在快照之后"): `run()`'s `finally` persists the
      // snapshot BEFORE the exception reaches this catch, so the persisted
      // tasks.json still showed the pre-error record (state Running, no error)
      // and the pinned error detail was lost on restart. `transition()` only
      // mutates + emits — it never persists — so re-persist here, AFTER the
      // error and terminal state are final, to get them into tasks.json. The
      // D-163 fingerprint covers `error.code` and `updatedAt`, so this second
      // attempt really writes instead of being skipped as a no-op. Best
      // effort: a failing snapshot write must not mask the original error.
      try { await this.persistSnapshot(); } catch { /* best effort */ }
      // D-381: an unexpected throw may surface only here (run()'s finally saw
      // a non-Error state); arm the auto-retry plan once the error is final.
      try { this.settleAutoRetryAfterRun(record); } catch { /* best effort */ }
    }
  }

  /** Execute one task to a terminal state. */
  private async run(record: TaskRecord): Promise<void> {
    this.running.add(record.id);
    // D-345: every run starts with an empty stream history — a retry must never
    // inherit the previous attempt's streams (mirrors the D-107 percent reset).
    this.resetStreamProgress(record);
    try {
      // --- 0) A2 (D-343): credentials for THIS run -------------------------
      // Acquired BEFORE the probe so the metadata probe and the transfer read
      // the SAME cookie working copy, and released in the `finally` below so
      // every terminal path cleans up. The binding is whatever intake wrote
      // into `record.auth` — this method never re-resolves which account a URL
      // belongs to.
      let leaseCookiesFile: string | null = null;
      const authLease = this.deps.authLease;
      if (authLease !== undefined) {
        const binding = record.auth;
        const acquired = await authLease.acquire({
          scopeId: record.id,
          url: record.url,
          profileId: binding === undefined ? null : binding.profileId,
          providerId: binding === undefined ? null : binding.providerId,
        });
        if (!acquired.ok) {
          this.failAuthRun(record, acquired.code);
          return;
        }
        leaseCookiesFile = acquired.cookiesFile;
      }

      // --- 1) probe (unless mediaInfo was already cached by restart) ---
      if (record.mediaInfo === null) {
        this.transition(record, 'FetchingInfo');
        // D-162: a probe used to be the one phase the user could not cancel —
        // `cancel()` returned `false` because no handle existed yet. Register a
        // cooperative handle BEFORE awaiting: the signal kills the child (same
        // adapter path as the 30 s timeout), and the catch below treats an
        // aborted probe as "already cancelled" instead of inventing an error.
        const probeControl = createProbeAbort();
        this.handles.set(record.id, {
          pid: null,
          cancel: async (): Promise<boolean> => {
            probeControl.abort();
            return true;
          },
        });
        try {
          record.mediaInfo = await this.deps.engine.probe(record.url, {
            jsRuntimePath: this.deps.jsRuntimePath,
            // A2: the probe runs under the SAME lease the transfer will use.
            ...(leaseCookiesFile === null ? {} : { cookiesFile: leaseCookiesFile }),
          }, { signal: probeControl.signal });
        } catch (error) {
          if (probeControl.signal.aborted) return;
          record.error = toAppError(error);
          this.transition(record, 'Error');
          return;
        } finally {
          this.handles.delete(record.id);
        }
        // The kill is only observable asynchronously: a cancel that landed
        // while the last stdout chunk was in flight leaves the record in
        // `Canceled`, and `Canceled -> ReadyWithInfo` is a legal but WRONG edge
        // here (it would resurrect a cancelled task).
        if (probeControl.signal.aborted || record.state !== 'FetchingInfo') return;
        this.transition(record, 'ReadyWithInfo');
      } else if (record.state === 'Idle') {
        // Stage 3: a per-task `MediaInfo` can now arrive already probed (a spent
        // subtitle-preview ticket). `enqueue()` always stores `Idle`, and the
        // machine has no `Idle -> Running` (nor `Idle -> ReadyWithInfo`) edge, so
        // walk the two legal edges the probe path would have walked — without the
        // probe. Without this the first transition threw and the task sat in
        // `Idle` forever.
        this.transition(record, 'FetchingInfo');
        this.transition(record, 'ReadyWithInfo');
      }

      // --- 2) download ---
      const request = record.request;
      if (request === null) {
        record.error = {
          code: 'UNKNOWN', message: '任务缺少 DownloadRequest', detail: 'request is null',
          retryable: false, report: 'UNKNOWN: missing DownloadRequest',
        };
        this.transition(record, 'Error');
        return;
      }
      record.postprocessed = detectPostprocessed(request);
      // D-101: yt-dlp refuses to overwrite an existing file and exits 0, so a
      // second download of the same video used to end as ALREADY_DOWNLOADED.
      // Give this attempt its own ` (n)` name first — the user asked for another
      // copy, not for an error.
      const effectiveRequest = await withCopySuffix(record, request, {
        readdir: this.deps.ports.fs.readdir,
        appendJsonl: (line) => this.deps.ports.logSink.appendJsonl(line),
        nowIso: () => nowIso(this.deps.ports),
      }, this.copySuffixClaims);
      // D-200: consume a cancel that landed while no handle existed (the probe
      // → engine-handle window). The record is already `Canceled`; spawning the
      // download now would run what the user killed. Do NOT re-transition to
      // `Running` and do not pin an error — the same clean-cancel contract as
      // the D-142 / D-162 windows.
      if (this.cancelRequested.delete(record.id)) return;
      this.transition(record, 'Running');
      // D-115: every run starts by moving bytes. `merging` / `postprocess` can
      // only arrive later, from a marker the engine actually printed.
      record.lastStage = 'downloading';

      // A2 (D-343): the lease path goes into a RUNTIME COPY only. `record.request`
      // is never mutated — it is what the snapshot projection serialises, and a
      // temporary credential location must never reach `tasks.json`. Everything
      // downstream that reads paths / plans (`acceptContainedArtifacts`,
      // `resolveDownloadPlan`) keeps using `effectiveRequest`; only the engine
      // sees the copy.
      const runtimeRequest = leaseCookiesFile === null
        ? effectiveRequest
        : {
          ...effectiveRequest,
          network: { ...effectiveRequest.network, cookiesFile: leaseCookiesFile },
        };

      const outcome = await this.executeDownload(record, runtimeRequest);
      // D-383 audit fix: a pause intent that was overtaken by a normal end
      // (completed / failed) must not survive into a LATER run of the same id —
      // otherwise a future `cancel()` outcome would be misread as Paused.
      if (outcome.kind !== 'canceled') this.pauseRequested.delete(record.id);
      if (outcome.kind === 'canceled') {
        // D-383: the engine reports a KILLED tree as `canceled`; the intent
        // lives in `pauseRequested`. A pause and a cancel are mutually
        // exclusive: whichever marker survived wins. `pause()` clears nothing
        // here — the run consumes the marker exactly once.
        const pauseWon = this.pauseRequested.delete(record.id);
        if (pauseWon) {
          // An explicit cancel that raced past the kill has already moved the
          // record to `Canceled` (cancel() wins); never force Paused over it.
          if (record.state === 'Running') this.transition(record, 'Paused');
          return;
        }
        // D-142: `cancel()` may already have transitioned the record while the
        // engine's close event was still pending (the kill is confirmed before
        // `executeDownload` settles). `Canceled -> Canceled` has no self-loop
        // edge, so re-transitioning here would throw and let `runSafely` pin a
        // junk UNKNOWN error on a cleanly canceled task.
        if (record.state === 'Running') this.transition(record, 'Canceled');
        return;
      }
      if (outcome.kind === 'failed') {
        record.error = outcome.error;
        this.transition(record, 'Error');
        return;
      }

      // --- 2b) D-182: containment — the manifest must not aim outside the
      // task's own output roots. Only accepted paths enter the record, so
      // every downstream consumer (subtitle links, verifier, history, D-131
      // cleanup, recycle bin, open, file status) sees the filtered list.
      const accepted = await this.acceptContainedArtifacts(record, effectiveRequest, outcome.artifacts);
      if (accepted === null) return;
      // --- 3) verify BEFORE completion (C12) ---
      record.artifacts = [...accepted];
      // Stage 4: link every subtitle file to its media and reconcile the list
      // against what the request asked for. Both are pure and evidence-based:
      // ownership comes from this run's own manifest, never from a folder scan.
      const subtitlePlan = resolveDownloadPlan(effectiveRequest);
      const subtitleRequest = {
        ...effectiveRequest.subtitle,
        enabled: subtitlePlan.writeSubs,
        embed: subtitlePlan.embedSubs,
      };
      const subtitleFiles = buildSubtitleLinks({
        artifacts: accepted,
        mediaInfo: record.mediaInfo,
        subtitle: subtitleRequest,
      });
      record.subtitleFiles = subtitleFiles;
      record.subtitleOutcome = evaluateSubtitleOutcome({
        subtitle: subtitleRequest,
        mediaInfo: record.mediaInfo,
        links: subtitleFiles,
      });
      // D-115: the engine exited 0 and every stream is on disk, but the record
      // is NOT `Completed` yet — verification still runs. Without this the card
      // sat at "100.0% · 下载中" for the whole verification, which is the exact
      // "looks stuck" complaint. The stage is set before the await so the very
      // next poll already reports it; a failed verification turns the task into
      // `Error` and the stage stops mattering.
      record.lastStage = 'verifying';
      this.emit({ type: 'stage', taskId: record.id, stage: 'verifying' });
      const report = await this.deps.verifier.verify({
        taskId: record.id,
        artifacts: accepted,
        expected: record.mediaInfo,
        postprocessed: record.postprocessed,
        expectedManifest: this.deps.expectedManifestFor?.(record) ?? null,
        // M3 C11 (D-28 / D-42): backfill the real history entry so C11 no
        // longer SKIPs in the production chain. C12 ordering is preserved:
        // history.add() still happens ONLY after verify().ok === true.
        historyEntry: buildHistoryEntry(record, accepted, outcome.sizes, this.deps.ports),
        kind: record.kind,
        // Stage 4 / D-127: advisory only — drives the embedded-subtitle probe,
        // never a verdict.
        subtitleRequest,
        // external online audit P3: the three segmentation keys all make the
        // on-disk artifacts' durations differ from the probed full video
        // (per-chapter files / cut sections), so C5 SKIPs instead of failing a
        // good download. `request` is non-null here (guarded above); the keys
        // are the frozen shared Request `advanced` domain — never rewritten by
        // withCopySuffix, so the original and effective request agree.
        segmented: request.advanced.splitChapters === true
          || (typeof request.advanced.downloadSections === 'string' && request.advanced.downloadSections.trim() !== '')
          || (typeof request.advanced.sponsorblockRemove === 'string' && request.advanced.sponsorblockRemove.trim() !== ''),
      });
      record.subtitleOutcome = evaluateSubtitleOutcome({
        subtitle: subtitleRequest,
        mediaInfo: record.mediaInfo,
        links: subtitleFiles,
        ...(report.attachments === undefined ? {} : { attachments: report.attachments }),
      });
      // D-209: a cancel that landed DURING verification WINS. The transfer is
      // over but the engine handle is still registered, so `cancel()` finds a
      // live handle, answers `true` (nothing is alive to kill) and moves the
      // record to `Canceled`. Everything below used to run anyway: history was
      // written for a canceled task, the failed-verification branch then tried
      // `Canceled -> Error` and the success branch `Canceled -> Completed` —
      // neither edge exists, so `runSafely` caught the throw and pinned a bogus
      // UNKNOWN error on a task whose cancel had succeeded ("file is on disk
      // but the card says canceled/failed"). Returning here is the same
      // "cancel is final" contract D-162 / D-200 already implement for the
      // probe and pre-spawn windows: no history row, no Completed, no error.
      if (this.canceledMeanwhile(record)) return;
      if (!report.ok) {
        record.error = {
          code: report.failureCode ?? 'ARTIFACT_INCOMPLETE',
          message: '产物校验未通过',
          detail: report.criteria.filter((c) => c.status === 'FAIL').map((c) => `${c.id}: ${c.detail}`).join('\n'),
          retryable: true,
          report: `ARTIFACT_INCOMPLETE: ${report.criteria.filter((c) => c.status === 'FAIL').map((c) => c.id).join(',')}`,
        };
        this.transition(record, 'Error');
        return;
      }

      // --- 3b) D-131: honour keepSubtitleFile=false AFTER verification -------
      // `--embed-subs` needs the standalone subtitle file while ffmpeg runs and
      // the bundled yt-dlp (2026.10.26 --help) has no "delete after embedding"
      // switch. Before D-131 the flag only decided whether to ADD `--write-subs`,
      // so the checkbox never affected the files left on disk. The attachment
      // probes above need the real bytes, hence cleanup runs only now.
      // `subtitleOutcome` is deliberately NOT recomputed: it answers "did this
      // run deliver what was requested", not "which files survive the user's
      // cleanup preference".
      const kept = await discardEmbeddedSubtitleArtifacts(
        record, accepted, subtitleFiles, subtitlePlan, {
          recycle: this.deps.recycleSubtitleFiles,
          isShared: (path, ownId) => isArtifactSharedWithOtherTasks(this.records, path, ownId),
        },
      );
      record.artifacts = [...kept.artifacts];
      record.subtitleFiles = kept.links;
      // D-209 (取消即终态、不写历史): a cancel that landed during the subtitle
      // cleanup await must win too. Cleanup is the last await before the
      // history write; without this guard the run went on to buildHistoryEntry
      // + history.add() and left a successful history row behind a Canceled
      // record. Same clean-cancel contract as the verification window above:
      // no history row, no Completed, no error.
      if (this.canceledMeanwhile(record)) return;

      // --- 4) history then Completed ---
      const entry = buildHistoryEntry(record, kept.artifacts, outcome.sizes, this.deps.ports);
      // D-353: the size the user sees at completion is the size of what is on
      // disk, not of the last transfer. Streams run separately and are merged,
      // so `lastTotalBytes` / `overallTotalBytes` describe transfers; this sums
      // the verified artifacts (media + surviving subtitles) as measured by the
      // engine. A file the engine could not stat contributes nothing — an
      // unknown size is never invented (same rule as `buildHistoryEntry`).
      record.artifactBytes = sumArtifactBytes(kept.artifacts, outcome.sizes);
      const addResult = await this.deps.history.add(entry, { privateMode: record.privateMode });
      // D-209: the same "cancel wins" rule for the two writes above (subtitle
      // cleanup + history). A cancel that lands while either awaits must not
      // be flushed by a terminal transition the machine does not even allow
      // (`Canceled -> Completed`), which is what produced the UNKNOWN error.
      if (this.canceledMeanwhile(record)) {
        // D-209 (取消即终态、不写历史): a cancel that landed while history.add()
        // was awaiting may already have PERSISTED the row — add() persists the
        // would-be state first and commits memory only after the write
        // succeeds, so by the time `added === true` the row is on disk AND in
        // memory. Leaving it behind turns the canceled task into a successful
        // history entry, so compensate by removing exactly this row WITHOUT
        // `deleteFile` (the media files belong to the user; a cancel never
        // deletes them). A duplicate (added === false) wrote nothing and needs
        // no compensation.
        // The removal failure is deliberately NOT swallowed: a leftover row is
        // the real state, so the error must surface via runSafely (which pins
        // the reason on the record; the state stays Canceled because the
        // machine has no Canceled -> Error edge) instead of lying by silence.
        if (addResult.added === true) {
          try {
            await this.deps.history.remove(entry.id);
          } catch (cause) {
            throw new Error(
              `D-209 cancel compensation failed: the history row of canceled task ${entry.id} is still in the history store: ${
                cause instanceof Error ? cause.message : String(cause)
              }`,
              { cause },
            );
          }
        }
        return;
      }
      if (addResult.added === false && addResult.reason === 'duplicate') {
        // D-101: the artifact passed every verification criterion and exists on
        // disk — failing the task here told the user "download failed" when the
        // file was right in front of them. Completing without a new history row
        // is the honest outcome; `avoidOverwritingExisting()` prevents this path
        // in the normal case by giving the copy its own name.
        this.transition(record, 'Completed');
        return;
      }
      this.transition(record, 'Completed');
    } finally {
      this.handles.delete(record.id);
      this.running.delete(record.id);
      // A2 (D-343): the lease dies with the run — completion, cancel, failure
      // and an unexpected throw all land here. A failing release must never
      // skip the refill below (that would park every queued task), so it is
      // swallowed HERE; the lease service records the stable code itself and
      // retries the leftover on the next start.
      await this.releaseAuthLease(record.id);
      // D-237: the copy-suffix reservation dies with the run — by now the
      // artifact either sits in the output directory (readdir sees it) or
      // this attempt produced nothing for a name to collide with.
      this.copySuffixClaims.delete(record.id);
      // D-279: persist first (D-163/D-242), but NEVER let a throw from the
      // projection skip the refill below. `pump()` is the only place a freed
      // slot is handed to the FIFO outside enqueue/restart, so a throwing
      // persist left every parked task stuck at "排队中" until the user
      // touched the queue again. The snapshot module now guarantees
      // zero-throw; this guard keeps that promise from being load-bearing.
      let persisted = true;
      try {
        persisted = await this.persistSnapshot();
      } catch (error) {
        persisted = false;
        await this.reportProjectionFailure(error);
      }
      // D-383: a satisfied `pause()` waiter hears the truth about the write —
      // a failed snapshot makes pause() report a persistence failure instead
      // of claiming the paused state is safely on disk.
      const pauseWaiter = this.pauseWaiters.get(record.id);
      if (pauseWaiter !== undefined) {
        this.pauseWaiters.delete(record.id);
        try { pauseWaiter({ state: record.state, persisted }); } catch { /* listener */ }
      }
      // D-381: arm a possible auto-retry only AFTER the slot is released, so
      // the wait never occupies a concurrency slot and the FIFO refill below
      // still serves every other task immediately. (D-383: a `Paused` run is
      // not a failure — `settleAutoRetryAfterRun` drops every auto-retry
      // artefact for it and arms nothing.)
      try { this.settleAutoRetryAfterRun(record); } catch { /* never block refill */ }
      // A freed slot is immediately offered to the FIFO (auto-fill, ①).
      this.pump();
    }
  }

  /**
   * A2 (D-343): release this run's credential lease.
   *
   * Never rethrows: the caller is `run()`'s `finally`, whose contract is that
   * the slot is released and the FIFO is refilled. A leftover working copy is
   * the lease service's own problem — it records a stable code (no path, no
   * cookie) and sweeps again on the next start.
   */
  private async releaseAuthLease(taskId: string): Promise<void> {
    const port = this.deps.authLease;
    if (port === undefined) return;
    try {
      await port.release(taskId);
    } catch { /* see above */ }
  }

  /**
   * A2 (D-343): this run cannot proceed because the credentials it was bound
   * to are gone or unusable. Explicit, never a fallback to another account.
   *
   * The state walk is forced by the machine: `pump()` only starts `Idle` and
   * `ReadyWithInfo` records, and NEITHER has a direct `-> Error` edge
   * (`state-machine.ts`). `Idle` walks the same two legal edges the probe path
   * would; `ReadyWithInfo` (a cached probe / a restart) has to go through
   * `Running` because that is the only legal route to a failure. The end state
   * is the honest one — the task failed and nothing was downloaded.
   */
  private failAuthRun(record: TaskRecord, code: ErrorCode): void {
    const meta = CODE_META[code];
    record.error = {
      code,
      message: meta.message,
      // No path, no cookie value, no errno text: this error is shown on the
      // card, copied into the error report and attached to bug reports.
      detail: '',
      retryable: meta.retryable,
      report: `${code}: the credentials bound to this task could not be issued`,
    };
    if (record.state === 'Idle') {
      this.transition(record, 'FetchingInfo');
      this.transition(record, 'Error');
      return;
    }
    if (record.state === 'ReadyWithInfo') {
      this.transition(record, 'Running');
      this.transition(record, 'Error');
      return;
    }
    try { this.transition(record, 'Error'); } catch { /* already terminal */ }
  }

  /**
   * D-279: a projection that throws is a bug, not a disk state — log it once
   * and keep the queue moving. Never rethrows: the caller is `run().finally`,
   * whose contract is that the slot is released and the FIFO is refilled.
   */
  private async reportProjectionFailure(error: unknown): Promise<void> {
    const detail = error instanceof Error ? error.message : String(error);
    this.lastPersistError = detail;
    try {
      await this.deps.ports.logSink.appendJsonl(JSON.stringify({
        ts: nowIso(this.deps.ports),
        level: 'WARNING',
        scope: 'task-queue',
        event: 'snapshot.projection.failed',
        payload: { error: detail },
      }));
    } catch { /* a dead log sink must not break the run either */ }
  }

  /**
   * D-209 · "Did a cancel land while the awaited step was still running?"
   *
   * A method, not an inline comparison, on purpose: `TaskQueue.cancel()` can
   * mutate `record.state` at any await boundary, but TypeScript's control-flow
   * narrowing keeps treating the record as non-`Canceled` for the rest of the
   * block after the first guard — an inline second comparison is reported as
   * "no overlap" even though it is exactly what has to be checked. Keeping the
   * read inside a call also documents that the state may have moved.
   */
  private canceledMeanwhile(record: TaskRecord): boolean {
    return record.state === 'Canceled';
  }

  /**
   * D-345: fold one progress event into this task's stream state.
   *
   * The tracker keeps one state per stream and derives the byte-weighted task
   * percent from yt-dlp's own expected-stream list; it never averages percents
   * and never lets a later stream overwrite a finished one. The result is
   * copied onto the record so the DTO / UI / snapshot all read the same values.
   */
  private applyStreamProgress(
    record: TaskRecord,
    event: Extract<EngineEvent, { type: 'progress' }>,
  ): void {
    let tracker = this.streamTrackers.get(record.id);
    if (tracker === undefined) {
      tracker = createStreamTracker();
      this.streamTrackers.set(record.id, tracker);
    }
    const aggregate = tracker.update(event);
    record.streams = aggregate.streams;
    record.streamMode = aggregate.mode;
    record.overallPercent = aggregate.overallPercent;
    record.overallDownloadedBytes = aggregate.overallDownloadedBytes;
    record.overallTotalBytes = aggregate.overallTotalBytes;
  }

  /** D-345: a NEW run carries no stream history from the previous attempt. */
  private resetStreamProgress(record: TaskRecord): void {
    this.streamTrackers.delete(record.id);
    record.streams = [];
    delete record.streamMode;
    delete record.overallPercent;
    delete record.overallDownloadedBytes;
    delete record.overallTotalBytes;
  }

  /** Wrap the engine's callback API into a single awaited outcome. */
  private executeDownload(
    record: TaskRecord,
    request: NonNullable<TaskRecord['request']>,
  ): Promise<
    | {
      kind: 'completed';
      artifacts: string[];
      /** Per-artifact on-disk size the engine measured when handing over. */
      sizes: ReadonlyMap<string, number | null>;
    }
    | { kind: 'failed'; error: AppError }
    | { kind: 'canceled' }
  > {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (value: Parameters<typeof resolve>[0]): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      const handle = this.deps.engine.download(request, (event: EngineEvent) => {
        this.emit(event);
        if (event.type === 'progress') {
          // D-345: per-stream state + byte-weighted task percent. `lastPercent`
          // below stays the CURRENT STREAM's number (pre-D-345 meaning), so an
          // old consumer and the new UI can both read an honest value.
          this.applyStreamProgress(record, event);
          record.lastPercent = event.percent ?? record.lastPercent;
          // 0.2.1 (D-95): keep the raw transfer numbers too — the queue card
          // needs size/speed/ETA, and recomputing them from percent is guessing.
          if (event.downloadedBytes !== null && event.downloadedBytes !== undefined) {
            record.lastDownloadedBytes = event.downloadedBytes;
          }
          if (event.totalBytes !== null && event.totalBytes !== undefined) {
            record.lastTotalBytes = event.totalBytes;
          }
          if (event.speedBps !== null && event.speedBps !== undefined) {
            record.lastSpeedBps = event.speedBps;
          }
          if (event.etaSec !== null && event.etaSec !== undefined) {
            record.lastEtaSec = event.etaSec;
          }
          // M4-3: a hard kill mid-download must leave a usable snapshot, so a
          // persist is ATTEMPTED here (throttled by time, not by percentage).
          // D-163: the fingerprint decides whether bytes are actually written —
          // a structural change (state / stage / artifacts / error) lands with
          // the next tick; pure progress jitter never rewrites the file.
          const now = this.deps.ports.clock.nowEpochMs();
          if (now - this.lastPersistAt >= this.persistIntervalMs) {
            this.lastPersistAt = now;
            void this.persistSnapshot();
          }
          return;
        }
        if (event.type === 'stage') {
          // D-115: monotonic. A second stream restarting at 0% is still
          // `downloading`; a marker that arrives late must not un-set `merging`
          // (never mind `verifying`, which is set below by the queue itself).
          if (event.stage !== record.lastStage && isForwardStage(record.lastStage ?? null, event.stage)) {
            record.lastStage = event.stage as EngineStage;
          }
          return;
        }
        if (event.type === 'completed') {
          settle({
            kind: 'completed',
            artifacts: event.artifacts.map((a) => a.path),
            sizes: new Map(event.artifacts.map((a) => [a.path, a.sizeBytes])),
          });
          return;
        }
        if (event.type === 'failed') {
          settle({ kind: 'failed', error: event.error });
          return;
        }
        if (event.type === 'canceled') settle({ kind: 'canceled' });
      });
      this.handles.set(record.id, handle);
    });
  }

  /**
   * D-182: keep only artifact paths INSIDE the task's own output roots.
   *
   * The manifest is written by the engine's own `--print-to-file` call, but its
   * LINES come from remote site content (`%(filepath)` of a manipulated title /
   * extractor quirk can make yt-dlp report a path anywhere). `isAbsoluteArtifactPath()`
   * guarantees "absolute", nothing more — and `TaskRecord.artifacts` is the
   * authority every destructive consumer trusts: the D-120 recycle-bin cleanup,
   * the D-131 subtitle cleanup, open-file / open-folder and history. One bad
   * line entering the record is one bad line the recycle bin may later receive,
   * so the gate sits HERE, at intake, before anything is persisted or verified.
   *
   * Roots are `paths.videoDir` / `audioDir` / per-task `tempDir` of the request
   * that actually drove THIS run, so ` (n)` copies (D-101), same-directory
   * subtitles, extractor / playlist subdirs and the cross-volume
   * `.ytvdlt-incomplete` folder are inside by construction — a legitimate
   * artifact is never dropped.
   *
   * Rejected paths are dropped from the list and logged (never silent, never a
   * crash); the record itself stays. If NOTHING is acceptable the run is a
   * failure: the record is transitioned to `Error` with a precise reason and
   * `null` returned (the caller stops before verify / history).
   */
  private async acceptContainedArtifacts(
    record: TaskRecord,
    request: NonNullable<TaskRecord['request']>,
    artifacts: readonly string[],
  ): Promise<string[] | null> {
    const verdict = evaluateArtifactAcceptance(record.id, request.paths, artifacts);
    if (verdict.outsideRootsWarning !== null) {
      try {
        await this.deps.ports.logSink.appendJsonl(JSON.stringify({
          ts: nowIso(this.deps.ports),
          level: 'WARNING',
          scope: 'task-queue',
          event: 'artifact.outsideRoots',
          payload: verdict.outsideRootsWarning,
        }));
      } catch { /* a dead log sink must not break the run */ }
    }
    if (verdict.refusalError !== null) {
      record.error = verdict.refusalError;
      this.transition(record, 'Error');
      return null;
    }
    return verdict.kept;
  }

  // -------------------------------------------------------------------------
  // D-381 · Smart Automatic Retry — runtime timer lifecycle (memory only)
  // -------------------------------------------------------------------------

  /** Cancel the armed plan for `taskId` (optionally only when it IS `only`). */
  private cancelAutoRetryPlan(taskId: string, only?: AutoRetryTimerPlan): void {
    const plan = this.autoRetryPlans.get(taskId);
    if (plan === undefined) return;
    if (only !== undefined && plan !== only) return;
    this.autoRetryPlans.delete(taskId);
    const timer = plan.timer;
    plan.timer = null;
    if (timer !== null) {
      try { timer.cancel(); } catch { /* a broken timer handle must not break the queue */ }
    }
  }

  /** Drop every runtime auto-retry artefact for a task id (no timer survives). */
  private clearAutoRetryState(taskId: string): void {
    this.cancelAutoRetryPlan(taskId);
    this.autoRetryUsed.delete(taskId);
    this.autoRetryRuns.delete(taskId);
    this.autoRetryExhausted.delete(taskId);
  }

  /** D-382: persist-free lifecycle signal for listeners (power-off sees waiting/exhausted). */
  private emitAutoRetry(taskId: string, phase: AutoRetryEventPhase, errorCode?: ErrorCode): void {
    this.emit({
      type: 'auto-retry', taskId, phase,
      ...(errorCode === undefined ? {} : { errorCode }),
    });
  }

  /**
   * Called exactly once when a run reaches a terminal state (Completed / Error
   * / Canceled). Arms the next retry ONLY for an Error that the reviewed
   * policy allows, and clears the cycle on success / cancel.
   */
  private settleAutoRetryAfterRun(record: TaskRecord): void {
    const taskId = record.id;
    if (record.state === 'Completed') {
      const run = this.autoRetryRuns.get(taskId);
      this.autoRetryRuns.delete(taskId);
      if (run !== undefined) this.logAutoRetry('INFO', 'auto-retry.succeeded', taskId, run);
      // A success ends the cycle: no plan, no counter survives.
      this.cancelAutoRetryPlan(taskId);
      this.autoRetryUsed.delete(taskId);
      this.autoRetryExhausted.delete(taskId);
      return;
    }
    if (record.state === 'Canceled') {
      // D-382 (P4-1): a cancelled run is not a failure — its consumed counter
      // and exhausted marker must not leak into the next cycle.
      this.autoRetryRuns.delete(taskId);
      this.cancelAutoRetryPlan(taskId);
      this.autoRetryUsed.delete(taskId);
      this.autoRetryExhausted.delete(taskId);
      return;
    }
    if (record.state === 'Paused') {
      // D-383: a user pause is NOT a failure. Drop every timer/counter/marker
      // so no armed plan can ever resurrect the task while it rests — the
      // only way back is an explicit resume(), which starts a fresh cycle.
      this.autoRetryRuns.delete(taskId);
      this.clearAutoRetryState(taskId);
      return;
    }
    if (record.state !== 'Error') return;
    const run = this.autoRetryRuns.get(taskId);
    if (run !== undefined) this.autoRetryRuns.delete(taskId);
    this.scheduleAutoRetry(record, run);
  }

  /**
   * One plan per task, ever: an existing plan is never doubled, and the
   * budget is consumed at SCHEDULE time so a crash/restart cannot loop it.
   */
  private scheduleAutoRetry(record: TaskRecord, previousRun?: AutoRetryRunInfo): void {
    const armed = this.autoRetryPlans.get(record.id);
    if (armed !== undefined) {
      // One timer per task: a waiting plan already covers this failure. A plan
      // still in `requeueing` means the run finished before its requeue settled
      // — release it so the next attempt can be armed.
      if (armed.phase === 'waiting') return;
      this.cancelAutoRetryPlan(record.id);
    }
    const used = this.autoRetryUsed.get(record.id) ?? 0;
    const decision = decideAutoRetry(record.error, used);
    if (!decision.allowed) {
      const finalErrorCode: ErrorCode = record.error?.code ?? previousRun?.errorCode ?? 'UNKNOWN';
      if (previousRun !== undefined) {
        if (decision.reason === 'exhausted') {
          this.logAutoRetry('WARNING', 'auto-retry.exhausted', record.id, previousRun, { finalErrorCode });
        } else {
          this.logAutoRetry('WARNING', 'auto-retry.stopped', record.id, previousRun, {
            finalErrorCode, reason: decision.reason,
          });
        }
      }
      // D-382: the lifecycle event every listener waits for — exhausted keeps
      // its own marker (P4-2: a plain stop must not pose as exhausted).
      if (decision.reason === 'exhausted') {
        this.autoRetryExhausted.add(record.id);
        this.emitAutoRetry(record.id, 'exhausted', finalErrorCode);
      } else {
        this.autoRetryExhausted.delete(record.id);
        this.emitAutoRetry(record.id, 'stopped', finalErrorCode);
      }
      return;
    }
    this.autoRetryExhausted.delete(record.id);
    const now = this.deps.ports.clock.nowEpochMs();
    const plan: AutoRetryTimerPlan = {
      taskId: record.id,
      errorCode: decision.errorCode,
      attempt: decision.attempt,
      maxAttempts: decision.maxAttempts,
      delayMs: decision.delayMs,
      scheduledAtMs: now,
      dueAtMs: now + decision.delayMs,
      phase: 'waiting',
      timer: null,
    };
    this.autoRetryUsed.set(record.id, decision.attempt);
    this.autoRetryPlans.set(record.id, plan);
    plan.timer = this.autoRetryScheduler.schedule(decision.delayMs, () => {
      this.onAutoRetryDue(plan);
    });
    this.logAutoRetry('INFO', 'auto-retry.scheduled', record.id, decision);
    this.emitAutoRetry(record.id, 'waiting', decision.errorCode);
  }

  /**
   * Timer callback. Identity check FIRST: a stale callback from a cancelled plan
   * (manual retry, delete, re-enqueue, a newer plan) can never start anything.
   * Then re-validate the live record: it must still exist, still be the same
   * failed Error with the same error code, and must not already be active.
   */
  private onAutoRetryDue(plan: AutoRetryTimerPlan): void {
    if (this.autoRetryPlans.get(plan.taskId) !== plan || plan.phase !== 'waiting') return;
    plan.timer = null;
    const record = this.records.get(plan.taskId);
    const valid = record !== undefined
      && record.state === 'Error'
      && record.error !== null
      && record.error.code === plan.errorCode
      && !this.running.has(plan.taskId)
      && !this.pending.includes(plan.taskId);
    if (!valid) {
      // Stale plan (record removed/replaced, error changed, task active):
      // drop only THIS plan, never touch the state that replaced it.
      this.cancelAutoRetryPlan(plan.taskId, plan);
      return;
    }
    plan.phase = 'requeueing';
    this.autoRetryRuns.set(plan.taskId, {
      attempt: plan.attempt,
      maxAttempts: plan.maxAttempts,
      errorCode: plan.errorCode,
      delayMs: plan.delayMs,
    });
    this.emitAutoRetry(plan.taskId, 'requeueing', plan.errorCode);
    void this.requeueAutoRetry(plan);
  }

  /**
   * Re-queue through the SAME `restartTask` body a manual retry uses, so every
   * transition and field reset (progress, stage, streams, mediaInfo reuse,
   * request / auth binding) is identical by construction. Enters the FIFO tail.
   */
  private async requeueAutoRetry(plan: AutoRetryTimerPlan): Promise<void> {
    let requeueFailed = false;
    try {
      await this.restartTask(plan.taskId, 'auto');
    } catch {
      // Snapshot persistence failed: restartTask rolled the record back to its
      // exact Error state. Never report success — log the real failure once.
      requeueFailed = true;
      const info = this.autoRetryRuns.get(plan.taskId) ?? {
        attempt: plan.attempt, maxAttempts: plan.maxAttempts,
        errorCode: plan.errorCode, delayMs: plan.delayMs,
      };
      this.autoRetryRuns.delete(plan.taskId);
      this.logAutoRetry('WARNING', 'auto-retry.requeue.failed', plan.taskId, info, {
        reason: 'SNAPSHOT_PERSIST_FAILED',
      });
    } finally {
      this.cancelAutoRetryPlan(plan.taskId, plan);
    }
    // D-382: emit AFTER the plan is gone — a `stopped` listener must observe
    // the final (non-busy) state, not the dying requeueing plan.
    if (requeueFailed) this.emitAutoRetry(plan.taskId, 'stopped', plan.errorCode);
  }

  /** D-381: structured log through the EXISTING logSink — no URL, no credentials. */
  private logAutoRetry(
    level: 'INFO' | 'WARNING',
    event: string,
    taskId: string,
    info: AutoRetryRunInfo,
    extra: Readonly<Record<string, string | number>> = {},
  ): void {
    const payload = {
      taskId,
      errorCode: info.errorCode,
      attempt: info.attempt,
      maxAttempts: info.maxAttempts,
      delayMs: info.delayMs,
      ...extra,
    };
    try {
      void this.deps.ports.logSink.appendJsonl(JSON.stringify({
        ts: nowIso(this.deps.ports), level, scope: 'task-queue', event, payload,
      })).catch(() => undefined);
    } catch { /* logging must never break the queue */ }
  }

  async cancel(taskId: string): Promise<boolean> {
    const record = this.records.get(taskId);
    if (record === undefined) return false;
    // Queued but not started → drop it from the FIFO and from the queue. No
    // state transition is emitted: `Idle -> Canceled` is NOT one of the 13
    // legal edges (A-M2-01), so pretending otherwise would break the matrix.
    const pendingIndex = this.pending.indexOf(taskId);
    if (pendingIndex !== -1) {
      this.pending.splice(pendingIndex, 1);
      this.records.delete(taskId);
      // D-242, same rule as `remove()`: "cancelled" must not mean "gone from
      // memory, still queued on disk". A failed write puts the record back in
      // its exact FIFO position and reports the reason.
      const persisted = await this.persistSnapshot();
      if (!persisted) {
        this.records.set(taskId, record);
        this.pending.splice(pendingIndex, 0, taskId);
        throw new Error(`任务取消未能写入队列快照（${this.lastPersistError ?? '写入失败'}），任务仍在队列中`);
      }
      return true;
    }
    // D-383: a paused task owns no process and no slot — cancelling it is the
    // Paused -> Canceled edge, and the snapshot write is still checked (a
    // failed write must not be reported as a clean cancel).
    if (record.state === 'Paused') {
      this.pauseRequested.delete(taskId);
      this.transition(record, 'Canceled');
      const persisted = await this.persistSnapshot();
      if (!persisted) {
        throw new Error(
          `任务取消已受理，但队列快照未能写入磁盘（${this.lastPersistError ?? '写入失败'}），重启后该任务可能仍按暂停状态恢复`,
        );
      }
      return true;
    }
    const handle = this.handles.get(taskId);
    if (handle === undefined) {
      // D-200: between the probe handle's removal and the engine handle's
      // registration the run passes through awaited steps (`withCopySuffix`),
      // so a cancel used to find no handle, return `false`, and the download
      // went on. Both states observable here have a legal edge to `Canceled`;
      // the run picks the recorded request up before it spawns the engine.
      if (record.state === 'ReadyWithInfo' || record.state === 'Running') {
        this.cancelRequested.add(taskId);
        this.transition(record, 'Canceled');
        // A run is not guaranteed to be in flight to persist for us (a restored
        // record sits here without a slot) — mirror the pending-branch behaviour.
        //
        // D-259 (audit P3): "mirror" must include the WRITE CHECK. The result
        // used to be ignored, so this branch answered a confirmed `true` while
        // tasks.json still held the pre-cancel value — shutdown-cancel's
        // per-task report (D-248) then classified the task as `confirmed`
        // instead of `persist-failed`. Unlike the pending branch there is
        // nothing to roll back: the transition above has been emitted and
        // `Canceled` has no legal edge back to `ReadyWithInfo` / `Running`.
        // The window and its alignment, spelled out once:
        //   * memory = `Canceled` (and `cancelRequested` holds the id, so an
        //     in-flight run still refuses to spawn the download), disk = the
        //     pre-cancel value;
        //   * MEMORY is the single source of truth for every LATER write:
        //     `persistSnapshot()` always serialises the in-memory records and
        //     the failed attempt un-reserved the fingerprint, so the next
        //     trigger (another task's tick / run end / any mutation) writes
        //     `Canceled` to disk;
        //   * if the process dies before that next write, `restore()` reads
        //     the old value and the existing boot rules decide: a persisted
        //     `Running` is defensively rewritten to `Canceled` (D-209), a
        //     persisted `ReadyWithInfo` comes back restartable-but-never-
        //     auto-started (M4-3). No path resumes the download by itself.
        const persisted = await this.persistSnapshot();
        if (!persisted) {
          throw new Error(
            `任务取消已受理，但队列快照未能写入磁盘（${this.lastPersistError ?? '写入失败'}），重启后该任务可能按取消前状态恢复`,
          );
        }
        return true;
      }
      return false;
    }
    // D-385: an explicit cancel wins over a stale/failed pause intent. Without
    // clearing it here, a `pause()` whose kill was unconfirmed leaves
    // `pauseRequested` set, and when the process finally dies the `canceled`
    // run outcome would misread that marker and land in `Paused` instead of
    // `Canceled`. An in-flight `pause()` is answered honestly by `settled`
    // (`outcome.state === 'Canceled'` ⇒ "暂停未生效").
    this.pauseRequested.delete(taskId);
    const killed = await handle.cancel();
    if (!killed) {
      // D-142: the process tree SURVIVED taskkill. The task is still genuinely
      // running (the old process keeps writing bytes), so the record must not
      // claim the retryable terminal `Error` state: that used to let
      // `restart()` start a SECOND process for the same task id while the
      // first one was still alive — both writing the same temp dir, manifest
      // and output file, each overwriting the other's handle. Leave the record
      // in its current non-terminal state: the slot stays occupied, the user
      // may retry the cancel, and the queue self-heals when the process
      // eventually exits (the engine has already latched `canceled`, so the
      // run settles as `Canceled` no matter how the process dies).
      return false;
    }
    // D-162: `FetchingInfo -> Canceled` is a legal edge (§4.5) and the probe now
    // owns a handle, so a task cancelled mid-probe must land in `Canceled`
    // rather than silently flipping to `Error` when the child dies.
    // D-383: a cancel that lands while a pause is settling may find the record
    // already `Paused`; an explicit cancel still wins (Paused -> Canceled), so
    // `true` never means "confirmed killed but left resting as Paused".
    // Read through a method: the awaited kill is an await boundary where the
    // run may have moved the record, and TS control-flow narrowing cannot see it.
    const stateAfterKill = this.stateOf(record);
    if (stateAfterKill === 'Running' || stateAfterKill === 'FetchingInfo' || stateAfterKill === 'Paused') {
      this.transition(record, 'Canceled');
    }
    return true;
  }

  /** D-383: un-narrowed state read across an await boundary (see `canceledMeanwhile`). */
  private stateOf(record: TaskRecord): TaskState {
    return record.state;
  }

  /**
   * D-383: can this run be paused right now?
   *
   * Only the real byte-transfer stage may be paused. Once the engine has
   * announced `merging` / `postprocess` (or the queue set `verifying`), the
   * files are being assembled or checked: killing that process would leave a
   * half-merged artifact and a state that only LOOKS resumable. Those stages
   * are refused with a precise reason; the UI simply disables the button.
   */
  private pausableAtStage(stage: EngineStage | null): boolean {
    return stage === null || stage === 'fetching' || stage === 'downloading';
  }

  /**
   * D-383: pause a running download WITHOUT cancelling it.
   *
   * Flow: validate -> mark the pause intent -> kill the process TREE through
   * the engine handle (Windows `taskkill /T /F`, never `child.kill()`) -> wait
   * until the run really settled -> report. The state change itself, the
   * snapshot write and the FIFO refill happen in `run()` / its `finally`, in
   * that order, so a paused task never holds a concurrency slot.
   *
   * Refusals throw with a user-readable reason:
   *   - task missing / not Running (not pausable in Idle, FetchingInfo,
   *     Completed, Error, Canceled, or already Paused);
   *   - stage is merging / postprocess / verifying;
   *   - the tree kill could not be confirmed: the record stays `Running` and
   *     keeps its slot (never faked as Paused), and the caller learns the
   *     real failure. The pause intent is kept in that case because the
   *     engine has already latched its cancel: whenever that process does
   *     exit, the run lands in `Paused`, not `Canceled`;
   *   - the snapshot write failed after the pause took effect: the caller
   *     is told persistence failed (the in-memory state IS Paused).
   *
   * A normal completion that beats the kill wins: the run reports
   * `Completed` and this method throws 「暂停未生效」 instead of lying.
   */
  async pause(taskId: string): Promise<void> {
    const record = this.records.get(taskId);
    if (record === undefined) throw new Error(`unknown task: ${taskId}`);
    if (record.state !== 'Running') {
      if (record.state === 'Paused') throw new Error('任务已处于暂停状态');
      throw new Error(`当前状态不可暂停：${record.state}`);
    }
    if (!this.pausableAtStage(record.lastStage ?? null)) {
      throw new Error('当前阶段不可暂停：任务正在合并/后处理/校验产物，请等待该阶段结束');
    }
    if (!this.running.has(taskId)) throw new Error('任务当前未在运行，无法暂停');
    if (this.cancelRequested.has(taskId)) throw new Error('任务正在取消中，无法暂停');
    // D-386: one in-flight pause owns the single `pauseWaiters` slot; a second
    // call must be refused rather than overwrite it and hang the first caller.
    if (this.pauseWaiters.has(taskId)) throw new Error('任务正在暂停中，请等待本次暂停结果');
    const handle = this.handles.get(taskId);
    if (handle === undefined) throw new Error('暂停失败：找不到可终止的下载进程，任务可能已进入收尾阶段');

    // The intent must be visible to `run()` BEFORE the kill: the `canceled`
    // outcome can otherwise be processed first and be misread as a cancel.
    this.pauseRequested.add(taskId);
    const settled = new Promise<PausedRunOutcome>((resolve) => {
      this.pauseWaiters.set(taskId, resolve);
    });
    let killed = false;
    try {
      killed = await handle.cancel();
    } catch {
      killed = false;
    }
    if (!killed) {
      // Do NOT transition to Paused: the tree may still be writing bytes, so
      // the record keeps Running and the slot. The marker stays for the late
      // `canceled` outcome (see field comment); this caller is answered now.
      this.pauseWaiters.delete(taskId);
      throw new Error('暂停失败：无法确认下载进程已终止，任务仍在运行并占用下载槽位，可稍后重试或取消');
    }
    const outcome = await settled;
    if (outcome.state !== 'Paused') {
      throw new Error(outcome.state === 'Completed'
        ? '暂停未生效：任务在暂停前已经完成下载'
        : `暂停未生效：任务已进入 ${outcome.state} 状态`);
    }
    if (!outcome.persisted) {
      throw new Error(`任务已暂停，但队列快照未能写入磁盘（${this.lastPersistError ?? '写入失败'}），重启后该任务可能不会保留为暂停状态`);
    }
  }

  /**
   * D-383: resume a paused task — the genuine breakpoint continuation, NOT a
   * retry. Deliberately a separate implementation from `restartTask()`:
   *
   *   - SAME taskId, SAME DownloadRequest, SAME output dirs and tempDir. The
   *     partial `.part` / fragment files the engine left in the per-task temp
   *     dir are never touched or cleared; yt-dlp continues them natively
   *     (no `--no-continue`; the argv whitelist is unchanged).
   *   - Walk the legal edge Paused -> ReadyWithInfo, then park in the FIFO and
   *     let `pump()` start it like any queued task — concurrency is respected.
   *   - Live run counters (percent / bytes / speed / ETA / stream rows /
   *     stage) are CLEARED so the card never presents the pre-pause number as
   *     this run's progress; the first real progress event of the new engine
   *     process reports the bytes actually on disk. `.part` data is preserved.
   *   - Any auto-retry timer/counter for the id is dropped first, so an
   *     automatic retry and a manual resume can never start the same task.
   *
   * A failed snapshot write rolls the record back to its exact `Paused` shape
   * (it did not happen) and throws.
   */
  async resume(taskId: string): Promise<void> {
    const record = this.records.get(taskId);
    if (record === undefined) throw new Error(`unknown task: ${taskId}`);
    if (record.state !== 'Paused') throw new Error(`当前状态不可继续：${record.state}`);
    if (this.running.has(taskId)) throw new Error('任务仍占用下载槽位，无法继续');
    if (this.pending.includes(taskId)) throw new Error('任务已在等待队列中');
    if (record.request === null) {
      throw new Error('任务未能继续：下载请求缺失或损坏，无法安全续传');
    }
    if (record.mediaInfo === null) {
      throw new Error('任务未能继续：缺少媒体信息，无法安全续传');
    }
    this.clearAutoRetryState(taskId);
    this.pauseRequested.delete(taskId);
    this.pauseWaiters.delete(taskId);
    this.cancelRequested.delete(taskId);
    const before: TaskRecord = {
      ...record,
      artifacts: [...record.artifacts],
      ...(record.subtitleFiles === undefined ? {} : { subtitleFiles: [...record.subtitleFiles] }),
    };
    this.transition(record, 'ReadyWithInfo');
    record.error = null;
    // D-107 spirit + D-383: the pause kept the FILES, not a live percentage.
    // The resumed run's numbers come from the engine's own reports.
    record.lastPercent = null;
    record.lastDownloadedBytes = null;
    record.lastTotalBytes = null;
    record.lastSpeedBps = null;
    record.lastEtaSec = null;
    record.artifactBytes = null;
    this.resetStreamProgress(record);
    record.lastStage = null;
    if (this.batchDepth === 0 && this.deps.taskStore !== undefined) {
      try {
        await this.persistOrThrow('任务未能继续：队列快照未能写入磁盘');
      } catch (error) {
        this.records.set(taskId, before);
        await this.persistSnapshot().catch(() => undefined);
        throw error;
      }
    }
    this.pending.push(record.id);
    this.pump();
  }

  async restart(taskId: string): Promise<void> {
    await this.restartTask(taskId, 'manual');
  }

  /**
   * Shared restart body (D-381): manual `restart()` and the auto-retry timer
   * both go through here, so the legal transitions and the D-107 / D-115 / D-345
   * field resets are one implementation, never two diverging copies.
   *
   * `manual` cancels any pending auto-retry plan and starts a fresh cycle
   * (counter reset). `auto` keeps the consumed counter and its plan until the
   * requeue settles.
   */
  private async restartTask(taskId: string, origin: 'manual' | 'auto'): Promise<void> {
    if (origin === 'manual') this.clearAutoRetryState(taskId);
    // D-383: a stale pause marker from an overtaken request must never turn a
    // later cancel of the fresh run into Paused.
    this.pauseRequested.delete(taskId);
    this.pauseWaiters.delete(taskId);
    const record = this.records.get(taskId);
    if (record === undefined) throw new Error(`unknown task: ${taskId}`);
    // external online audit follow-up (D-268 leftover): a record whose
    // `request` is `null` (a legacy request-less row, or a damaged one the
    // D-268 restore guard normalized) used to restart "successfully" — the
    // transitions and field resets all ran and the toast said 已重新入队 —
    // and then its run hit the request gate in `run()`, which pins the error
    // and calls `transition(record, 'Error')`. From `ReadyWithInfo` that edge
    // does not exist, so the gate's own refusal threw
    // `IllegalTaskTransitionError`, `runSafely` caught it, OVERWROTE the gate
    // error with the migration error and swallowed the second transition too:
    // the row settled in `ReadyWithInfo` forever with a junk error, and every
    // retry fake-succeeded. Refuse at the door instead — BEFORE `before` is
    // captured, before any transition or field reset, so there is nothing to
    // roll back: the record keeps its exact pre-restart state and error, no
    // run is spawned, and the throw is honest. The message mirrors the D-263
    // 「任务未能重试：…」 style; `task-detail`'s retry converts the throw into
    // the REFUSED result the card shows (same path the D-263 write failure
    // takes). Records with a real request are untouched: the Canceled / Error
    // / Idle restart paths below behave exactly as before.
    if (record.request === null) {
      throw new Error('任务未能重试：下载请求缺失或损坏，无法安全重启');
    }
    // D-383: a paused task is resumed through `resume()` (keeps the breakpoint
    // contract), never through the retry path — the two entries have different
    // semantics and must not be silently interchangeable.
    if (record.state === 'Paused') {
      throw new Error('任务处于暂停状态，请使用「继续下载」而不是重试');
    }
    // D-142: a record may still occupy a slot while its STATE looks settled —
    // the window between a successful cancel and the engine's close event, or
    // a cancel whose kill failed (the record then stays in its non-terminal
    // state, but the same guard covers every other path to this window).
    // Starting a second run for the same id would hand the fresh process the
    // old run's temp dir / manifest / output name and let the two closures
    // overwrite each other's handle and transitions. Refuse until the old
    // process is confirmed exited and the slot is released.
    if (this.running.has(taskId)) {
      throw new Error(`task still running, retry refused: ${taskId}`);
    }
    // D-263: everything below mutates the LIVE record in place (transitions +
    // the D-107/D-115 field resets). A failed snapshot write must restore the
    // EXACT pre-restart object, so capture it — and the FIFO slot, if the
    // record was parked — before the first mutation.
    const pendingIndex = this.pending.indexOf(taskId);
    const before: TaskRecord = {
      ...record,
      artifacts: [...record.artifacts],
      // Key-shape fidelity: `subtitleFiles` may legitimately be absent on a
      // settled record; materialising `[]` would change the restored object's
      // shape (first thing a `toEqual` pin notices).
      ...(record.subtitleFiles === undefined ? {} : { subtitleFiles: [...record.subtitleFiles] }),
    };
    const target: TaskState = record.mediaInfo !== null ? 'ReadyWithInfo' : 'Idle';
    // D-199: a restored `Idle` / `ReadyWithInfo` record already sits ON the
    // target state and the machine has no self-loop edges, so the unconditional
    // transition threw `IllegalTaskTransitionError` and made a queued-but-
    // never-started task unrestartable (the UI gate only covers Error/Canceled;
    // the IPC `TASK_ACTION restart` path reaches this directly). A restored
    // `Idle` record means "queued, not started" — restarting it simply starts
    // the download. Skip the transition when it would be a self-loop; the field
    // resets below are no-ops for a fresh record, and the re-queue + pump()
    // start it as usual.
    if (record.state !== target) {
      if (record.state === 'Idle' && target === 'ReadyWithInfo') {
        // A never-started task can also carry a pre-probed mediaInfo; the
        // machine has no `Idle -> ReadyWithInfo` edge, so walk the same two
        // legal edges `run()` walks for that case.
        this.transition(record, 'FetchingInfo');
        this.transition(record, 'ReadyWithInfo');
      } else {
        this.transition(record, target);
      }
    }
    record.error = null;
    record.artifacts = [];
    // Stage 4: a retry is a NEW run. Keeping the previous attempt's subtitle
    // links would make the card claim files this run never produced.
    record.subtitleFiles = [];
    delete record.subtitleOutcome;
    // D-107: a retry is a NEW run. Keeping the previous run's percent made the
    // card claim "37.0%" while the fresh process was still starting up — a
    // number from the last attempt presented as this attempt's progress. The
    // `.part` file on disk (yt-dlp resume) is untouched: the first real
    // progress event of the new run reports whatever is actually on disk.
    record.lastPercent = null;
    record.lastDownloadedBytes = null;
    record.lastTotalBytes = null;
    record.lastSpeedBps = null;
    record.lastEtaSec = null;
    // D-353: the last run's measured output size describes files this attempt
    // has not produced yet (a retry may write a different, suffixed name).
    record.artifactBytes = null;
    // D-345: the previous attempt's streams / overall percent must not survive
    // into the fresh run either (same reason as D-107 above).
    this.resetStreamProgress(record);
    // D-115: a retry starts at the transfer again; keeping "verifying" would
    // make the fresh attempt claim it is already finishing.
    record.lastStage = null;
    this.dropFromPending(taskId);
    // D-200: a cancel recorded for the OLD run must not kill the fresh one.
    this.cancelRequested.delete(taskId);
    // D-263 (audit follow-up; same defect shape as D-259's enqueue): the write
    // now GATES the start. The old order (pending → pump() → persist) let a
    // free slot spawn the retry first, so a failed write reported failure
    // about a download that was already running — and, unlike enqueue,
    // restart had ALSO mutated the record in place (transitions + resets),
    // leaving memory and disk disagreeing. Now the write happens before the
    // task can compete for a slot; failure rolls the record back to the exact
    // pre-restart state (memory matches the unchanged disk) and the thrown
    // error is literally true: the retry did not happen. Success lets pump()
    // start it as before. The D-163 write-count contract is untouched: still
    // exactly one structural write per restart. Exemptions mirror enqueue
    // (D-259): D-231 batch members (`batchDepth > 0`) follow the batch-end
    // write rules; no `taskStore` (core/L0) keeps the fully synchronous pump
    // the M4-2 pins describe. Transitions emitted before a failure are bounded
    // to that failure path; the poll-based list self-corrects on the next
    // TASK_LIST read.
    if (this.batchDepth === 0 && this.deps.taskStore !== undefined) {
      try {
        await this.persistOrThrow('任务未能重试：队列快照未能写入磁盘');
      } catch (error) {
        this.records.set(taskId, before);
        if (pendingIndex !== -1) this.pending.splice(pendingIndex, 0, taskId);
        // D-380: same rollback-and-reconcile rule as `enqueue()`.
        await this.persistSnapshot().catch(() => undefined);
        throw error;
      }
    }
    // D-381: an automatic re-queue must not resurrect a record removed or
    // re-operated (manual retry clears the run marker) while the snapshot
    // write was in flight, nor add a second FIFO entry.
    if (origin === 'auto' && (this.records.get(taskId) !== record
      || this.pending.includes(taskId) || this.running.has(taskId)
      || this.autoRetryRuns.get(taskId) === undefined)) return;
    this.pending.push(record.id);
    this.pump();
  }

  /**
   * Remove a task that is neither running nor needed any more (M4-6 detail
   * "delete"). Running tasks are refused so a process is never orphaned.
   *
   * D-242 (audit P2): a snapshot write that fails must NOT look like a
   * successful removal. The old code deleted the row from memory first and
   * awaited a `persistSnapshot()` that swallowed its own error, so this method
   * returned `true` while `tasks.json` still held the row — the caller
   * (`purgePrivateRecords` among others) then reported a cleanup that did not
   * happen, and the next launch restored the record. Now the write is checked:
   * on failure the in-memory row is put back (memory must agree with disk) and
   * the rejection carries the reason.
   *
   * D-259 (audit P3): "put back" must include the FIFO. `remove()` also runs
   * for QUEUED tasks (that is how a user cancels-and-deletes a parked row), and
   * the old failure path restored only `records` — leaving a record in the map
   * with NO pending entry: a ghost that `pump()` can never reach (never starts,
   * never auto-fills) and whose card the UI can neither run nor cancel. The
   * exact pre-remove position is captured BEFORE the drop and restored on the
   * failure path, the same shape the `cancel()` pending branch has used since
   * D-242.
   */
  async remove(taskId: string): Promise<boolean> {
    if (this.running.has(taskId)) return false;
    const record = this.records.get(taskId);
    if (record === undefined) return false;
    // D-381: deleting a task cancels its timer and drops its counter at once —
    // even if the snapshot write below fails, no stale plan may survive.
    this.clearAutoRetryState(taskId);
    // D-259: capture the FIFO position first — `dropFromPending` erases it.
    const pendingIndex = this.pending.indexOf(taskId);
    this.dropFromPending(taskId);
    // D-200: the id leaves the queue; drop any cancel recorded for it. (A
    // recorded request only ever targets an id that occupies a slot, which
    // `remove()` refuses above — a leftover entry here is stale, so it stays
    // deleted even on the failure path below.)
    this.cancelRequested.delete(taskId);
    // D-345: a removed task can never be observed again — drop its tracker too.
    this.streamTrackers.delete(taskId);
    // D-383: a removed paused task leaves no stale pause intent or waiter.
    this.pauseRequested.delete(taskId);
    this.pauseWaiters.delete(taskId);
    this.records.delete(taskId);
    const persisted = await this.persistSnapshot();
    if (!persisted) {
      // D-242 + D-259: memory must agree with the (unchanged) disk again —
      // the record AND its FIFO position.
      this.records.set(taskId, record);
      if (pendingIndex !== -1) this.pending.splice(pendingIndex, 0, taskId);
      throw new Error(`任务记录未能从队列快照中删除（${this.lastPersistError ?? '写入失败'}），记录已保留`);
    }
    return true;
  }

  /**
   * Rehydrate the queue from a recovered snapshot (M4-3).
   *
   * Restored tasks occupy NO slot and are NOT started: a boot must never
   * surprise the user with downloads they did not ask for in this session.
   * `Running` / `FetchingInfo` are defensively rewritten to `Canceled` even if
   * the caller forgot `TaskStore.recover()`.
   */
  async restore(snapshot: TaskSnapshot): Promise<number> {
    let restored = 0;
    for (const raw of snapshot.tasks) {
      if (this.records.has(raw.id)) continue;
      // D-240 (audit P1): a private-mode row must never come back. New writes
      // already exclude them (`persistableRecords`), but a file written by an
      // OLDER build still carries them — restoring it would resurrect exactly
      // the record the user asked not to keep. Dropping it here is also what
      // cleans the file: the snapshot rewrite at the end of this method
      // persists the remaining rows only.
      if (raw.privateMode === true) continue;
      // D-236: the persisted copy carries no proxy (see buildPersistProjection);
      // the host hook re-injects the CURRENT config value so a restart neither
      // loses the proxy nor revives a removed one.
      //
      // external online audit P2 · malformed request must not break
      // restore/persist (D-268): a row whose `request` is non-null but
      // UNUSABLE — not a plain object, or any of the four consumed domains
      // (`paths` / `format` / `subtitle` / `advanced`) missing / not an
      // object — is normalized to `null` here, BEFORE the host hook or any
      // later reader ever sees it. This is exactly the D-203 semantics for a
      // request-less record: the row itself is kept (never silently dropped),
      // every run / TASK_ACTION on it refuses, the UI shows 「无法验证归属」.
      // The normalization also closes the failure chain where ONE malformed
      // row made this method's final `persistSnapshot()` (D-242 / D-259 /
      // D-263 rethrow write failures) blow up the whole boot and then report
      // 「快照写入失败」 for every later structural write. `network` missing
      // with the four consumed domains intact is deliberately NOT normalized:
      // the host's `repairRestoredRequest` hook rebuilds that domain from live
      // config, so the row stays fully usable.
      const request = restoredRequestIsUsable(raw.request)
        ? (this.deps.repairRestoredRequest === undefined
          ? raw.request
          : this.deps.repairRestoredRequest(raw.request))
        : null;
      const record: TaskRecord = {
        ...raw,
        request,
        state: raw.state === 'Running' || raw.state === 'FetchingInfo' ? 'Canceled' : raw.state,
        artifacts: [...(raw.artifacts ?? [])],
        lastPercent: raw.lastPercent ?? null,
        // D-115: older snapshots have no stage; `null` keeps the card on its
        // pre-0.2.6 presentation instead of inventing a phase.
        lastStage: raw.lastStage ?? null,
      };
      this.records.set(record.id, record);
      restored += 1;
    }
    await this.persistSnapshot();
    return restored;
  }

  /**
   * T2: persist the queue snapshot; a failure is VISIBLE but never fatal to a
   * background write.
   *
   * Semantics (unchanged for fire-and-forget callers): `taskStore.save()`
   * rejections are caught so a broken snapshot can never blow up the download
   * path. The warning goes through the EXISTING `CorePorts.logSink` facility
   * (the same port Logger / ConfigStore write through, same
   * `{ts, level, scope, event, payload?}` line shape), so it lands in
   * `logs/app-*.jsonl` via the production adapter with zero new wiring. One
   * line per failure episode (see `snapshotPersistFailed`); the payload
   * carries only the error message — never snapshot content or URLs. The store
   * also keeps the error on `TaskStore.lastSaveError` for offline diagnostics.
   *
   * D-242 (audit P2): the outcome is RETURNED (`true` = the disk state matches
   * what the caller asked for, `false` = the write failed). The callers that
   * REPORT something to the user as done — `enqueue()` / `enqueueBatch()` /
   * `restart()` / `remove()` — must check it; that is what stops "removed"
   * from meaning "gone from memory, still on disk". `lastPersistError` carries
   * the reason for those messages. Everything else (progress ticks, the final
   * write of a run) keeps ignoring the result: a broken disk must never turn
   * a finished download into a failed one.
   */
  private async persistSnapshot(): Promise<boolean> {
    if (this.deps.taskStore === undefined) return true;
    // D-240 (audit P1): private-mode rows are memory-only — they are excluded
    // BEFORE the fingerprint is taken, so "a private task changed" is not a
    // reason to rewrite the file, and the persisted set can never contain one.
    const persistable = persistableRecords([...this.records.values()]);
    // D-163: a no-op write is still a full-file rewrite. `run().finally` fires
    // on every task end, and the throttled progress ticks keep calling here
    // (state / stage / artifact / error changes ride on the next tick), so
    // skip the write when nothing structural moved. The fingerprint reads the
    // IN-MEMORY records: the persisted projection only strips fields the
    // fingerprint never looks at, so both produce the same string — and a
    // skipped tick no longer pays for building that projection either.
    const fingerprint = snapshotFingerprint(persistable);
    if (fingerprint === this.lastPersistedFingerprint) return true;
    // D-163: minimise before serialising — signed CDN links never touch disk.
    // (Task-6 split: the projection build moved verbatim to
    // `./snapshot-projection.js`; the fingerprint gate, the write queue and the
    // failure semantics stay HERE — this class remains the only state owner.)
    // The projection is captured at QUEUE time on purpose (D-163: the write
    // represents the state that triggered it); a rollback reconciles disk
    // afterwards instead of rewriting the queued snapshot's contents.
    const tasks = buildPersistProjection(persistable);
    // Reserve the fingerprint BEFORE the awaited save: further progress events
    // fire while the write is still in flight, and each of them compares
    // against this field — updating it only after the save resolved would let
    // identical content queue identical full-file rewrites.
    this.lastPersistedFingerprint = fingerprint;
    const store = this.deps.taskStore;
    // Task-2 audit follow-up: the save is chained through `snapshotWriteQueue`
    // so overlapping persists land in submission order (newest last); see the
    // field comment. The task itself never rejects — a failed write is logged
    // (once per episode), un-reserves the fingerprint for the next attempt, and
    // is reported to THIS caller as `false` (D-242).
    const write = this.snapshotWriteQueue.then(async (): Promise<boolean> => {
      try {
        await store.save({
          schemaVersion: 1,
          savedAt: nowIso(this.deps.ports),
          tasks,
        });
        this.snapshotPersistFailed = false;
        this.lastPersistError = null;
        return true;
      } catch (error) {
        // The write never landed: un-reserve so the next attempt retries.
        this.lastPersistedFingerprint = null;
        this.lastPersistError = error instanceof Error ? error.message : String(error);
        if (this.snapshotPersistFailed) return false;
        this.snapshotPersistFailed = true;
        try {
          await this.deps.ports.logSink.appendJsonl(JSON.stringify({
            ts: nowIso(this.deps.ports),
            level: 'WARNING',
            scope: 'task-queue',
            event: 'snapshot.persist.failed',
            payload: { error: this.lastPersistError },
          }));
        } catch { /* a dead log sink must not break the queue either */ }
        return false;
      }
    });
    this.snapshotWriteQueue = write.then(() => undefined, () => undefined);
    return write;
  }

  /**
   * D-242: the "I reported success" wrapper. Used by every mutation whose
   * contract is "this is now true on disk" (`enqueue` / `restart` / `remove`).
   * Callers that are only refreshing an already-running task must keep using
   * `persistSnapshot()` and ignore the result.
   */
  private async persistOrThrow(whatFailed: string): Promise<void> {
    const persisted = await this.persistSnapshot();
    if (persisted) return;
    throw new Error(`${whatFailed}（${this.lastPersistError ?? '写入失败'}）`);
  }
}
