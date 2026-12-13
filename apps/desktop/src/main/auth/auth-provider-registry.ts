/**
 * A3 · Auth Provider Registry（D-346 / D-348）——「这个站有没有**已经实现并验证过**的认证方式」。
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
 * D-348 起登记三个真实网站。每一项来源都来自**当场实测**（Electron 45 隔离 Session
 * 里真开登录页、记录 `will-navigate` / `will-redirect` / `will-frame-navigate` 与
 * 子资源来源），不是从文档抄的；逐项依据见 `docs/DECISIONS.md` D-348。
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
 * D-348 出厂注册表：Vimeo / Bilibili / YouTube。
 *
 * 每一项都是实测结论（Electron 45.2.2，隔离 Session，无 preload）：
 *   - `allowedNavigationOrigins` 只放登录页**真的会导航到**的来源。登录页里的
 *     验证码 / 风控 iframe 也属于这一类：Vimeo 的 hCaptcha、Bilibili 的风控 iframe
 *     不放行就会被 `will-frame-navigate` 拦掉，登录走不完。
 *   - `cookieOrigins` 只放**引擎要读**的站点主机；身份提供商（accounts.google.com）
 *     永不导出。
 *   - `validationStrategy: 'none'`：三个站都没有「未登录必返 401/403、已登录返 2xx」
 *     的普通页面（实测见 D-348），按状态码探测只会造出假的 `verified` / `expired`。
 *     登录是否真的生效，由下载时引擎自己的报错如实反映。
 *
 * YouTube 的完整登录（密码 / 两步验证）只有用真实账号才能验证；若 Google 在后续
 * 步骤拒绝嵌入式窗口，手动导入 Cookie 仍然可用，能力不因此被关掉。
 */
export const AUTH_PROVIDERS: readonly AuthProvider[] = Object.freeze([
  {
    providerId: 'vimeo',
    displayName: 'Vimeo',
    loginMode: 'embedded-session',
    loginUrl: 'https://vimeo.com/log_in',
    allowedNavigationOrigins: ['https://vimeo.com', 'https://newassets.hcaptcha.com'],
    cookieOrigins: ['https://vimeo.com', 'https://www.vimeo.com', 'https://player.vimeo.com'],
    validationStrategy: 'none',
    supportsEmbeddedLogin: true,
  },
  {
    providerId: 'bilibili',
    displayName: 'Bilibili',
    loginMode: 'embedded-session',
    loginUrl: 'https://passport.bilibili.com/login',
    allowedNavigationOrigins: [
      // D-351: the QR flow finishes with a cross-domain hop to
      // `https://passport.biligame.com/x/passport-login/web/crossDomain?ticket=…&gourl=…`
      // (the page reads it from the poll response's `data.url`). Without this
      // origin `will-navigate` refused it and the page sat on "已登录,跳转中…"
      // forever — while the cookies had already been set by the poll's
      // Set-Cookie header, which is why REOPENING the window looked successful.
      // Navigation only: `cookieOrigins` below deliberately does NOT include it.
      'https://passport.biligame.com',
      'https://passport.bilibili.com',
      'https://www.bilibili.com',
      'https://s1.hdslb.com',
    ],
    cookieOrigins: [
      'https://bilibili.com',
      'https://www.bilibili.com',
      'https://passport.bilibili.com',
      'https://api.bilibili.com',
    ],
    validationStrategy: 'none',
    supportsEmbeddedLogin: true,
  },
  {
    providerId: 'youtube',
    displayName: 'YouTube',
    loginMode: 'embedded-session',
    loginUrl: 'https://www.youtube.com/signin',
    allowedNavigationOrigins: [
      'https://www.youtube.com',
      'https://accounts.youtube.com',
      'https://accounts.google.com',
    ],
    cookieOrigins: [
      'https://youtube.com',
      'https://www.youtube.com',
      'https://m.youtube.com',
      'https://music.youtube.com',
    ],
    validationStrategy: 'none',
    supportsEmbeddedLogin: true,
  },
]);
