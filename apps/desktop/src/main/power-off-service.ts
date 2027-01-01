/**
 * power-off-service.ts — D-324 · "shut the PC down when THIS queue finishes".
 *
 * Windows-only by construction. There is no `powerMonitor`, no `app.quit()`
 * pretending to be a shutdown, no scheduled-time feature and no macOS/Linux
 * branch: the only side effect is `shutdown.exe`, spawned directly (never
 * through a shell) with a fixed argv built HERE — the renderer can arm the
 * feature and pick one of four countdown lengths, never a command.
 *
 * Safety model (all four rules are load-bearing; each has a unit case):
 *   1. `armed` is memory only — a restart clears it, no config key exists.
 *   2. Firing needs a queue that was seen ACTIVE since the last `arm()`
 *      (`sawActive`), so ticking the box on an already-empty queue — or
 *      re-arming for the next batch — shuts nothing down.
 *   3. A task that ends `Error` / `Canceled` while armed cancels the whole
 *      thing ("有 N 个任务未成功") instead of powering the machine off on a
 *      failed download.
 *   4. A new task arriving during the countdown — and any real quit of the
 *      app — issues `shutdown /a`. `shutdown /a` is only ever sent for a
 *      countdown THIS process started (`issued`), so a pending shutdown the
 *      user scheduled elsewhere is never touched.
 *   5. **D-350: "started" is not "scheduled".** `spawn()` succeeding only proves
 *      `shutdown.exe` ran; the OS can still refuse the request — most commonly
 *      exit 1190, "a system shutdown has already been scheduled", exactly when
 *      the user (or another tool) already owns a pending shutdown. Ownership is
 *      therefore claimed only after the child exits with code 0, and the
 *      countdown is painted only then. A refused or unconfirmed `/s` leaves
 *      `issued` false, so the later `/a` (disarm / new task / quit) is never
 *      sent — otherwise this app would silently cancel somebody else's shutdown.
 *
 * Everything external is injected (spawn / clock / scheduler) so the unit
 * tests never call `shutdown.exe` at all.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import type { TaskEvent } from '@ytvdlt/shared';

/**
 * Countdown lengths the renderer may choose between (seconds). A closed
 * allowlist, not a number the renderer invents: `seconds` travels into
 * `shutdown /t` verbatim, so its domain has to be decided in the main process.
 * 60 s stays the default (业主 2026-12-07: 默认 60 秒，可选）。
 */
export const POWER_OFF_SECONDS: readonly number[] = [30, 60, 120, 300];

export const DEFAULT_POWER_OFF_SECONDS = 60;

export type PowerOffPhase = 'idle' | 'counting' | 'canceled' | 'done';

/** Why the feature is not counting right now — shipped copy is the UI's job. */
export type PowerOffReason = '' | 'user' | 'failed' | 'new-task' | 'quit' | 'unavailable';

export interface PowerOffStatus {
  /** False on every non-Windows build; ARM refuses there. */
  readonly supported: boolean;
  readonly armed: boolean;
  readonly phase: PowerOffPhase;
  /** Whole seconds left while `phase === 'counting'`, otherwise 0. */
  readonly secondsLeft: number;
  readonly reason: PowerOffReason;
  /** D-324: how many tasks ended unsuccessfully while armed (for the copy). */
  readonly failedTasks: number;
}

/** The queue surface this service reads — `TaskQueue` satisfies it as-is. */
export interface PowerOffQueue {
  list(): readonly { readonly id: string; readonly state: string }[];
  isPending?(taskId: string): boolean;
  /** D-382: runtime auto-retry view; waiting/requeueing mean "still unfinished". */
  autoRetryOf?(taskId: string): { readonly phase: string } | undefined;
  onEvent(listener: (event: TaskEvent) => void): () => void;
}

/** The narrow child surface a spawn must return (fakes stay trivial). */
export interface PowerOffChild {
  once?(event: 'error', listener: (error: unknown) => void): void;
  /** D-350: `shutdown.exe`'s exit code is the only proof the OS accepted a request. */
  once?(event: 'exit', listener: (code: number | null) => void): void;
  unref?(): void;
}

export type PowerOffSpawn = (
  command: string,
  args: readonly string[],
  options: { windowsHide: boolean; stdio: 'ignore'; detached: boolean },
) => PowerOffChild;

export interface PowerOffLogger {
  info(scope: string, message: string, fields?: Record<string, unknown>): void;
  warn(scope: string, message: string, fields?: Record<string, unknown>): void;
}

export interface PowerOffServiceDeps {
  readonly supported: boolean;
  readonly queue: PowerOffQueue;
  /** Defaults to `node:child_process.spawn`; tests inject a recorder. */
  readonly spawn?: PowerOffSpawn;
  /** Defaults to `Date.now`; tests inject a controllable clock. */
  readonly now?: () => number;
  /** One-shot timer factory (returns a cancel function); tests drive it. */
  readonly schedule?: (fn: () => void, delayMs: number) => () => void;
  readonly logger?: PowerOffLogger;
}

export interface PowerOffService {
  arm(seconds?: number): PowerOffStatus;
  disarm(): PowerOffStatus;
  status(): PowerOffStatus;
  /** Quit path: cancel OUR pending shutdown and stop evaluating. */
  abortOnQuit(): void;
  /** Detach the queue listener + timers (tests / hot reload). */
  dispose(): void;
}

/**
 * The states that mean "work is still queued or running". `Idle` counts: it is
 * both "waiting for a slot" and "restored, will only run when the user retries"
 * (D-209) — powering off with a parked record still in the list would be a
 * surprise, so the conservative side wins. `Paused` counts for the same reason
 * (D-383 / D-385): a paused task is unfinished and resumable, so pausing the
 * last download must NOT start the shutdown countdown.
 */
const ACTIVE_STATES: readonly string[] = ['Idle', 'FetchingInfo', 'ReadyWithInfo', 'Running', 'Paused'];

/** `shutdown.exe` comment: what the OS dialog shows during the countdown. */
function shutdownComment(seconds: number): string {
  return `YTVDLT: 下载已完成，${seconds} 秒后关机`;
}

function defaultSchedule(fn: () => void, delayMs: number): () => void {
  const handle = setTimeout(fn, delayMs);
  return () => { clearTimeout(handle); };
}

/**
 * D-350: how long to wait for `shutdown.exe` to exit before giving up on
 * claiming ownership. The real binary exits within milliseconds; a child that
 * never reports is treated as "we cannot prove we scheduled it", which is the
 * safe direction — the cost is that a shutdown we may have scheduled is not
 * cancelled, never that somebody else's shutdown is.
 */
const SCHEDULE_CONFIRM_TIMEOUT_MS = 2_000;

export function createPowerOffService(deps: PowerOffServiceDeps): PowerOffService {
  const queue = deps.queue;
  const now = deps.now ?? ((): number => Date.now());
  const schedule = deps.schedule ?? defaultSchedule;
  const spawn: PowerOffSpawn = deps.spawn ?? ((
    command, args, options,
  ) => nodeSpawn(command, [...args], { ...options }) as PowerOffChild);

  let armed = false;
  let phase: PowerOffPhase = 'idle';
  let countdownSeconds = DEFAULT_POWER_OFF_SECONDS;
  let deadline = 0;
  /** At most one automatic firing per arm() — "一次性 arm". */
  let fired = false;
  /** D-324: the queue was seen non-idle since the last arm(). */
  let sawActive = false;
  /** Tasks that ended Error/Canceled while armed. */
  let failures = 0;
  /** True while THIS process owns a pending `shutdown /s`. */
  let issued = false;
  let reason: PowerOffReason = '';
  let cancelTimer: (() => void) | null = null;
  let disposed = false;
  /**
   * D-350: a `/s` was spawned and we are waiting for the exit code. Until it
   * says 0, this process does NOT own the pending shutdown.
   */
  let scheduling = false;
  /** The user (or quit) asked to stand down while `scheduling` was in flight. */
  let cancelWanted = false;
  let cancelReason: PowerOffReason = 'user';
  let settleTimer: (() => void) | null = null;
  /**
   * D-382: Errors whose auto-retry decision has not arrived yet. The queue
   * emits the decision only after releasing the slot and writing the snapshot,
   * so the task must read as "unfinished" in between (never triggers a
   * premature shutdown, never counts as a final failure yet).
   */
  let pendingErrorDecisions = 0;

  function status(): PowerOffStatus {
    const secondsLeft = phase === 'counting'
      ? Math.max(0, Math.ceil((deadline - now()) / 1000))
      : 0;
    return {
      supported: deps.supported,
      armed,
      phase,
      secondsLeft,
      reason,
      failedTasks: failures,
    };
  }

  /** Every record settled AND nothing parked in the FIFO. */
  function queueIdle(): boolean {
    if (pendingErrorDecisions > 0) return false;
    const records = queue.list();
    for (const record of records) {
      if (ACTIVE_STATES.indexOf(record.state) !== -1) return false;
    }
    if (typeof queue.isPending === 'function') {
      for (const record of records) {
        if (queue.isPending(record.id) === true) return false;
      }
    }
    // D-382: a failed task waiting for (or re-entering after) its automatic
    // retry is not "unfinished queue" in the old sense, but the queue has NOT
    // finished: "shut down when the queue finishes" must wait for the outcome.
    if (typeof queue.autoRetryOf === 'function') {
      for (const record of records) {
        const view = queue.autoRetryOf(record.id);
        if (view !== undefined && (view.phase === 'waiting' || view.phase === 'requeueing')) return false;
      }
    }
    return true;
  }

  /**
   * Spawn `shutdown.exe` directly. NEVER throws and never reports to the UI:
   * exit code 1116 ("no shutdown pending" for `/a`) and a missing binary are
   * both normal outcomes that must not turn into an IPC error.
   *
   * D-350: `true` only means "the process started". When `onExit` is given it
   * receives the exit code (or `null` for a spawn error / unknown outcome), and
   * that callback — not this return value — decides whether the OS accepted the
   * request.
   */
  function fire(args: readonly string[], onExit?: (code: number | null) => void): boolean {
    try {
      const child = spawn('shutdown', args, { windowsHide: true, stdio: 'ignore', detached: true });
      if (onExit !== undefined) {
        // A child that could not start never produces an exit code; `spawn`
        // reports it asynchronously, so the same callback closes both paths.
        child.once?.('error', () => onExit(null));
        child.once?.('exit', (code) => onExit(code));
      } else {
        child.once?.('error', () => undefined);
      }
      child.unref?.();
      return true;
    } catch {
      return false;
    }
  }

  function stopTimer(): void {
    if (cancelTimer !== null) {
      cancelTimer();
      cancelTimer = null;
    }
  }

  function tick(): void {
    cancelTimer = null;
    if (disposed || phase !== 'counting') return;
    if (now() >= deadline) {
      phase = 'done';
      reason = '';
      deps.logger?.info('power-off', 'countdown elapsed', { seconds: countdownSeconds });
      return;
    }
    cancelTimer = schedule(tick, 1000);
  }

  function startCountdown(): void {
    // D-350: nothing is painted here. The countdown exists only after the OS
    // confirms it accepted OUR `/s` (see `settleSchedule`).
    phase = 'idle';
    reason = '';
    cancelWanted = false;
    cancelReason = 'user';
    scheduling = true;
    const started = fire(
      ['/s', '/t', String(countdownSeconds), '/c', shutdownComment(countdownSeconds)],
      (code) => { settleSchedule(code); },
    );
    if (!started) {
      // The OS refused to even run the command: report honestly instead of
      // painting a countdown that will never fire.
      scheduling = false;
      phase = 'canceled';
      reason = 'unavailable';
      armed = false;
      issued = false;
      deps.logger?.warn('power-off', 'shutdown could not be spawned', {});
      return;
    }
    // A child that never reports must not be mistaken for one that was accepted.
    if (scheduling) {
      settleTimer = schedule(() => { settleSchedule(null); }, SCHEDULE_CONFIRM_TIMEOUT_MS);
    }
  }

  /**
   * D-350: the OS's answer to our `/s`. Only `code === 0` means "this pending
   * shutdown is ours"; anything else (1190 = one is already scheduled, 5 =
   * access denied, `null` = unknown) means we must not claim it, and — the point
   * of the whole gate — must never send `/a` later.
   */
  function settleSchedule(code: number | null): void {
    if (!scheduling) return;
    scheduling = false;
    if (settleTimer !== null) {
      settleTimer();
      settleTimer = null;
    }
    if (code !== 0) {
      issued = false;
      armed = false;
      phase = 'canceled';
      reason = 'unavailable';
      deps.logger?.warn('power-off', 'shutdown was not scheduled', { code: code ?? 'unknown' });
      return;
    }
    issued = true;
    // D-378: rule 3 cannot be bypassed by the confirmation window. A failure
    // recorded while `/s` was awaiting its exit code means this shutdown must
    // still be taken back, exactly like one seen before the command was sent.
    if (failures > 0) {
      cancelWanted = true;
      cancelReason = 'failed';
    }
    if (cancelWanted) {
      // The user gave up while we were confirming: now that we own it, cancel
      // OUR shutdown (and only ours).
      fire(['/a']);
      issued = false;
      armed = false;
      phase = 'canceled';
      reason = cancelReason;
      return;
    }
    phase = 'counting';
    // The OS starts its timer when it accepts the request, so the deadline is
    // measured from here — not from the (unconfirmed) moment we spawned.
    deadline = now() + countdownSeconds * 1000;
    cancelTimer = schedule(tick, 1000);
    deps.logger?.info('power-off', 'countdown started', { seconds: countdownSeconds });
  }

  /** Cancel a pending countdown (only ever one WE issued) and stand down. */
  function cancelCountdown(next: PowerOffReason): void {
    stopTimer();
    if (issued) {
      fire(['/a']);
      issued = false;
    }
    armed = false;
    phase = 'canceled';
    reason = next;
  }

  /**
   * One decision point, called after every queue event and after `arm()`.
   * Ordering matters: a running/parked task records `sawActive` and defers;
   * only a queue that is idle NOW, was seen busy since arming, has zero
   * failures and has never fired may start the countdown.
   */
  function evaluate(): void {
    if (disposed || !armed) return;
    if (scheduling) {
      // D-350: the `/s` is not confirmed yet. A task arriving now means the
      // queue is busy again — record the cancellation so `settleSchedule`
      // aborts our own shutdown the moment the OS confirms it.
      // D-378: a task that already ended Error/Canceled during the same window
      // must cancel it too (rule 3); the queue can look idle again right after.
      if (failures > 0) {
        cancelWanted = true;
        cancelReason = 'failed';
      } else if (!queueIdle()) {
        cancelWanted = true;
        cancelReason = 'new-task';
      }
      return;
    }
    if (phase === 'counting') {
      // A new task arriving during the countdown cancels the pending
      // shutdown: the user asked for "when the queue finishes", and it no
      // longer has.
      if (!queueIdle()) cancelCountdown('new-task');
      return;
    }
    if (!queueIdle()) {
      sawActive = true;
      return;
    }
    if (!sawActive || fired) return;
    if (failures > 0) {
      armed = false;
      phase = 'canceled';
      reason = 'failed';
      return;
    }
    fired = true;
    startCountdown();
  }

  function onEvent(event: TaskEvent): void {
    if (disposed) return;
    if (event.type === 'state-changed' && event.to === 'Error') {
      if (typeof queue.autoRetryOf === 'function') {
        // D-382: the auto-retry decision lands asynchronously (after the slot
        // is released and the snapshot is written). Defer both failure
        // accounting AND evaluation to the `auto-retry` lifecycle event;
        // counting here cancelled an armed shutdown before a retry was armed.
        pendingErrorDecisions += 1;
        return;
      }
      if (armed) failures += 1;
    } else if (event.type === 'auto-retry') {
      if (pendingErrorDecisions > 0) pendingErrorDecisions -= 1;
      if (armed && (event.phase === 'exhausted' || event.phase === 'stopped')) failures += 1;
    } else if (event.type === 'state-changed' && event.to === 'Canceled' && armed) {
      failures += 1;
    }
    evaluate();
  }

  const unsubscribe = queue.onEvent(onEvent);

  function abortOnQuit(): void {
    disposed = true;
    stopTimer();
    // D-350: a `/s` still being confirmed cannot be aborted yet — remember the
    // intent, and `settleSchedule` sends `/a` the moment the OS accepts it.
    if (scheduling) {
      cancelWanted = true;
      cancelReason = 'quit';
    }
    // The user is closing the app; leaving a pending `shutdown /s` behind
    // would power the machine off minutes after the window disappeared.
    if (issued) {
      fire(['/a']);
      issued = false;
    }
    armed = false;
    reason = 'quit';
  }

  return {
    arm(seconds?: number): PowerOffStatus {
      if (disposed) return status();
      // Defence in depth: the IPC layer refuses this on a non-Windows build,
      // and the service refuses it again rather than arming something nothing
      // will ever honour.
      if (!deps.supported) return status();
      if (seconds !== undefined) {
        if (!Number.isInteger(seconds) || POWER_OFF_SECONDS.indexOf(seconds) === -1) {
          throw new Error(`[power-off] countdown must be one of ${POWER_OFF_SECONDS.join('/')} s`);
        }
        countdownSeconds = seconds;
      }
      // A second arm while counting keeps the running countdown: the only way
      // to a different length is disarm first, and that cancels cleanly.
      if (phase === 'counting') return status();
      armed = true;
      fired = false;
      failures = 0;
      // "Seen active" is scoped to THIS arm: a queue that drained under a
      // previous, already disarmed arm must not authorise an immediate
      // shutdown for a box the user only ticked for the NEXT batch.
      sawActive = false;
      reason = '';
      phase = 'idle';
      // D-371: a disarm() during the OS confirmation window leaves
      // `cancelWanted` set; re-arming is a new intent and must not let the old
      // cancel issue `/a` against the new arm once the OS confirms.
      cancelWanted = false;
      cancelReason = 'user';
      evaluate();
      return status();
    },

    disarm(): PowerOffStatus {
      if (scheduling) {
        // D-350: ownership is undecided. Stand down now and let the confirmation
        // decide whether an `/a` has to follow (only if it turns out to be ours).
        armed = false;
        reason = 'user';
        cancelWanted = true;
        cancelReason = 'user';
        return status();
      }
      if (phase === 'counting' || issued) {
        cancelCountdown('user');
      } else {
        armed = false;
        if (phase !== 'done') phase = 'idle';
        reason = 'user';
      }
      return status();
    },

    status,

    abortOnQuit,

    dispose(): void {
      unsubscribe();
      abortOnQuit();
    },
  };
}
