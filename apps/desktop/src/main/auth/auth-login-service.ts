/**
 * A3 · 应用内登录编排（D-346）。
 *
 * 零 `electron` import：窗口 / Session / 探测全部经端口注入（实现分别在
 * `adapters/electron-auth-session.ts` 与 `adapters/auth-validation-probe.ts`），
 * 所以整条登录链路可以离线单测。
 *
 * 流程（Renderer 只提交 `providerId`）：
 *   start    → 查注册表 → 独立 Session Partition + 受控窗口 → 打开已核对的登录地址
 *   complete → 读该 Partition 的 Cookie → 按 `cookieOrigins` 导出 → 验证策略
 *              → 写 Vault（先密文后元数据）→ 关窗口、**保留 Session**
 *   cancel   → 关窗口 + 清该 Partition（取消 = 放弃这次登录，见 D-349）
 *   logout   → 删凭据 + 清该 Provider 的 Session（退出登录后不留站点会话）
 *
 * 三条硬规则：
 *   1. **导出只认 `cookieOrigins`**：登录过程跳转过的身份提供商域名不会被导出。
 *   2. **「Cookie 数量 > 0」不是登录成功**：只有验证策略给出肯定结论才写 `verified`。
 *   3. **凭据永远不进 Renderer**：这里返回的只有非敏感 DTO 与稳定错误码。
 */
import { AUTH_ID_RE, type AuthCode } from './auth-constants.js';
import { partitionFor, type AuthProvider, type AuthProviderRegistry } from './auth-provider-registry.js';
import { buildCookieHeader, exportSessionCookies, type SessionCookie } from './cookie-export.js';
import { classifyValidation, type AuthProbeOutcome } from './validation.js';
import type { AuthProfileDto, AuthResult, AuthService } from './auth-service.js';

export interface AuthLoginWindowSpec {
  readonly partition: string;
  readonly loginUrl: string;
  readonly allowedNavigationOrigins: readonly string[];
  readonly title: string;
}

/** The isolated Electron session + login window. Implemented in `adapters/`. */
export interface AuthLoginSessionPort {
  open(spec: AuthLoginWindowSpec): Promise<AuthResult<null>>;
  isOpen(partition: string): boolean;
  close(partition: string): Promise<void>;
  readCookies(partition: string): Promise<AuthResult<readonly SessionCookie[]>>;
  /** Persist the partition's cookie store so a later run can reuse the session. */
  flush(partition: string): Promise<void>;
  /** Drop every cookie + storage item of that partition (logout). */
  clear(partition: string): Promise<AuthResult<null>>;
}

/** One authenticated-only request; never returns a body, a URL or a cookie value. */
export interface AuthValidationProbePort {
  probe(input: { readonly url: string; readonly cookieHeader: string }): Promise<AuthProbeOutcome>;
}

/** What the renderer may know about a provider — no URLs, no origins, no secrets. */
export interface AuthProviderDto {
  readonly providerId: string;
  readonly displayName: string;
  readonly loginMode: AuthProvider['loginMode'];
  readonly supportsEmbeddedLogin: boolean;
}

export interface AuthLoginCompleted {
  readonly profile: AuthProfileDto;
  readonly replaced: boolean;
  readonly validationStatus: AuthProfileDto['validationStatus'];
  readonly exported: number;
  readonly dropped: {
    readonly expired: number;
    readonly malformed: number;
    readonly outsideOrigins: number;
    readonly duplicates: number;
  };
}

/**
 * Removal outcome. `profileRemoved` tells the two failures apart: the
 * credentials are already gone when only the session cleanup failed, and the
 * UI must say so instead of pretending nothing happened.
 */
export type AuthRemovalResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: AuthCode; readonly profileRemoved: boolean };

export interface AuthLoginService {
  listProviders(): readonly AuthProviderDto[];
  start(providerId: string): Promise<AuthResult<AuthProviderDto>>;
  complete(providerId: string): Promise<AuthResult<AuthLoginCompleted>>;
  cancel(providerId: string): Promise<AuthResult<null>>;
  /** Sign out: only for accounts that came from an embedded login. */
  logout(profileId: string): Promise<AuthRemovalResult>;
  /** Delete any account; an embedded-login one also loses its site session. */
  deleteAccount(profileId: string): Promise<AuthRemovalResult>;
}

function toDto(provider: AuthProvider): AuthProviderDto {
  return {
    providerId: provider.providerId,
    displayName: provider.displayName,
    loginMode: provider.loginMode,
    supportsEmbeddedLogin: provider.supportsEmbeddedLogin,
  };
}

export function createAuthLoginService(deps: {
  readonly registry: AuthProviderRegistry;
  readonly auth: AuthService;
  readonly session: AuthLoginSessionPort;
  readonly probe?: AuthValidationProbePort;
  readonly nowIso: () => string;
  readonly nowEpochSec: () => number;
}): AuthLoginService {
  let active: { readonly providerId: string; readonly partition: string } | null = null;
  /**
   * D-371: partitions whose clear failed. A dirty persist: partition must be
   * emptied successfully before `start()` may open another login window on it,
   * otherwise a retry would silently reuse the previous user's session.
   */
  const dirtyPartitions = new Set<string>();
  /**
   * D-380: every operation that reads/mutates `active` or the login partition
   * runs through ONE serial queue. `complete()` spans async cookie reads, an
   * HTTP validation probe and a vault write; without this gate a concurrent
   * `cancel()` could wipe the partition and report "cancelled" while
   * `complete()` still persisted the abandoned session's cookies (or a
   * `logout()` could delete a profile that `complete()` then re-created).
   */
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work, work);
    tail = next.then(() => undefined, () => undefined);
    return next;
  };

  const embeddable = (
    providerId: string,
  ): { readonly ok: true; readonly value: AuthProvider } | { readonly ok: false; readonly code: AuthCode } => {
    const provider = deps.registry.get(providerId);
    if (provider === null) return { ok: false, code: 'AUTH_PROVIDER_UNKNOWN' };
    // `manual-only` and `supportsEmbeddedLogin: false` are the same refusal:
    // this build has no verified embedded login for that site.
    if (!provider.supportsEmbeddedLogin || provider.loginMode !== 'embedded-session') {
      return { ok: false, code: 'AUTH_LOGIN_NOT_SUPPORTED' };
    }
    return { ok: true, value: provider };
  };

  const removeProfile = (profileId: string, requireEmbedded: boolean): Promise<AuthRemovalResult> => serialize(async () => {
    if (!AUTH_ID_RE.test(profileId)) {
      return { ok: false, code: 'AUTH_PROFILE_NOT_FOUND', profileRemoved: false };
    }
    const listed = await deps.auth.list();
    if (!listed.ok) return { ok: false, code: listed.code, profileRemoved: false };
    const profile = listed.value.find((entry) => entry.profileId === profileId);
    if (profile === undefined) {
      return { ok: false, code: 'AUTH_PROFILE_NOT_FOUND', profileRemoved: false };
    }
    if (requireEmbedded && profile.source !== 'embedded-login') {
      return { ok: false, code: 'AUTH_LOGOUT_UNSUPPORTED', profileRemoved: false };
    }

    // Credentials first: once they are gone the app can no longer act as the
    // user, which matters more than the session residue.
    const removed = await deps.auth.deleteProfile(profileId);
    if (!removed.ok) return { ok: false, code: removed.code, profileRemoved: false };
    if (profile.source !== 'embedded-login') return { ok: true };

    // A signed-out account must not leave its site session behind in the app.
    const partition = partitionFor(profile.providerId);
    try {
      if (active !== null && active.partition === partition) {
        await deps.session.close(partition).catch(() => undefined);
      }
      const cleared = await deps.session.clear(partition);
      if (!cleared.ok) {
        // D-371: keep `active` and mark the partition dirty so cancel() and
        // start() can still retry the cleanup instead of leaving no handle.
        dirtyPartitions.add(partition);
        return { ok: false, code: cleared.code, profileRemoved: true };
      }
      dirtyPartitions.delete(partition);
      if (active !== null && active.partition === partition) active = null;
    } catch {
      dirtyPartitions.add(partition);
      return { ok: false, code: 'AUTH_SESSION_CLEAR_FAILED', profileRemoved: true };
    }
    return { ok: true };
  });

  return {
    listProviders: () => deps.registry.list().map(toDto),

    async start(providerId) {
      return serialize(async () => {
        const found = embeddable(providerId);
        if (!found.ok) return found;
        const provider = found.value;
        const partition = partitionFor(provider.providerId);

        // D-371: never open a login window on a partition whose last cleanup
        // failed — clear it first (or report the same stable failure code).
        if (dirtyPartitions.has(partition)) {
          try {
            const cleared = await deps.session.clear(partition);
            if (!cleared.ok) return { ok: false, code: cleared.code };
          } catch {
            return { ok: false, code: 'AUTH_SESSION_CLEAR_FAILED' };
          }
          dirtyPartitions.delete(partition);
          if (active !== null && active.partition === partition) active = null;
        }

        if (active !== null) {
          // One login window at a time: a second window could only confuse which
          // session the "finish" button refers to.
          if (deps.session.isOpen(active.partition)) return { ok: false, code: 'AUTH_LOGIN_ACTIVE' };
          active = null;
        }

        const opened = await deps.session.open({
          partition,
          loginUrl: provider.loginUrl,
          allowedNavigationOrigins: provider.allowedNavigationOrigins,
          title: provider.displayName,
        });
        if (!opened.ok) return opened;
        active = { providerId: provider.providerId, partition };
        return { ok: true, value: toDto(provider) };
      });
    },

    async complete(providerId) {
      return serialize(async () => {
        const found = embeddable(providerId);
        if (!found.ok) return found;
        const provider = found.value;
        // D-351: the WINDOW being gone is not the same as the LOGIN being
        // abandoned. Closing the sign-in window is the natural "I'm done" gesture
        // after scanning a QR code, and requiring a still-open window turned that
        // gesture into `AUTH_LOGIN_NOT_ACTIVE` — the user saw "登录未进行" right
        // after a successful scan. `cancel()` (which clears `active` and wipes the
        // partition, D-349) remains the only way to abandon a sign-in; a closed
        // window keeps its `persist:` cookies, so the export below still reads
        // exactly what the site set.
        if (active === null || active.providerId !== provider.providerId) {
          return { ok: false, code: 'AUTH_LOGIN_NOT_ACTIVE' };
        }
        const partition = active.partition;

        const read = await deps.session.readCookies(partition);
        if (!read.ok) return read;
        const exported = exportSessionCookies({
          cookies: read.value,
          cookieOrigins: provider.cookieOrigins,
          nowEpochSec: deps.nowEpochSec(),
        });
        // Nothing exportable: the window stays open so the user can finish the
        // login and press the button again.
        if (!exported.ok) return exported;

        let probe: AuthProbeOutcome | undefined;
        const validationUrl = provider.validationUrl;
        if (provider.validationStrategy === 'cookie-presence-plus-probe'
          && deps.probe !== undefined
          && validationUrl !== undefined) {
          try {
            probe = await deps.probe.probe({
              url: validationUrl,
              cookieHeader: buildCookieHeader(exported.cookies, validationUrl),
            });
          } catch {
            probe = { kind: 'unavailable' };
          }
        }
        const validationStatus = classifyValidation({
          strategy: provider.validationStrategy,
          cookieCount: exported.cookies.length,
          ...(probe === undefined ? {} : { probe }),
        });

        const saved = await deps.auth.saveLoginProfile({
          providerId: provider.providerId,
          displayName: provider.displayName,
          cookies: exported.cookies,
          validationStatus,
          lastValidatedAt: probe === undefined ? null : deps.nowIso(),
          expiredDropped: exported.stats.expiredDropped,
        });
        if (!saved.ok) return saved;

        // The window is done; the SESSION stays so a later re-login can reuse it.
        await deps.session.close(partition).catch(() => undefined);
        active = null;
        // Flushing the partition only decides whether the session survives a
        // restart — the vault copy is the credential, so a failed flush must not
        // turn a saved login into a failed one.
        await deps.session.flush(partition).catch(() => undefined);

        const value: AuthLoginCompleted = {
          profile: saved.value.profile,
          replaced: saved.value.replaced,
          validationStatus,
          exported: exported.stats.exported,
          dropped: {
            expired: exported.stats.expiredDropped,
            malformed: exported.stats.malformedDropped,
            outsideOrigins: exported.stats.outsideOriginsDropped,
            duplicates: exported.stats.duplicatesDropped,
          },
        };
        return { ok: true, value };
      });
    },

    async cancel(providerId) {
      return serialize(async () => {
        const found = embeddable(providerId);
        if (!found.ok) return found;
        if (active === null || active.providerId !== found.value.providerId) {
          return { ok: false, code: 'AUTH_LOGIN_NOT_ACTIVE' };
        }
        await deps.session.close(active.partition).catch(() => undefined);
        // D-349: "cancel" means the user ABANDONED this sign-in, so the partition
        // must not outlive it. The partition is `persist:`, so closing the window
        // alone leaves the site's (and any identity provider's) cookies on disk
        // with no profile owning them — on a shared machine the next person who
        // opens this window would silently continue as the previous user, and a
        // later `complete` would export somebody else's session as their own.
        // Clearing keeps "cancel" honest; the vault is untouched (nothing was
        // saved yet), so an existing profile for this provider still works.
        //
        // D-370: a failed clear is NOT a successful cancel. Swallowing it (the
        // pre-fix behaviour) reported "已取消登录" while the persist: partition
        // still held the previous user's cookies; keep `active` so the user can
        // retry, and report the stable code instead.
        try {
          const cleared = await deps.session.clear(active.partition);
          if (!cleared.ok) {
            dirtyPartitions.add(active.partition);
            return { ok: false, code: cleared.code };
          }
        } catch {
          dirtyPartitions.add(active.partition);
          return { ok: false, code: 'AUTH_SESSION_CLEAR_FAILED' };
        }
        dirtyPartitions.delete(active.partition);
        active = null;
        return { ok: true, value: null };
      });
    },

    logout: (profileId) => removeProfile(profileId, true),
    deleteAccount: (profileId) => removeProfile(profileId, false),
  };
}
