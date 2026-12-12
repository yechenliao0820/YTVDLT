/**
 * A1 · Netscape / Mozilla `cookies.txt` 解析（纯函数，零 I/O、零 electron）。
 *
 * 上限一律按**字节**判定，不按 JS 字符数：CJK 标题一个字符占 3 个 UTF-8 字节，
 * 按 `string.length` 设限会低估最多 3 倍（D-133 的同一条教训）。
 *
 * 畸形数据整批拒绝，不做「尽力解析」——一个坏字段足以让后续的域名授权判断失真。
 */
import { AUTH_LIMITS, type AuthCode } from './auth-constants.js';
import { isPublicSuffix } from '@ytvdlt/core';

export interface ParsedCookie {
  /** 归一化域名：小写、无前导点。 */
  readonly domain: string;
  /** Netscape 域字段无前导点 = host-only；有前导点 = domain cookie（含子域）。 */
  readonly hostOnly: boolean;
  readonly path: string;
  readonly secure: boolean;
  /** 到期秒（Unix epoch）；0 = session cookie。 */
  readonly expiration: number;
  readonly name: string;
  readonly value: string;
  readonly httpOnly: boolean;
  /** 逐字保留的原始行（已去 BOM 与行尾 CR），写回时原样输出，避免有损再序列化。 */
  readonly raw: string;
}

export interface CookieParseStats {
  /** 成功解析出的记录数（不含被丢弃的过期项）。 */
  readonly parsed: number;
  readonly expiredDropped: number;
  readonly session: number;
  readonly httpOnly: number;
  readonly secure: number;
}

export type CookieParseResult =
  | {
    ok: true;
    readonly cookies: readonly ParsedCookie[];
    readonly domains: readonly string[];
    readonly stats: CookieParseStats;
  }
  | { ok: false; readonly code: AuthCode };

const HTTP_ONLY_PREFIX = '#HttpOnly_';
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;
const CONTROL_RE = /[\u0000-\u0008\u000A-\u001F\u007F]/;
const DIGITS_RE = /^\d{1,20}$/;
const BOM = [0xef, 0xbb, 0xbf];

function failure(code: AuthCode): CookieParseResult {
  return { ok: false, code };
}

function readBool(field: string): boolean | null {
  const upper = field.toUpperCase();
  if (upper === 'TRUE') return true;
  if (upper === 'FALSE') return false;
  return null;
}

/**
 * The single domain-shape rule (normalized: lower-case, no leading dot).
 *
 * A3's cookie export must apply exactly the same shape as the importer,
 * otherwise a value we wrote could fail to parse when the lease reads it back.
 */
export function isCookieDomainShape(bare: string): boolean {
  return bare !== '' && bare.length <= 253 && DOMAIN_RE.test(bare);
}

/** 按 0x0A 切分原始字节；文件以换行结尾时不多算一条空行。 */
function splitPhysicalLines(bytes: Uint8Array): Uint8Array[] {
  const lines: Uint8Array[] = [];
  let start = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== 0x0a) continue;
    lines.push(bytes.subarray(start, index));
    start = index + 1;
  }
  if (start < bytes.length) lines.push(bytes.subarray(start));
  return lines;
}

function stripBom(line: Uint8Array, isFirst: boolean): Uint8Array {
  if (!isFirst || line.length < 3) return line;
  if (line[0] !== BOM[0] || line[1] !== BOM[1] || line[2] !== BOM[2]) return line;
  return line.subarray(3);
}

function parseLine(text: string): ParsedCookie | 'comment' | 'blank' | null {
  // 只含空白的行按空行处理：真实导出器偶尔会留尾随空格，不该让整份文件被拒。
  if (text.trim() === '') return 'blank';
  let httpOnly = false;
  let body = text;
  if (text.startsWith('#')) {
    if (!text.startsWith(HTTP_ONLY_PREFIX)) return 'comment';
    httpOnly = true;
    body = text.slice(HTTP_ONLY_PREFIX.length);
  }
  const fields = body.split('\t');
  if (fields.length !== 7) return null;

  const domainField = fields[0] ?? '';
  const hostOnly = !domainField.startsWith('.');
  const bare = (hostOnly ? domainField : domainField.slice(1)).toLowerCase();
  if (!isCookieDomainShape(bare)) return null;

  if (readBool(fields[1] ?? '') === null) return null;

  const path = fields[2] ?? '';
  if (!path.startsWith('/') || CONTROL_RE.test(path)) return null;

  const secure = readBool(fields[3] ?? '');
  if (secure === null) return null;

  const expirationField = fields[4] ?? '';
  if (!DIGITS_RE.test(expirationField)) return null;
  const expiration = Number(expirationField);
  if (!Number.isSafeInteger(expiration)) return null;

  const name = fields[5] ?? '';
  const value = fields[6] ?? '';
  if (name === '' || CONTROL_RE.test(name) || CONTROL_RE.test(value)) return null;

  return { domain: bare, hostOnly, path, secure, expiration, name, value, httpOnly, raw: text };
}

/**
 * 解析整份文件。`nowEpochSec` 注入，测试可确定性驱动过期判定。
 *
 * 顺序即优先级：大小 → 行数 → 单行字节 → 编码 → 记录数 → 字段形状。
 * 过期 Cookie 在此丢弃并计数（Session Cookie 的到期字段为 0，保留）。
 */
export function parseNetscapeCookies(bytes: Uint8Array, nowEpochSec: number): CookieParseResult {
  if (bytes.byteLength > AUTH_LIMITS.maxFileBytes) return failure('AUTH_FILE_TOO_LARGE');

  const lines = splitPhysicalLines(bytes);
  if (lines.length > AUTH_LIMITS.maxPhysicalLines) return failure('AUTH_TOO_MANY_LINES');

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const cookies: ParsedCookie[] = [];
  let parsed = 0;
  let expiredDropped = 0;
  let session = 0;
  let httpOnly = 0;
  let secure = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = stripBom(lines[index] as Uint8Array, index === 0);
    if (line.byteLength > AUTH_LIMITS.maxLineBytes) return failure('AUTH_LINE_TOO_LONG');
    let text: string;
    try {
      text = decoder.decode(line);
    } catch {
      return failure('AUTH_ENCODING_ERROR');
    }
    if (text.endsWith('\r')) text = text.slice(0, -1);

    const record = parseLine(text);
    if (record === 'blank' || record === 'comment') continue;
    if (record === null) return failure('AUTH_MALFORMED');

    parsed += 1;
    if (parsed > AUTH_LIMITS.maxCookieRecords) return failure('AUTH_TOO_MANY_COOKIES');

    if (record.expiration !== 0 && record.expiration <= nowEpochSec) {
      expiredDropped += 1;
      continue;
    }
    if (record.expiration === 0) session += 1;
    if (record.httpOnly) httpOnly += 1;
    if (record.secure) secure += 1;
    cookies.push(record);
  }

  if (cookies.length === 0) return failure('AUTH_EMPTY');

  const domains = [...new Set(cookies.map((cookie) => cookie.domain))].sort();
  return { ok: true, cookies, domains, stats: { parsed, expiredDropped, session, httpOnly, secure } };
}

/**
 * 按**精确域名**筛选——导入期不做任何后缀匹配。
 *
 * `.example.com` 归一化后是 `example.com`，与 `notexample.com` 是两个不同键，
 * 所以「一个网站的 Cookie 被带到别的域名」在这一层就不可能发生。
 */
export function filterByDomains(
  cookies: readonly ParsedCookie[],
  domains: readonly string[],
): readonly ParsedCookie[] {
  const allowed = new Set(domains);
  return cookies.filter((cookie) => allowed.has(cookie.domain));
}

/** Vault 里保存的明文形态：yt-dlp 的 `--cookies` 直接消费。 */
export function serializeNetscape(cookies: readonly ParsedCookie[]): string {
  const lines = [
    '# Netscape HTTP Cookie File',
    '# Imported by YTVDLT — manage profiles in Settings instead of editing this file.',
    ...cookies.map((cookie) => cookie.raw),
  ];
  return `${lines.join('\n')}\n`;
}

/**
 * A2 · does `domain` authorize `host`? Domain-boundary semantics, never a
 * substring test: `example.com` must not match `notexample.com`.
 *
 * Both sides must already be normalized (lower-case, no leading / trailing
 * dot). Two floor rules keep one site's cookies from reaching another's:
 *
 *   1. **single-label domains never authorize anything** — `com` would
 *      otherwise cover EVERY site under it. (A cookie file may legitimately
 *      carry `.com`; it simply never authorizes anything.)
 *   2. **public suffixes never authorize anything** (D-349) — `co.uk`,
 *      `com.cn` and `github.io` all have two or more labels, so rule 1 never
 *      caught them, yet parties register independently beneath them. The list
 *      itself lives in `@ytvdlt/core` (`isPublicSuffix`); this module is
 *      user-supplied input's first consumer, and the resolver + task lease both
 *      funnel through here, so the three boundaries share one predicate.
 */
export function domainAuthorizesHost(domain: string, host: string): boolean {
  if (domain === '' || host === '') return false;
  if (isPublicSuffix(domain)) return false;
  if (host === domain) return true;
  return domain.includes('.') && host.endsWith(`.${domain}`);
}

/**
 * A2 · does this cookie apply to `host`?
 *
 * A host-only cookie (Netscape domain field WITHOUT a leading dot) only ever
 * applies to its exact host; a domain cookie also covers subdomains — subject
 * to the same floors as `domainAuthorizesHost`, including D-349's public-suffix
 * rejection: a cookie whose domain IS a public suffix applies nowhere, not even
 * to that literal name (nothing legitimate can be served from `co.uk` itself).
 */
export function cookieAppliesToHost(cookie: ParsedCookie, host: string): boolean {
  if (isPublicSuffix(cookie.domain)) return false;
  if (host === cookie.domain) return true;
  return !cookie.hostOnly && domainAuthorizesHost(cookie.domain, host);
}

/** A2 · the per-task working copy only ever carries cookies that reach `host`. */
export function filterByHost(
  cookies: readonly ParsedCookie[],
  host: string,
): readonly ParsedCookie[] {
  return cookies.filter((cookie) => cookieAppliesToHost(cookie, host));
}

/**
 * D-348 · does this cookie belong to the SAME SITE as `host`?
 *
 * The working copy is a jar handed to yt-dlp, not a request we send ourselves:
 * the jar applies RFC scoping per request, so a cookie only ever reaches its own
 * domain. What the filter has to guarantee is therefore "no cookie of ANOTHER
 * site travels with this task" — and a host-only cookie on the parent domain
 * (`vimeo.com` for a `player.vimeo.com` link) or on a child host
 * (`api.bilibili.com` for a `www.bilibili.com` link) is the same site, not
 * another one. Both directions reuse the existing boundary rule, so
 * `example.com` still never reaches `notexample.com`, and sibling hosts
 * (`www` vs `api`) still do not borrow each other's host-only cookies.
 */
export function cookieBelongsToSite(cookie: ParsedCookie, host: string): boolean {
  if (cookieAppliesToHost(cookie, host)) return true;
  return domainAuthorizesHost(cookie.domain, host) || domainAuthorizesHost(host, cookie.domain);
}

/** D-348 · the per-task working copy carries this site's cookies, not only this host's. */
export function filterBySite(
  cookies: readonly ParsedCookie[],
  host: string,
): readonly ParsedCookie[] {
  return cookies.filter((cookie) => cookieBelongsToSite(cookie, host));
}
