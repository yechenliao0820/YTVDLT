/**
 * A3 · Auth Provider Registry（D-346）——「这个站有没有**已经实现并验证过**的认证方式」。
 *
 * 与 yt-dlp 的 Extractor 列表**完全分离**：Extractor Catalog 回答「yt-dlp 能不能识别这个站」，
 * 本注册表回答「这个站能不能在应用内登录」。两者互不推导——注册表里没有的站点，
 * 即使 yt-dlp 支持，也一律只能手动导入 Cookie。
 *
 * 两条硬规则：
 *   1. `allowedNavigationOrigins`（登录过程允许跳转去哪里，含身份提供商）
 *      ≠ `cookieOrigins`（最终允许导出 Cookie 的来源）。第三方登录页需要跳转，
 *      **绝不**意味着那个第三方域名的 Cookie 可以导出——导出只认 `cookieOrigins`。
 *   2. 注册表在构造时**整条校验**，任何一条不合法直接抛错（fail-closed）：
 *      一个声明含糊的 Provider 比没有 Provider 危险得多。
 *
 * 本阶段（A3）**不登记任何真实网站**：逐站实测与官方条款核对尚未完成，
 * 业主也未确认首批站点。空注册表是如实的状态，不是待办占位。
 */
import { AUTH_LIMITS } from './auth-constants.js';
import { AuthError } from './auth-error.js';

export type AuthLoginMode = 'embedded-session' | 'manual-only';
export type AuthValidationStrategy = 'none' | 'cookie-presence-plus-probe';

export interface AuthProvider {
  /** 稳定标识；同时是 Session Partition 名的一部分，因此形状必须受限。 */
  readonly providerId: string;
  readonly displayName: string;
  readonly loginMode: AuthLoginMode;
  /** 经人工核对的登录入口；`manual-only` 必须为空串（本项目永不打开它）。 */
  readonly loginUrl: string;
  /** 登录过程中允许访问的来源（含身份提供商）。`manual-only` 必须为空。 */
  readonly allowedNavigationOrigins: readonly string[];
  /** 最终允许导出 Cookie 的来源——与上一项刻意不同。`manual-only` 必须为空。 */
  readonly cookieOrigins: readonly string[];
  readonly validationStrategy: AuthValidationStrategy;
  readonly supportsEmbeddedLogin: boolean;
  /**
   * 验证探测地址：仅 `cookie-presence-plus-probe` 需要，且来源必须在
   * `cookieOrigins` 内（否则探测会把凭据发给一个我们不导出 Cookie 的域名）。
   * 必须是**只有已登录才会返回 2xx** 的普通页面——不得是付费 / 年龄限制 / DRM 内容。
   */
  readonly validationUrl?: string;
}

export interface AuthProviderRegistry {
  list(): readonly AuthProvider[];
  listEmbeddable(): readonly AuthProvider[];
  get(providerId: string): AuthProvider | null;
}

/** 每个 Provider 一个独立 Session Partition；`persist:` 让会话在重启后仍可续用。 */
export const AUTH_PARTITION_PREFIX = 'persist:ytvdlt-auth-v1-';

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const CONTROL_RE = /[\u0000-\u001F\u007F]/;

function invalid(): never {
  throw new AuthError('AUTH_PROVIDER_INVALID');
}

function isProviderId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= AUTH_LIMITS.maxProviderIdChars
    && PROVIDER_ID_RE.test(value);
}

/** The host an origin authorizes, normalized for cookie comparisons. */
export function originHost(origin: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  return host.endsWith('.') ? host.slice(0, -1) : host;
}

/** A declared origin must be exactly `https://host[:port]` — nothing else. */
function normalizeOrigin(raw: unknown): string {
  if (typeof raw !== 'string' || raw === '' || CONTROL_RE.test(raw)) invalid();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    invalid();
  }
  if (parsed.protocol !== 'https:') invalid();
  if (parsed.username !== '' || parsed.password !== '') invalid();
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') invalid();
  if (parsed.origin === 'null' || originHost(parsed.origin) === null) invalid();
  return parsed.origin;
}

function normalizeOrigins(raw: unknown, allowEmpty: boolean): readonly string[] {
  if (!Array.isArray(raw)) invalid();
  if (raw.length > AUTH_LIMITS.maxProviderOrigins) invalid();
  if (!allowEmpty && raw.length === 0) invalid();
  const origins = [...new Set(raw.map((entry) => normalizeOrigin(entry)))].sort();
  return Object.freeze(origins);
}

/**
 * Is this navigation allowed for the login window?
 *
 * Only `https:` and only a declared origin — no `file:`, no `data:`, no
 * `about:blank`, no `http:` downgrade. An unparseable URL is a refusal, never
 * a pass-through.
 */
export function isOriginAllowed(allowedOrigins: readonly string[], rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  return allowedOrigins.includes(parsed.origin);
}

function normalizeProvider(raw: unknown): AuthProvider {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) invalid();
  const input = raw as Record<string, unknown>;

  const providerId = input['providerId'];
  if (!isProviderId(providerId)) invalid();

  const displayName = input['displayName'];
  if (typeof displayName !== 'string'
    || displayName.trim() === ''
    || displayName.length > AUTH_LIMITS.maxDisplayNameChars
    || CONTROL_RE.test(displayName)) invalid();

  const loginMode = input['loginMode'];
  if (loginMode !== 'embedded-session' && loginMode !== 'manual-only') invalid();

  const supportsEmbeddedLogin = input['supportsEmbeddedLogin'];
  if (typeof supportsEmbeddedLogin !== 'boolean') invalid();
  // The two fields are redundant on purpose (the task book requires both); a
  // disagreement means the declaration is ambiguous, and ambiguity is refused.
  if ((loginMode === 'embedded-session') !== supportsEmbeddedLogin) invalid();

  const strategy = input['validationStrategy'];
  if (strategy !== 'none' && strategy !== 'cookie-presence-plus-probe') invalid();

  const navigationOrigins = normalizeOrigins(input['allowedNavigationOrigins'], !supportsEmbeddedLogin);
  const cookieOrigins = normalizeOrigins(input['cookieOrigins'], !supportsEmbeddedLogin);

  const loginUrl = input['loginUrl'];
  if (typeof loginUrl !== 'string') invalid();
  if (supportsEmbeddedLogin) {
    if (loginUrl === '' || CONTROL_RE.test(loginUrl)) invalid();
    let parsed: URL;
    try {
      parsed = new URL(loginUrl);
    } catch {
      invalid();
    }
    if (parsed.protocol !== 'https:' || !navigationOrigins.includes(parsed.origin)) invalid();
    if (strategy === 'none' && input['validationUrl'] !== undefined) invalid();
    if (strategy === 'cookie-presence-plus-probe') {
      const validationUrl = input['validationUrl'];
      if (typeof validationUrl !== 'string' || validationUrl === '' || CONTROL_RE.test(validationUrl)) invalid();
      let probe: URL;
      try {
        probe = new URL(validationUrl);
      } catch {
        invalid();
      }
      if (probe.protocol !== 'https:' || !cookieOrigins.includes(probe.origin)) invalid();
      return Object.freeze({
        providerId,
        displayName,
        loginMode,
        loginUrl,
        allowedNavigationOrigins: navigationOrigins,
        cookieOrigins,
        validationStrategy: strategy,
        supportsEmbeddedLogin,
        validationUrl,
      });
    }
  } else {
    // Nothing is ever opened for a manual-only provider, so nothing may be
    // declared that would suggest otherwise.
    if (loginUrl !== '') invalid();
    if (navigationOrigins.length > 0 || cookieOrigins.length > 0) invalid();
    if (strategy !== 'none') invalid();
    if (input['validationUrl'] !== undefined) invalid();
  }

  return Object.freeze({
    providerId,
    displayName,
    loginMode,
    loginUrl,
    allowedNavigationOrigins: navigationOrigins,
    cookieOrigins,
    validationStrategy: strategy,
    supportsEmbeddedLogin,
  });
}

export function createAuthProviderRegistry(
  providers: readonly AuthProvider[],
): AuthProviderRegistry {
  const normalized = providers.map((provider) => normalizeProvider(provider));
  const byId = new Map<string, AuthProvider>();
  for (const provider of normalized) {
    // Two providers sharing one id would share one Session Partition — that is
    // exactly the cross-account contamination this registry exists to prevent.
    if (byId.has(provider.providerId)) invalid();
    byId.set(provider.providerId, provider);
  }
  const all = Object.freeze([...byId.values()]);
  const embeddable = Object.freeze(all.filter((provider) => provider.supportsEmbeddedLogin));

  return {
    list: () => all,
    listEmbeddable: () => embeddable,
    get: (providerId: string) => byId.get(providerId) ?? null,
  };
}

/**
 * The Session Partition of one provider.
 *
 * The id shape is re-checked here (not just at registration): the partition
 * name ends up in a filesystem path inside Electron's user data directory, so
 * an unvalidated id must never reach it.
 */
export function partitionFor(providerId: string): string {
  if (!isProviderId(providerId)) invalid();
  return `${AUTH_PARTITION_PREFIX}${providerId}`;
}

/**
 * A3 出厂注册表：**空**。
 *
 * 接入一个真实站点需要三件事同时成立——业主确认、逐站实测通过、官方条款允许
 * 嵌入式登录——本阶段三者都还没有发生。在那之前这里必须保持为空：
 * 「暂未接入任何网站」是诚实状态，登记一个未验证的站点才是虚报。
 */
export const AUTH_PROVIDERS: readonly AuthProvider[] = Object.freeze([]);
