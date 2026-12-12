/**
 * A2 · Cookie Resolver（D-343）——「这个 URL 该用哪份凭据」的唯一实现。
 *
 * 预检链路与入队链路都调用这里，所以「预检用 A 账号、下载用 B 账号」在结构上
 * 就不可能发生；下载期**不再解析**（`TaskQueue` 只按入队写下的 `record.auth`
 * 签发租约）。
 *
 * 三条硬规则：
 *   1. **域边界匹配**，不是子串包含：`example.com` 绝不匹配 `notexample.com`。
 *   2. **最具体优先**：精确命中（host === domain）优先于子域命中，同级取最长
 *      域名；仍并列时按 profileId 升序，保证结果确定、可复现。
 *   3. **匹配到就绑定，绝不回落**：有 Profile 命中时 Legacy 一律不参与；
 *      显式指定的 Profile 不存在或管不到这个 URL，直接报错，不换账号。
 *
 * 凭据存储读不出来（损坏 / 未知 schema）同样是**拒绝**，不是「当作没有 Profile」：
 * 悄悄退化成匿名或 Legacy，正是业主确认要禁止的行为。
 */
import type { AuthCode, AuthValidationStatus } from './auth-constants.js';
import { domainAuthorizesHost } from './cookie-parse.js';

/**
 * Domain-boundary test. `example.com` authorizes `example.com` and
 * `www.example.com` — never `notexample.com` and never `com`.
 *
 * The single implementation lives in `cookie-parse.ts` (it owns the Netscape
 * domain semantics) and is re-exported here because both the resolver and the
 * lease filter must apply exactly the same rule.
 */
export { domainAuthorizesHost };

export interface ResolverProfile {
  readonly profileId: string;
  readonly providerId: string;
  readonly cookieDomains: readonly string[];
  readonly validationStatus: AuthValidationStatus;
}

export type ProfileListResult =
  | { readonly ok: true; readonly value: readonly ResolverProfile[] }
  | { readonly ok: false; readonly code: AuthCode };

/** Where the credentials for one URL come from. Always visible to the caller. */
export type AuthSource = 'profile' | 'legacy-config' | 'none';

export interface CookieResolution {
  readonly source: AuthSource;
  /** Normalized host of the download URL; `''` when it could not be parsed. */
  readonly host: string;
  readonly profileId: string | null;
  readonly providerId: string | null;
  /** The profile domains that actually authorize this host (profile source only). */
  readonly authorizedDomains: readonly string[];
}

export type ResolveResult =
  | { readonly ok: true; readonly value: CookieResolution }
  | { readonly ok: false; readonly code: AuthCode };

export interface CookieResolver {
  /**
   * `explicitProfileId` is an ALREADY CHOSEN binding (never a hint): the
   * profile must exist and must authorize this URL, otherwise the call is
   * refused instead of falling back to another account.
   */
  resolve(url: string, explicitProfileId?: string): Promise<ResolveResult>;
}

/**
 * Host of an http(s) URL, normalized for comparison: lower-case, no trailing
 * dot, IDN already in punycode (WHATWG `URL` does that). `''` for anything that
 * is not a parseable http(s) URL — the caller then runs without credentials,
 * which is what an unusable link deserves.
 */
export function normalizeHost(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  const host = parsed.hostname.toLowerCase();
  // A trailing dot is the same name; `URL` keeps it, cookie files rarely carry it.
  return host.endsWith('.') ? host.slice(0, -1) : host;
}

/** Exact match outranks every subdomain match; longer domain outranks shorter. */
function specificity(domain: string, host: string): number {
  return domain === host ? 1_000_000 + domain.length : domain.length;
}

export function createCookieResolver(deps: {
  readonly listProfiles: () => Promise<ProfileListResult>;
  /** Live `network.cookiesFile`; `null` / `''` means "not configured". */
  readonly legacyCookiesFile: () => string | null;
}): CookieResolver {
  const anonymous = (host: string): CookieResolution => ({
    source: 'none', host, profileId: null, providerId: null, authorizedDomains: [],
  });

  return {
    async resolve(url, explicitProfileId) {
      const host = normalizeHost(url);
      const listed = await deps.listProfiles();
      // A store we cannot read is a REFUSAL: pretending "no profiles exist"
      // would silently turn a bound account into an anonymous download.
      if (!listed.ok) return { ok: false, code: listed.code };

      if (explicitProfileId !== undefined) {
        const profile = listed.value.find((entry) => entry.profileId === explicitProfileId);
        if (profile === undefined) return { ok: false, code: 'AUTH_PROFILE_NOT_FOUND' };
        const authorized = profile.cookieDomains.filter((domain) => domainAuthorizesHost(domain, host));
        if (authorized.length === 0) return { ok: false, code: 'AUTH_DOMAIN_NOT_ALLOWED' };
        return {
          ok: true,
          value: {
            source: 'profile', host,
            profileId: profile.profileId, providerId: profile.providerId,
            authorizedDomains: [...authorized].sort(),
          },
        };
      }

      if (host === '') return { ok: true, value: anonymous(host) };

      let best: { profile: ResolverProfile; domains: string[]; score: number } | null = null;
      for (const profile of listed.value) {
        const domains = profile.cookieDomains.filter((domain) => domainAuthorizesHost(domain, host));
        if (domains.length === 0) continue;
        const score = Math.max(...domains.map((domain) => specificity(domain, host)));
        if (best === null
          || score > best.score
          || (score === best.score && profile.profileId < best.profile.profileId)) {
          best = { profile, domains, score };
        }
      }
      if (best !== null) {
        return {
          ok: true,
          value: {
            source: 'profile', host,
            profileId: best.profile.profileId, providerId: best.profile.providerId,
            authorizedDomains: [...best.domains].sort(),
          },
        };
      }

      const legacy = deps.legacyCookiesFile();
      if (typeof legacy === 'string' && legacy.trim() !== '') {
        return {
          ok: true,
          value: {
            source: 'legacy-config', host,
            profileId: null, providerId: null, authorizedDomains: [],
          },
        };
      }
      return { ok: true, value: anonymous(host) };
    },
  };
}
