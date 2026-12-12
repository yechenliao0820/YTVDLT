/**
 * D-346 · A3 Cookie 导出（Electron Session → Netscape）。
 *
 * 断言的是**导出边界**，不是格式细节：
 *   - 只导出 `cookieOrigins` 覆盖得到的 Cookie（身份提供商的 Cookie 永不导出）；
 *   - HttpOnly / Secure / host-only / domain / session / 过期 / 去重逐项正确；
 *   - 写出去的文本**一定能被 A1 的解析器读回来**（否则下一次租约读取会把
 *     健康的 Vault 判成损坏）。
 */
import { describe, expect, it } from 'vitest';
import {
  buildCookieHeader, exportSessionCookies, type SessionCookie,
} from '../../apps/desktop/src/main/auth/cookie-export.js';
import { parseNetscapeCookies, serializeNetscape } from '../../apps/desktop/src/main/auth/cookie-parse.js';

const NOW = 1_800_000_000;
const ORIGINS = ['https://www.demo.example'];

function run(cookies: readonly SessionCookie[], cookieOrigins: readonly string[] = ORIGINS) {
  return exportSessionCookies({ cookies, cookieOrigins, nowEpochSec: NOW });
}

const HOST_ONLY: SessionCookie = {
  name: 'sid', value: 'abc', domain: 'www.demo.example', hostOnly: true, path: '/',
  secure: true, httpOnly: true, session: true,
};
const DOMAIN_COOKIE: SessionCookie = {
  name: 'lang', value: 'zh', domain: '.demo.example', hostOnly: false, path: '/',
  secure: false, httpOnly: false, expirationDate: NOW + 3600,
};

describe('cookie export · Netscape 形状', () => {
  it('writes host-only, domain, HttpOnly, Secure and session fields correctly', () => {
    const result = run([HOST_ONLY, DOMAIN_COOKIE]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const hostOnly = result.cookies.find((cookie) => cookie.name === 'sid');
    const domain = result.cookies.find((cookie) => cookie.name === 'lang');
    expect(hostOnly?.raw).toBe('#HttpOnly_www.demo.example\tFALSE\t/\tTRUE\t0\tsid\tabc');
    expect(domain?.raw).toBe('.demo.example\tTRUE\t/\tFALSE\t1800003600\tlang\tzh');
    expect(result.domains).toEqual(['demo.example', 'www.demo.example']);
    expect(result.stats).toMatchObject({ exported: 2, session: 1, httpOnly: 1, secure: 1 });
  });

  it('keeps a session cookie and drops an expired one', () => {
    const result = run([
      { ...HOST_ONLY },
      { ...DOMAIN_COOKIE, expirationDate: NOW - 1 },
      { name: 'no-expiry', value: 'zh', domain: '.demo.example', hostOnly: false, path: '/' },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cookies.map((cookie) => cookie.name).sort()).toEqual(['no-expiry', 'sid']);
    expect(result.stats.expiredDropped).toBe(1);
  });

  it('round-trips through the A1 parser — what we write can always be read back', () => {
    const result = run([HOST_ONLY, DOMAIN_COOKIE, {
      ...DOMAIN_COOKIE, name: 'big', value: 'x'.repeat(2000),
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const parsed = parseNetscapeCookies(
      new TextEncoder().encode(serializeNetscape(result.cookies)),
      NOW,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.cookies).toHaveLength(result.cookies.length);
    expect(parsed.cookies.map((cookie) => cookie.raw).sort())
      .toEqual(result.cookies.map((cookie) => cookie.raw).sort());
  });
});

describe('cookie export · 来源边界（最重要的一条）', () => {
  it('never exports a cookie that belongs to an identity provider', () => {
    const result = run([
      HOST_ONLY,
      { ...HOST_ONLY, name: 'idp-session', domain: 'idp.example' },
      { ...DOMAIN_COOKIE, name: 'idp-domain', domain: '.idp.example' },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cookies.map((cookie) => cookie.domain)).toEqual(['www.demo.example']);
    expect(result.stats.outsideOriginsDropped).toBe(2);
  });

  it('applies domain-boundary semantics, not substring matching', () => {
    const result = run([
      { ...DOMAIN_COOKIE, name: 'ok', domain: '.demo.example' },
      { ...DOMAIN_COOKIE, name: 'evil', domain: '.notdemo.example' },
      { ...DOMAIN_COOKIE, name: 'sibling', domain: 'other.demo.example' },
    ], ['https://www.demo.example']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // A domain cookie for `.demo.example` reaches `www.demo.example`; a cookie
    // for a sibling host does not, and `notdemo.example` never matches.
    expect(result.cookies.map((cookie) => cookie.name)).toEqual(['ok']);
    expect(result.stats.outsideOriginsDropped).toBe(2);
  });

  it('treats an absent hostOnly flag as host-only (fail-closed, never wider)', () => {
    const result = run([
      HOST_ONLY,
      { name: 'unknown-flag', value: 'v', domain: 'demo.example', path: '/' },
    ], ['https://www.demo.example']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Read as a domain cookie it would cover `www.demo.example`; read as
    // host-only it only covers `demo.example`. Unknown must mean the narrower
    // one, so it never leaves the session.
    expect(result.cookies.map((cookie) => cookie.name)).toEqual(['sid']);
    expect(result.stats.outsideOriginsDropped).toBe(1);
  });

  it('refuses an empty export instead of saving an account with nothing in it', () => {
    expect(run([{ ...HOST_ONLY, domain: 'idp.example' }])).toEqual({
      ok: false, code: 'AUTH_LOGIN_NO_CREDENTIALS',
    });
  });

  it('refuses a registry that declares no usable cookie origin', () => {
    expect(run([HOST_ONLY], [])).toEqual({ ok: false, code: 'AUTH_PROVIDER_INVALID' });
    expect(run([HOST_ONLY], ['http://www.demo.example'])).toEqual({
      ok: false, code: 'AUTH_PROVIDER_INVALID',
    });
  });
});

describe('cookie export · 畸形与去重', () => {
  it('drops cookies whose value could forge a Netscape field or a whole line', () => {
    const result = run([
      HOST_ONLY,
      { ...HOST_ONLY, name: 'tab', value: 'a\tb' },
      { ...HOST_ONLY, name: 'newline', value: 'a\nb' },
      { ...HOST_ONLY, name: '', value: 'x' },
      { ...HOST_ONLY, name: 'bad-domain', domain: 'not a domain' },
      { ...HOST_ONLY, name: 'bad-path', path: 'relative' },
      { ...HOST_ONLY, name: 'bad-expiry', session: false, expirationDate: -5 },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cookies.map((cookie) => cookie.name)).toEqual(['sid']);
    expect(result.stats.malformedDropped).toBe(6);
  });

  it('drops a cookie whose single line would exceed the importer limit', () => {
    const result = run([
      HOST_ONLY,
      { ...HOST_ONLY, name: 'huge', value: 'x'.repeat(17 * 1024) },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cookies.map((cookie) => cookie.name)).toEqual(['sid']);
    expect(result.stats.malformedDropped).toBe(1);
  });

  it('dedupes the same identity deterministically, whatever the input order', () => {
    const older = { ...DOMAIN_COOKIE, value: 'old', expirationDate: NOW + 10 };
    const newer = { ...DOMAIN_COOKIE, value: 'new', expirationDate: NOW + 99 };
    const forward = run([older, newer]);
    const backward = run([newer, older]);
    expect(forward.ok && backward.ok).toBe(true);
    if (!forward.ok || !backward.ok) return;
    expect(forward.cookies).toHaveLength(1);
    expect(backward.cookies).toHaveLength(1);
    expect(forward.cookies[0]?.value).toBe('new');
    expect(backward.cookies[0]?.value).toBe('new');
    expect(forward.stats.duplicatesDropped).toBe(1);
  });

  it('keeps host-only and domain cookies with the same name apart', () => {
    const result = run([
      { ...DOMAIN_COOKIE, name: 'same', domain: 'www.demo.example', hostOnly: true },
      { ...DOMAIN_COOKIE, name: 'same', domain: '.demo.example', hostOnly: false },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cookies).toHaveLength(2);
    expect(result.stats.duplicatesDropped).toBe(0);
  });
});

describe('cookie export · 探测请求头', () => {
  it('sends only cookies that a browser would send to that URL', () => {
    const result = run([
      HOST_ONLY,
      DOMAIN_COOKIE,
      { ...DOMAIN_COOKIE, name: 'other-host', domain: 'other.demo.example', hostOnly: true },
      { ...DOMAIN_COOKIE, name: 'deep', path: '/account' },
      { ...DOMAIN_COOKIE, name: 'insecure', secure: true },
    ], ['https://www.demo.example', 'https://other.demo.example']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const header = buildCookieHeader(result.cookies, 'https://www.demo.example/account/me');
    expect(header).toContain('sid=abc');
    expect(header).toContain('lang=zh');
    expect(header).toContain('deep=');
    // Exported (it belongs to a declared origin) but NOT sent to this host.
    expect(result.cookies.map((cookie) => cookie.name)).toContain('other-host');
    expect(header).not.toContain('other-host');
    // The probe URL is https, so Secure cookies are fine; over http they are not.
    expect(buildCookieHeader(result.cookies, 'http://www.demo.example/')).not.toContain('insecure');
  });

  it('skips a value that cannot be represented in a header', () => {
    const result = run([{ ...HOST_ONLY, name: 'semi', value: 'a;b' }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(buildCookieHeader(result.cookies, 'https://www.demo.example/')).toBe('');
  });

  it('returns nothing for an unparseable probe URL', () => {
    const result = run([HOST_ONLY]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(buildCookieHeader(result.cookies, 'not a url')).toBe('');
  });
});
