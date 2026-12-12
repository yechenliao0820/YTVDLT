/**
 * A3 · Electron Session Cookie → Netscape 导出（D-346）。
 *
 * 纯函数，零 I/O、零 electron：输入是 `session.cookies.get()` 的**窄切片**，
 * 输出是可以直接进 Vault 的 `ParsedCookie[]`（与 A1 导入、A2 租约同一种结构，
 * 因此导出的东西一定读得回来）。
 *
 * 四条硬规则：
 *   1. **只导出 Provider 明确登记的 `cookieOrigins`**：一个 Cookie 只有在
 *      「它本来就会被发给某个已登记来源」时才导出（`cookieAppliesToHost`，
 *      与 A2 租约同一套域边界语义）。登录页跳转过的身份提供商域名因此
 *      不可能被顺手导出。
 *   2. **HttpOnly 用 `#HttpOnly_` 前缀、Secure / host-only / domain / session
 *      逐字段还原**：`hostOnly` 只认 Electron 的 `hostOnly` 字段，绝不靠
 *      `domain` 字符串有没有前导点去猜（Electron 会把 domain 归一化成前置点）。
 *   3. **写出去的文件必须能被 A1 的解析器读回来**：单行字节、行数、记录数、
 *      总字节数一律受 `AUTH_LIMITS` 约束，超限的 Cookie 丢弃或整批拒绝——
 *      否则一次导出就会让 `readProfileCookies()` 判成 Vault 损坏。
 *   4. **控制字符（含 TAB）一律丢弃**：值里的 TAB / 换行会在 Netscape 文件里
 *      伪造字段甚至伪造整行，畸形 Cookie 宁可丢弃并计数，绝不写盘。
 */
import { AUTH_LIMITS, type AuthCode } from './auth-constants.js';
import {
  cookieAppliesToHost, isCookieDomainShape, serializeNetscape, type ParsedCookie,
} from './cookie-parse.js';
import { originHost } from './auth-provider-registry.js';

/**
 * Electron 45 `Cookie` 的窄切片（`CookiesGetFilter` / `Cookie` 的实际字段以
 * `node_modules/electron/electron.d.ts` 为准：只有 `name` / `value` / `sameSite`
 * 必填，其余可选——所以这里除了 name / value 全部按「可能缺席」处理）。
 */
export interface SessionCookie {
  readonly name: string;
  readonly value: string;
  readonly domain?: string;
  readonly hostOnly?: boolean;
  readonly path?: string;
  readonly secure?: boolean;
  readonly httpOnly?: boolean;
  readonly session?: boolean;
  readonly expirationDate?: number;
}

export interface CookieExportStats {
  readonly exported: number;
  readonly expiredDropped: number;
  readonly malformedDropped: number;
  readonly outsideOriginsDropped: number;
  readonly duplicatesDropped: number;
  readonly session: number;
  readonly httpOnly: number;
  readonly secure: number;
}

export type CookieExportResult =
  | {
    readonly ok: true;
    readonly cookies: readonly ParsedCookie[];
    readonly domains: readonly string[];
    readonly stats: CookieExportStats;
  }
  | { readonly ok: false; readonly code: AuthCode };

/** Tab included on purpose: a tab in a value would forge a Netscape field. */
const UNSAFE_RE = /[\u0000-\u001F\u007F]/;
const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Stable order so the result never depends on Electron's enumeration order. */
function sortKey(cookie: ParsedCookie): string {
  return `${cookie.domain}\u0000${cookie.path}\u0000${cookie.name}\u0000${cookie.hostOnly ? '0' : '1'}`;
}

function toCandidate(cookie: SessionCookie, nowEpochSec: number): ParsedCookie | 'expired' | null {
  if (typeof cookie.name !== 'string' || cookie.name === '' || UNSAFE_RE.test(cookie.name)) return null;
  if (typeof cookie.value !== 'string' || UNSAFE_RE.test(cookie.value)) return null;
  if (typeof cookie.domain !== 'string') return null;
  const domain = cookie.domain.replace(/^\.+/, '').toLowerCase();
  if (!isCookieDomainShape(domain)) return null;

  const path = cookie.path === undefined ? '/' : cookie.path;
  if (typeof path !== 'string' || !path.startsWith('/') || UNSAFE_RE.test(path)) return null;

  let expiration = 0;
  if (cookie.session !== true && cookie.expirationDate !== undefined) {
    const raw = cookie.expirationDate;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
    expiration = Math.floor(raw);
    if (expiration <= nowEpochSec) return 'expired';
  }

  // Electron normalizes `domain` with a leading dot, so ONLY `hostOnly` tells
  // the two apart. An absent flag is treated as host-only: that narrows what we
  // export (fail-closed), it can never widen it.
  const hostOnly = cookie.hostOnly !== false;
  const secure = cookie.secure === true;
  const httpOnly = cookie.httpOnly === true;

  const raw = [
    // The `#HttpOnly_` prefix attaches to the domain field with NO separator —
    // that is the Netscape convention the importer parses back.
    `${httpOnly ? '#HttpOnly_' : ''}${hostOnly ? domain : `.${domain}`}`,
    hostOnly ? 'FALSE' : 'TRUE',
    path,
    secure ? 'TRUE' : 'FALSE',
    String(expiration),
    cookie.name,
    cookie.value,
  ].join('\t');
  if (byteLength(raw) > AUTH_LIMITS.maxLineBytes) return null;

  return { domain, hostOnly, path, secure, expiration, name: cookie.name, value: cookie.value, httpOnly, raw };
}

export function exportSessionCookies(input: {
  readonly cookies: readonly SessionCookie[];
  readonly cookieOrigins: readonly string[];
  readonly nowEpochSec: number;
}): CookieExportResult {
  const hosts: string[] = [];
  for (const origin of input.cookieOrigins) {
    const host = originHost(origin);
    if (host === null) return { ok: false, code: 'AUTH_PROVIDER_INVALID' };
    hosts.push(host);
  }
  if (hosts.length === 0) return { ok: false, code: 'AUTH_PROVIDER_INVALID' };

  let expiredDropped = 0;
  let malformedDropped = 0;
  let outsideOriginsDropped = 0;
  const accepted: ParsedCookie[] = [];

  for (const cookie of input.cookies) {
    const candidate = toCandidate(cookie, input.nowEpochSec);
    if (candidate === null) { malformedDropped += 1; continue; }
    if (candidate === 'expired') { expiredDropped += 1; continue; }
    // The one filter that matters: a cookie leaves the session only if it would
    // be sent to a declared cookie origin anyway.
    if (!hosts.some((host) => cookieAppliesToHost(candidate, host))) { outsideOriginsDropped += 1; continue; }
    if (accepted.length >= AUTH_LIMITS.maxCookieRecords) return { ok: false, code: 'AUTH_TOO_MANY_COOKIES' };
    accepted.push(candidate);
  }

  // Dedupe on the full identity (domain + host-only + path + name). Sorting
  // first makes "keep the last one" independent of Electron's enumeration
  // order: the survivor is the one with the later expiry, then the greater
  // value — never a coin flip.
  const sorted = [...accepted].sort((a, b) => {
    const byKey = compare(sortKey(a), sortKey(b));
    if (byKey !== 0) return byKey;
    if (a.expiration !== b.expiration) return a.expiration - b.expiration;
    return compare(a.value, b.value);
  });
  const unique = new Map<string, ParsedCookie>();
  let duplicatesDropped = 0;
  for (const cookie of sorted) {
    const key = sortKey(cookie);
    if (unique.has(key)) duplicatesDropped += 1;
    unique.set(key, cookie);
  }

  const cookies = [...unique.values()].sort((a, b) => compare(sortKey(a), sortKey(b)));
  if (cookies.length === 0) return { ok: false, code: 'AUTH_LOGIN_NO_CREDENTIALS' };

  // The vault text must stay inside the importer's own ceilings, otherwise the
  // next lease read would call a healthy vault corrupt.
  if (byteLength(serializeNetscape(cookies)) > AUTH_LIMITS.maxFileBytes) {
    return { ok: false, code: 'AUTH_FILE_TOO_LARGE' };
  }

  return {
    ok: true,
    cookies,
    domains: [...new Set(cookies.map((cookie) => cookie.domain))].sort(),
    stats: {
      exported: cookies.length,
      expiredDropped,
      malformedDropped,
      outsideOriginsDropped,
      duplicatesDropped,
      session: cookies.filter((cookie) => cookie.expiration === 0).length,
      httpOnly: cookies.filter((cookie) => cookie.httpOnly).length,
      secure: cookies.filter((cookie) => cookie.secure).length,
    },
  };
}

function pathMatches(cookiePath: string, requestPath: string): boolean {
  if (cookiePath === requestPath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || requestPath.charAt(cookiePath.length) === '/';
}

/**
 * The `Cookie` request header for one probe URL, built from the exported set.
 *
 * Same host / path / Secure scoping a browser would apply, so a probe can never
 * carry a cookie to a host it does not belong to. Values holding `;` cannot be
 * represented in a header and are skipped rather than smuggled through.
 */
export function buildCookieHeader(cookies: readonly ParsedCookie[], rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return '';
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const secure = parsed.protocol === 'https:';
  return cookies
    .filter((cookie) => (secure || !cookie.secure)
      && cookieAppliesToHost(cookie, host)
      && pathMatches(cookie.path, parsed.pathname)
      && !cookie.name.includes(';')
      && !cookie.value.includes(';'))
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join('; ');
}
