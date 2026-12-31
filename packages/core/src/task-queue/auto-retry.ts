/**
 * Smart Automatic Retry — pure policy (D-381).
 *
 * Answers ONE question, without touching the queue: "may this failed task be
 * retried automatically, and if so, after how long?"
 *
 * Deliberately deterministic (no jitter, no randomness): the delay tables are
 * fixed so tests can assert them to the millisecond.
 *
 * The whitelist is REVIEWED, not derived from `AppError.retryable`. `retryable`
 * means "a human retry makes sense"; several codes the engine marks retryable
 * (e.g. `ARTIFACT_INCOMPLETE`, `UNKNOWN`) can fail for deterministic reasons,
 * so only the explicitly listed transient-network codes auto-retry. Everything
 * else (auth, membership, 403, disk, missing runtime, invalid URL, …) stays
 * manual-only.
 *
 * This module is a pure function table + a tiny timer seam; the queue class
 * remains the ONLY owner of the mutable per-task plans (`task-queue.ts`).
 */
import type { AppError, ErrorCode } from '@ytvdlt/shared';

/** Attempts a task may auto-retry after its initial run: 1 initial + 3 retries = 4 runs total. */
export const AUTO_RETRY_MAX_ATTEMPTS = 3;

/**
 * Reviewed auto-retry whitelist (first release).
 * `ArtifactIncomplete` is deliberately absent: its failures can be
 * deterministic verification / path-ownership verdicts that a redownload
 * cannot fix. `UNKNOWN` is deliberately absent: no evidence a retry helps.
 */
export const AUTO_RETRY_ALLOWLIST: readonly ErrorCode[] = [
  'NETWORK_TIMEOUT',
  'DNS_FAILURE',
  'HTTP_429',
  'SITE_UNAVAILABLE',
  'EJS_FAILED',
] as const;

/** Ordinary transient failures: retry 1 → 3 s, retry 2 → 9 s, retry 3 → 27 s. */
export const AUTO_RETRY_DELAYS_MS: readonly number[] = [3_000, 9_000, 27_000] as const;

/** Rate limiting gets a longer deterministic backoff: 15 s, 45 s, 120 s. */
export const AUTO_RETRY_429_DELAYS_MS: readonly number[] = [15_000, 45_000, 120_000] as const;

/** Runtime-only auto-retry view handed to the DTO layer (never persisted). */
export type TaskAutoRetryPhase = 'waiting' | 'requeueing' | 'exhausted';

export interface TaskAutoRetryState {
  readonly phase: TaskAutoRetryPhase;
  /** 1-based ordinal of the retry being waited for / re-queued / last consumed. */
  readonly attempt: number;
  readonly maxAttempts: number;
  /** Waiting only: milliseconds until the timer fires (>= 0). */
  readonly remainingMs?: number;
}

export type AutoRetryRefusal =
  | 'no-error'
  | 'not-retryable'
  | 'code-not-allowlisted'
  | 'exhausted';

export type AutoRetryDecision =
  | {
    readonly allowed: true;
    readonly errorCode: ErrorCode;
    readonly attempt: number;
    readonly maxAttempts: number;
    readonly delayMs: number;
  }
  | { readonly allowed: false; readonly reason: AutoRetryRefusal };

/**
 * The single eligibility rule: BOTH `error.retryable === true` AND the code on
 * the reviewed allowlist. A code on the list with `retryable: false` is refused
 * too — the flag is an independent veto, never bypassed by the table.
 */
export function isAutoRetryEligible(error: AppError | null | undefined): error is AppError {
  return error !== null
    && error !== undefined
    && error.retryable === true
    && AUTO_RETRY_ALLOWLIST.includes(error.code);
}

/** Delay for the N-th auto retry (1-based); `null` outside 1..max. */
export function autoRetryDelayMs(code: ErrorCode, attempt: number): number | null {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > AUTO_RETRY_MAX_ATTEMPTS) return null;
  const table = code === 'HTTP_429' ? AUTO_RETRY_429_DELAYS_MS : AUTO_RETRY_DELAYS_MS;
  return table[attempt - 1] ?? null;
}

/** May a task whose auto retries already consumed `usedAttempts` retry again? */
export function decideAutoRetry(
  error: AppError | null | undefined,
  usedAttempts: number,
): AutoRetryDecision {
  if (error === null || error === undefined) return { allowed: false, reason: 'no-error' };
  if (error.retryable !== true) return { allowed: false, reason: 'not-retryable' };
  if (!AUTO_RETRY_ALLOWLIST.includes(error.code)) return { allowed: false, reason: 'code-not-allowlisted' };
  const used = Number.isFinite(usedAttempts) && usedAttempts > 0 ? Math.trunc(usedAttempts) : 0;
  if (used >= AUTO_RETRY_MAX_ATTEMPTS) return { allowed: false, reason: 'exhausted' };
  const attempt = used + 1;
  const delayMs = autoRetryDelayMs(error.code, attempt);
  if (delayMs === null) return { allowed: false, reason: 'exhausted' };
  return { allowed: true, errorCode: error.code, attempt, maxAttempts: AUTO_RETRY_MAX_ATTEMPTS, delayMs };
}

/**
 * Timer seam (injected into `TaskQueue`). Tests pass a manual scheduler so
 * timing is deterministic; production uses `createDefaultAutoRetryScheduler`.
 */
export interface AutoRetryTimerHandle {
  cancel(): void;
}

export interface AutoRetryScheduler {
  schedule(delayMs: number, onDue: () => void): AutoRetryTimerHandle;
}

interface TimerHost {
  setTimeout?: (handler: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

/**
 * Production scheduler: system timers, `unref()`ed so a pending retry timer
 * never keeps the Electron main process alive on quit. Timers are delayed,
 * never persisted; a restart simply forgets them (D-209 boot rule).
 */
export function createDefaultAutoRetryScheduler(): AutoRetryScheduler {
  return {
    schedule(delayMs, onDue) {
      const host = globalThis as unknown as TimerHost;
      if (typeof host.setTimeout !== 'function') {
        // No timer facility (never true on Electron main / Node): stay inert.
        return { cancel(): void { /* nothing to cancel */ } };
      }
      const raw = host.setTimeout(onDue, delayMs);
      const unref = (candidate: unknown): void => {
        const holder = candidate as { unref?: () => void } | null | undefined;
        if (holder !== null && holder !== undefined && typeof holder.unref === 'function') holder.unref();
      };
      unref(raw);
      let active = true;
      return {
        cancel(): void {
          if (!active) return;
          active = false;
          if (typeof host.clearTimeout === 'function') host.clearTimeout(raw);
        },
      };
    },
  };
}
