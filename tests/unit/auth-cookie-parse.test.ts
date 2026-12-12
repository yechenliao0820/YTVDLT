/**
 * D-342 · A1 Netscape cookie 解析。
 *
 * 断言的是「拒绝面」而不是happy path：畸形数据必须整批拒绝，上限必须按**字节**
 * 判定，过期 Cookie 丢弃并计数，Session / HttpOnly / Secure / host-only 语义不能丢。
 * 全部使用虚构 Cookie，不含任何真实凭据。
 */
import { describe, expect, it } from 'vitest';
import { AUTH_LIMITS } from '../../apps/desktop/src/main/auth/auth-constants.js';
import {
  filterByDomains, parseNetscapeCookies, serializeNetscape,
} from '../../apps/desktop/src/main/auth/cookie-parse.js';

const NOW = 1_800_000_000; // 秒；测试固定时钟，避免过期判定随时间漂移。

function line(
  domain: string,
  name: string,
  value: string,
  options: {
    flag?: 'TRUE' | 'FALSE';
    path?: string;
    secure?: 'TRUE' | 'FALSE';
    expiration?: number;
    httpOnly?: boolean;
  } = {},
): string {
  const domainField = options.httpOnly === true ? `#HttpOnly_${domain}` : domain;
  return [
    domainField,
    options.flag ?? 'FALSE',
    options.path ?? '/',
    options.secure ?? 'FALSE',
    String(options.expiration ?? 0),
    name,
    value,
  ].join('\t');
}

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function parse(text: string) {
  return parseNetscapeCookies(bytes(text), NOW);
}

describe('auth cookie parse · 合法输入', () => {
  it('parses a well-formed file and reports domains + stats', () => {
    const result = parse([
      '# Netscape HTTP Cookie File',
      line('example.com', 'sid', 'abc', { expiration: NOW + 3600 }),
      line('.example.com', 'pref', 'dark', { flag: 'TRUE', expiration: NOW + 3600 }),
      '',
    ].join('\n'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.domains).toEqual(['example.com']);
    expect(result.cookies).toHaveLength(2);
    expect(result.stats.parsed).toBe(2);
    // 域字段无前导点 = host-only；有前导点 = domain cookie。
    expect(result.cookies[0]?.hostOnly).toBe(true);
    expect(result.cookies[1]?.hostOnly).toBe(false);
  });

  it('keeps HttpOnly, Secure and session cookies', () => {
    const result = parse([
      line('example.com', 'h', '1', { httpOnly: true, expiration: NOW + 60 }),
      line('example.com', 's', '2', { secure: 'TRUE', expiration: NOW + 60 }),
      line('example.com', 'sess', '3', { expiration: 0 }),
    ].join('\n'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cookies[0]?.httpOnly).toBe(true);
    expect(result.cookies[0]?.raw.startsWith('#HttpOnly_')).toBe(true);
    expect(result.cookies[1]?.secure).toBe(true);
    expect(result.cookies[2]?.expiration).toBe(0);
    expect(result.stats).toMatchObject({ session: 1, httpOnly: 1, secure: 1 });
  });

  it('drops expired cookies and counts them', () => {
    const result = parse([
      line('example.com', 'old', '1', { expiration: NOW - 1 }),
      line('example.com', 'edge', '2', { expiration: NOW }),
      line('example.com', 'fresh', '3', { expiration: NOW + 1 }),
    ].join('\n'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cookies.map((cookie) => cookie.name)).toEqual(['fresh']);
    expect(result.stats.expiredDropped).toBe(2);
  });

  it('strips a UTF-8 BOM and tolerates CRLF', () => {
    const result = parseNetscapeCookies(
      bytes(`\uFEFF${line('example.com', 'a', '1', { expiration: NOW + 60 })}\r\n`),
      NOW,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cookies[0]?.name).toBe('a');
  });

  it('keeps example.com and notexample.com apart', () => {
    const result = parse([
      line('example.com', 'a', '1', { expiration: NOW + 60 }),
      line('notexample.com', 'b', '2', { expiration: NOW + 60 }),
    ].join('\n'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.domains).toEqual(['example.com', 'notexample.com']);
    expect(filterByDomains(result.cookies, ['example.com']).map((c) => c.name)).toEqual(['a']);
  });

  it('round-trips through serializeNetscape', () => {
    const first = parse([
      line('example.com', 'a', '1', { expiration: NOW + 60, httpOnly: true }),
      line('.example.com', 'b', '2', { expiration: NOW + 60, secure: 'TRUE' }),
    ].join('\n'));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = parse(serializeNetscape(first.cookies));
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.cookies.map((c) => c.raw)).toEqual(first.cookies.map((c) => c.raw));
  });
});

describe('auth cookie parse · 拒绝面', () => {
  it('rejects an empty file', () => {
    expect(parse('')).toEqual({ ok: false, code: 'AUTH_EMPTY' });
  });

  it('rejects a comment-only file', () => {
    expect(parse('# Netscape HTTP Cookie File\n# nothing here\n')).toEqual({
      ok: false, code: 'AUTH_EMPTY',
    });
  });

  it('rejects a file whose every cookie is expired', () => {
    expect(parse(line('example.com', 'a', '1', { expiration: NOW - 10 }))).toEqual({
      ok: false, code: 'AUTH_EMPTY',
    });
  });

  it('rejects the wrong field count', () => {
    expect(parse('example.com\tFALSE\t/\tFALSE\t0\tonly-five')).toEqual({
      ok: false, code: 'AUTH_MALFORMED',
    });
  });

  it('rejects a non-boolean flag / secure field', () => {
    expect(parse('example.com\tMAYBE\t/\tFALSE\t0\ta\tb')).toEqual({
      ok: false, code: 'AUTH_MALFORMED',
    });
    expect(parse('example.com\tFALSE\t/\tMAYBE\t0\ta\tb')).toEqual({
      ok: false, code: 'AUTH_MALFORMED',
    });
  });

  it('rejects a path that is not absolute', () => {
    expect(parse('example.com\tFALSE\trelative\tFALSE\t0\ta\tb')).toEqual({
      ok: false, code: 'AUTH_MALFORMED',
    });
  });

  it('rejects a non-numeric expiration', () => {
    expect(parse('example.com\tFALSE\t/\tFALSE\tsoon\ta\tb')).toEqual({
      ok: false, code: 'AUTH_MALFORMED',
    });
  });

  it('rejects an empty cookie name', () => {
    expect(parse('example.com\tFALSE\t/\tFALSE\t0\t\tb')).toEqual({
      ok: false, code: 'AUTH_MALFORMED',
    });
  });

  it('rejects a control character inside a value', () => {
    expect(parse(`example.com\tFALSE\t/\tFALSE\t0\ta\tb\u0007c`)).toEqual({
      ok: false, code: 'AUTH_MALFORMED',
    });
  });

  it('rejects a domain that is not a bare hostname', () => {
    expect(parse('http://example.com\tFALSE\t/\tFALSE\t0\ta\tb')).toEqual({
      ok: false, code: 'AUTH_MALFORMED',
    });
    expect(parse('..example.com\tFALSE\t/\tFALSE\t0\ta\tb')).toEqual({
      ok: false, code: 'AUTH_MALFORMED',
    });
  });

  it('rejects invalid UTF-8', () => {
    const bad = new Uint8Array([0x65, 0x78, 0xff, 0xfe, 0x0a]);
    expect(parseNetscapeCookies(bad, NOW)).toEqual({ ok: false, code: 'AUTH_ENCODING_ERROR' });
  });

  it('rejects a file over the BYTE limit', () => {
    const over = new Uint8Array(AUTH_LIMITS.maxFileBytes + 1);
    expect(parseNetscapeCookies(over, NOW)).toEqual({ ok: false, code: 'AUTH_FILE_TOO_LARGE' });
  });

  it('rejects a single line over the BYTE limit', () => {
    // 16 KiB + 1 字节；按字符算只有一半，按字节算才越界。
    const value = 'x'.repeat(AUTH_LIMITS.maxLineBytes);
    const text = line('example.com', 'a', value, { expiration: NOW + 60 });
    expect(new TextEncoder().encode(text).byteLength).toBeGreaterThan(AUTH_LIMITS.maxLineBytes);
    expect(parse(text)).toEqual({ ok: false, code: 'AUTH_LINE_TOO_LONG' });
  });

  it('counts physical lines including blanks and comments', () => {
    const text = '\n'.repeat(AUTH_LIMITS.maxPhysicalLines + 1);
    expect(parse(text)).toEqual({ ok: false, code: 'AUTH_TOO_MANY_LINES' });
  });

  it('rejects more cookie records than the limit', () => {
    const rows: string[] = [];
    for (let index = 0; index <= AUTH_LIMITS.maxCookieRecords; index += 1) {
      rows.push(line('example.com', `n${index}`, 'v', { expiration: NOW + 60 }));
    }
    expect(parse(rows.join('\n'))).toEqual({ ok: false, code: 'AUTH_TOO_MANY_COOKIES' });
  });
});
