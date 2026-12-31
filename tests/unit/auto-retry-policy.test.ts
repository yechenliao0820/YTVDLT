/**
 * D-381 · Smart Automatic Retry — pure policy.
 *
 * The policy is deliberately deterministic: the allowlist is a REVIEWED table
 * (not `retryable` alone) and every delay is a fixed constant.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  AUTO_RETRY_ALLOWLIST, AUTO_RETRY_MAX_ATTEMPTS, AUTO_RETRY_DELAYS_MS,
  AUTO_RETRY_429_DELAYS_MS, autoRetryDelayMs, decideAutoRetry, isAutoRetryEligible,
  createDefaultAutoRetryScheduler,
} from '@ytvdlt/core';
import type { AppError, ErrorCode } from '@ytvdlt/shared';

const err = (code: ErrorCode, retryable = true): AppError => ({
  code, message: code, detail: '', retryable, report: code,
});

describe('D-381 · error classification', () => {
  it('the reviewed allowlist is exactly the five first-release codes', () => {
    expect([...AUTO_RETRY_ALLOWLIST].sort()).toEqual(
      ['DNS_FAILURE', 'EJS_FAILED', 'HTTP_429', 'NETWORK_TIMEOUT', 'SITE_UNAVAILABLE'].sort(),
    );
    expect(AUTO_RETRY_MAX_ATTEMPTS).toBe(3);
  });

  it.each(['NETWORK_TIMEOUT', 'DNS_FAILURE', 'HTTP_429', 'SITE_UNAVAILABLE', 'EJS_FAILED'] as ErrorCode[])(
    'allowlisted %s with retryable:true may auto-retry',
    (code) => {
      const decision = decideAutoRetry(err(code, true), 0);
      expect(decision).toMatchObject({ allowed: true, errorCode: code, attempt: 1, maxAttempts: 3 });
      expect(isAutoRetryEligible(err(code, true))).toBe(true);
    },
  );

  it.each(['NETWORK_TIMEOUT', 'DNS_FAILURE', 'HTTP_429', 'SITE_UNAVAILABLE', 'EJS_FAILED'] as ErrorCode[])(
    'allowlisted %s with retryable:false is refused — the flag is an independent veto',
    (code) => {
      expect(decideAutoRetry(err(code, false), 0)).toEqual({ allowed: false, reason: 'not-retryable' });
      expect(isAutoRetryEligible(err(code, false))).toBe(false);
    },
  );

  it('UNKNOWN stays out even though it is retryable', () => {
    expect(decideAutoRetry(err('UNKNOWN', true), 0))
      .toEqual({ allowed: false, reason: 'code-not-allowlisted' });
  });

  it('ARTIFACT_INCOMPLETE stays out even though it is retryable', () => {
    expect(decideAutoRetry(err('ARTIFACT_INCOMPLETE', true), 0))
      .toEqual({ allowed: false, reason: 'code-not-allowlisted' });
  });

  it.each([
    'HTTP_403', 'AUTH_REQUIRED', 'AUTH_PROFILE_MISSING', 'AUTH_CREDENTIAL_UNAVAILABLE',
    'AUTH_COOKIE_FILE_UNAVAILABLE', 'MEMBERSHIP_REQUIRED', 'CONTENT_UNAVAILABLE', 'NO_FORMATS',
    'FORMAT_UNAVAILABLE', 'UNSUPPORTED_SITE', 'INVALID_URL', 'DISK_FULL', 'PERMISSION_DENIED',
    'ENGINE_MISSING', 'JS_RUNTIME_MISSING', 'FFMPEG_MISSING', 'CUSTOM_COMMAND_REJECTED',
  ] as ErrorCode[])('never auto-retries %s (even if a buggy producer marked it retryable)', (code) => {
    expect(decideAutoRetry(err(code, true), 0))
      .toEqual({ allowed: false, reason: 'code-not-allowlisted' });
  });

  it('no error / undefined is refused as no-error', () => {
    expect(decideAutoRetry(null, 0)).toEqual({ allowed: false, reason: 'no-error' });
    expect(decideAutoRetry(undefined, 0)).toEqual({ allowed: false, reason: 'no-error' });
  });
});

describe('D-381 · deterministic delay schedule', () => {
  it('ordinary transient failures wait 3 s / 9 s / 27 s', () => {
    expect(AUTO_RETRY_DELAYS_MS).toEqual([3000, 9000, 27000]);
    for (const code of ['NETWORK_TIMEOUT', 'DNS_FAILURE', 'SITE_UNAVAILABLE', 'EJS_FAILED'] as ErrorCode[]) {
      expect([1, 2, 3].map((attempt) => decideAutoRetry(err(code), attempt - 1)))
        .toEqual([
          { allowed: true, errorCode: code, attempt: 1, maxAttempts: 3, delayMs: 3000 },
          { allowed: true, errorCode: code, attempt: 2, maxAttempts: 3, delayMs: 9000 },
          { allowed: true, errorCode: code, attempt: 3, maxAttempts: 3, delayMs: 27000 },
        ]);
    }
  });

  it('HTTP_429 waits 15 s / 45 s / 120 s', () => {
    expect(AUTO_RETRY_429_DELAYS_MS).toEqual([15000, 45000, 120000]);
    expect([1, 2, 3].map((attempt) => decideAutoRetry(err('HTTP_429'), attempt - 1)))
      .toEqual([
        { allowed: true, errorCode: 'HTTP_429', attempt: 1, maxAttempts: 3, delayMs: 15000 },
        { allowed: true, errorCode: 'HTTP_429', attempt: 2, maxAttempts: 3, delayMs: 45000 },
        { allowed: true, errorCode: 'HTTP_429', attempt: 3, maxAttempts: 3, delayMs: 120000 },
      ]);
  });

  it('the 4th retry is refused as exhausted; per-attempt delay is null out of range', () => {
    expect(decideAutoRetry(err('NETWORK_TIMEOUT'), 3)).toEqual({ allowed: false, reason: 'exhausted' });
    expect(decideAutoRetry(err('HTTP_429'), 3)).toEqual({ allowed: false, reason: 'exhausted' });
    expect(autoRetryDelayMs('NETWORK_TIMEOUT', 0)).toBeNull();
    expect(autoRetryDelayMs('NETWORK_TIMEOUT', 4)).toBeNull();
    expect(autoRetryDelayMs('NETWORK_TIMEOUT', 1.5)).toBeNull();
  });

  it('identical inputs give identical results (no jitter / randomness)', () => {
    const first = [1, 2, 3].map((attempt) => decideAutoRetry(err('NETWORK_TIMEOUT'), attempt - 1));
    for (let i = 0; i < 20; i += 1) {
      expect([1, 2, 3].map((attempt) => decideAutoRetry(err('NETWORK_TIMEOUT'), attempt - 1))).toEqual(first);
    }
  });
});

describe('D-381 · default scheduler unrefs and cancels timers', () => {
  afterEach(() => {
    viReal();
  });
  const originals = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  function viReal(): void {
    (globalThis as unknown as { setTimeout: typeof originals.setTimeout }).setTimeout = originals.setTimeout;
    (globalThis as unknown as { clearTimeout: typeof originals.clearTimeout }).clearTimeout = originals.clearTimeout;
  }

  it('unrefs the timer so a pending retry never keeps Electron alive, and cancel clears it', () => {
    let unrefCalls = 0;
    let cleared: unknown = null;
    const handle = { unref: () => { unrefCalls += 1; } };
    (globalThis as unknown as { setTimeout: unknown }).setTimeout = () => handle;
    (globalThis as unknown as { clearTimeout: (h: unknown) => void }).clearTimeout = (h) => { cleared = h; };
    const scheduler = createDefaultAutoRetryScheduler();
    const timer = scheduler.schedule(3000, () => undefined);
    expect(unrefCalls).toBe(1);
    expect(cleared).toBeNull();
    timer.cancel();
    expect(cleared).toBe(handle);
    timer.cancel();
    expect(cleared).toBe(handle); // idempotent
  });
});
