/**
 * A2 · 把认证核心接到两条既有链路上的适配层（D-343）。
 *
 * 两条链路共用同一个 Resolver、同一份 Profile 列表、同一条域名授权策略：
 *   - 入队（m4 intake）：解析一次，把绑定写进 `TaskRecord.auth`；
 *   - 预检（SiteSupportService）：解析出 profileId 进 verdict 缓存键，再签发一份
 *     **短命**租约给 `--cookies`，用完即收；
 *   - 执行（TaskQueue）：只按 `record.auth` 签发租约，**不再解析**。
 *
 * 「预检与下载同一账号」因此是结构性的，而不是靠时序碰巧。
 */
import type { AuthLeaseAcquire } from '@ytvdlt/core';
import type { ErrorCode } from '@ytvdlt/shared';
import type { AuthCode } from './auth-constants.js';
import { authRefusalMessage, type AuthBinding, type AuthIntakeResolution } from './auth-refusal.js';
import { normalizeHost, type CookieResolver } from './cookie-resolver.js';
import type { CookieTaskLease } from './cookie-task-lease.js';

export interface AuthRuntimeDeps {
  readonly resolver: CookieResolver;
  readonly lease: CookieTaskLease;
  /** Live `network.cookiesFile`; `null` / `''` = not configured. */
  readonly legacyCookiesFile: () => string | null;
  /** Is that legacy file actually usable? A configured-but-broken path must not degrade silently. */
  readonly legacyFileUsable: (path: string) => Promise<boolean>;
  readonly newId: () => string;
}

/**
 * AuthCode → the stable `ErrorCode` the queue shows on a failed card.
 *
 * `AUTH_PROFILE_MISSING` means "the account this task was bound to is gone";
 * everything else means "we could not produce a usable credential" — both are
 * refusals, never a fallback to another account.
 */
export function authCodeToErrorCode(code: AuthCode): ErrorCode {
  return code === 'AUTH_PROFILE_NOT_FOUND' ? 'AUTH_PROFILE_MISSING' : 'AUTH_CREDENTIAL_UNAVAILABLE';
}

/** Intake: resolve ONCE, before any request exists. */
export function createIntakeAuth(
  deps: Pick<AuthRuntimeDeps, 'resolver'>,
): (url: string) => Promise<AuthIntakeResolution> {
  return async (url) => {
    const resolved = await deps.resolver.resolve(url);
    if (!resolved.ok) {
      return { ok: false, code: resolved.code, message: authRefusalMessage(resolved.code) };
    }
    const value = resolved.value;
    if (value.source !== 'profile' || value.profileId === null || value.providerId === null) {
      // `legacy-config` / `none`：不写绑定，执行期按实时配置决定。
      return { ok: true, binding: null };
    }
    const binding: AuthBinding = { profileId: value.profileId, providerId: value.providerId };
    return { ok: true, binding };
  };
}

/** TaskQueue port: a lease for THIS run, from the binding intake already wrote. */
export function createQueueAuthLease(deps: AuthRuntimeDeps): {
  acquire(input: {
    readonly scopeId: string;
    readonly url: string;
    readonly profileId: string | null;
    readonly providerId: string | null;
  }): Promise<AuthLeaseAcquire>;
  release(scopeId: string): Promise<void>;
} {
  return {
    async acquire(input) {
      const host = normalizeHost(input.url);
      if (input.profileId !== null) {
        // 明确绑定：只按 profileId 签发。解析器在这里不再参与，Legacy 也不参与。
        const leased = await deps.lease.acquire({
          scopeId: input.scopeId, profileId: input.profileId, host,
        });
        if (!leased.ok) return { ok: false, code: authCodeToErrorCode(leased.code) };
        return { ok: true, cookiesFile: leased.cookiesFile };
      }
      const legacy = deps.legacyCookiesFile();
      if (typeof legacy !== 'string' || legacy.trim() === '') {
        return { ok: true, cookiesFile: null };
      }
      // 配置了却不可用 → 明确报错，绝不静默退化成匿名下载。
      if (!(await deps.legacyFileUsable(legacy))) {
        return { ok: false, code: 'AUTH_COOKIE_FILE_UNAVAILABLE' };
      }
      return { ok: true, cookiesFile: legacy };
    },
    release: (scopeId) => deps.lease.release(scopeId),
  };
}

/**
 * D-349 · cheap "which account owns this URL" answer, WITHOUT taking a lease.
 * Used by the preview services to key their in-flight maps by account as well as
 * by URL, so one account's probe is never handed to another's request.
 * `ok: false` means the store could not answer — its own key, never "anonymous".
 */
export type ProfileIdLookup =
  | { readonly ok: true; readonly profileId: string | null }
  | { readonly ok: false };

/** Pre-check port: a SHORT-LIVED lease, per URL, released when the check settles. */
export interface PrecheckAuthPort {
  /** Cheap (no lease): which profile this URL resolves to. `ok: false` = store unreadable. */
  profileIdFor(url: string): Promise<ProfileIdLookup>;
  /** `null` = the credentials cannot be produced; the caller must NOT fall back. */
  lease(
    url: string,
    profileId: string | null,
  ): Promise<{ readonly cookiesFile: string | null; release(): Promise<void> } | null>;
}

export function createPrecheckAuth(deps: AuthRuntimeDeps): PrecheckAuthPort {
  return {
    async profileIdFor(url) {
      const resolved = await deps.resolver.resolve(url);
      if (!resolved.ok) return { ok: false };
      return { ok: true, profileId: resolved.value.profileId };
    },

    async lease(url, profileId) {
      const scopeId = `precheck-${deps.newId()}`;
      if (profileId !== null) {
        const leased = await deps.lease.acquire({
          scopeId, profileId, host: normalizeHost(url),
        });
        if (!leased.ok) return null;
        return {
          cookiesFile: leased.cookiesFile,
          release: () => deps.lease.release(scopeId),
        };
      }
      const legacy = deps.legacyCookiesFile();
      if (typeof legacy !== 'string' || legacy.trim() === '') {
        return { cookiesFile: null, release: async () => undefined };
      }
      if (!(await deps.legacyFileUsable(legacy))) return null;
      return { cookiesFile: legacy, release: async () => undefined };
    },
  };
}

/**
 * D-348 · run one metadata probe (format list / playlist listing) under the
 * SAME account the pre-check and the download use.
 *
 * `null` from `lease()` means the credentials cannot be produced, and an
 * unreadable store is a refusal: both throw here instead of quietly probing
 * anonymously, which would hand the task a media list the bound account never
 * saw. The returned `profileId` is what the probe actually ran under, so the
 * caller can record it on the ticket it hands out.
 */
export async function runWithPrecheckAuth<T>(
  auth: PrecheckAuthPort | undefined,
  url: string,
  run: (cookiesFile: string | null) => Promise<T>,
): Promise<{ readonly value: T; readonly profileId: string | null }> {
  if (auth === undefined) return { value: await run(null), profileId: null };
  const resolved = await auth.profileIdFor(url);
  if (!resolved.ok) throw authProbeError('AUTH_CREDENTIAL_UNAVAILABLE');
  const leased = await auth.lease(url, resolved.profileId);
  if (leased === null) throw authProbeError('AUTH_CREDENTIAL_UNAVAILABLE');
  try {
    return { value: await run(leased.cookiesFile), profileId: resolved.profileId };
  } finally {
    await leased.release().catch(() => undefined);
  }
}

function authProbeError(code: ErrorCode): Error {
  // A stable code only: the preview services log `error.code` and never the
  // message, which could quote a URL.
  return Object.assign(new Error(code), { code });
}
