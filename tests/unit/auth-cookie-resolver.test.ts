/**
 * A2 (D-343) · Cookie Resolver —— 「这个 URL 用哪份凭据」的唯一实现。
 *
 * 断言重点：域边界（`example.com` ≠ `notexample.com`）、最具体优先、
 * Profile 命中时 Legacy 绝不参与、凭据存储读不出来是**拒绝**而不是「当作没有」。
 */
import { describe, expect, it } from 'vitest';
import {
  createCookieResolver, domainAuthorizesHost, normalizeHost,
  type ProfileListResult, type ResolverProfile,
} from '../../apps/desktop/src/main/auth/cookie-resolver.js';

const profile = (
  profileId: string,
  domains: readonly string[],
  status: ResolverProfile['validationStatus'] = 'imported',
): ResolverProfile => ({
  profileId,
  providerId: `manual:${domains[0] ?? ''}`,
  cookieDomains: domains,
  validationStatus: status,
});

function build(
  profiles: readonly ResolverProfile[] | { fail: 'AUTH_VAULT_CORRUPT' },
  legacy: string | null = null,
) {
  const listProfiles = async (): Promise<ProfileListResult> =>
    Array.isArray(profiles)
      ? { ok: true, value: profiles }
      : { ok: false, code: (profiles as { fail: 'AUTH_VAULT_CORRUPT' }).fail };
  return createCookieResolver({ listProfiles, legacyCookiesFile: () => legacy });
}

describe('normalizeHost', () => {
  it('lower-cases, drops the trailing dot and returns punycode for IDN', () => {
    expect(normalizeHost('https://Example.COM/v')).toBe('example.com');
    expect(normalizeHost('https://example.com./v')).toBe('example.com');
    expect(normalizeHost('https://例え.jp/v')).toBe('xn--r8jz45g.jp');
  });

  it('returns "" for anything that is not a parseable http(s) URL', () => {
    expect(normalizeHost('not a url')).toBe('');
    expect(normalizeHost('file:///C:/x')).toBe('');
    expect(normalizeHost('')).toBe('');
  });
});

describe('domainAuthorizesHost', () => {
  it('is a domain-boundary test, never a substring test', () => {
    expect(domainAuthorizesHost('example.com', 'example.com')).toBe(true);
    expect(domainAuthorizesHost('example.com', 'www.example.com')).toBe(true);
    expect(domainAuthorizesHost('example.com', 'notexample.com')).toBe(false);
    expect(domainAuthorizesHost('example.com', 'example.com.evil.net')).toBe(false);
    expect(domainAuthorizesHost('com', 'example.com')).toBe(false);
    expect(domainAuthorizesHost('example.com', '')).toBe(false);
  });
});

describe('cookie resolver · 公开下载与 Legacy', () => {
  it('returns `none` when no profile matches and no legacy file is configured', async () => {
    const resolved = await build([]).resolve('https://example.com/v');
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.value.source).toBe('none');
    expect(resolved.value.profileId).toBeNull();
  });

  it('falls back to legacy only when NO profile matches', async () => {
    const resolved = await build([profile('p1', ['other.com'])], 'C:/cookies.txt')
      .resolve('https://example.com/v');
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.value.source).toBe('legacy-config');
    expect(resolved.value.profileId).toBeNull();
  });

  it('never lets legacy win once a profile matches', async () => {
    const resolved = await build([profile('p1', ['example.com'])], 'C:/cookies.txt')
      .resolve('https://www.example.com/v');
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.value.source).toBe('profile');
    expect(resolved.value.profileId).toBe('p1');
  });

  it('treats an unparseable URL as anonymous (the engine rejects it anyway)', async () => {
    const resolved = await build([profile('p1', ['example.com'])], 'C:/cookies.txt')
      .resolve('nonsense');
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.value.source).toBe('none');
  });
});

describe('cookie resolver · 域名边界与优先级', () => {
  it('does not match a look-alike host', async () => {
    const resolved = await build([profile('p1', ['example.com'])])
      .resolve('https://notexample.com/v');
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.value.source).toBe('none');
  });

  it('authorizes a verified subdomain', async () => {
    const resolved = await build([profile('p1', ['example.com'])])
      .resolve('https://www.example.com/v');
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.value.authorizedDomains).toEqual(['example.com']);
  });

  it('prefers the most specific domain and is deterministic on a tie', async () => {
    const wide = profile('00000000-0000-4000-8000-000000000001', ['example.com']);
    const narrow = profile('00000000-0000-4000-8000-000000000002', ['www.example.com']);
    const first = await build([wide, narrow]).resolve('https://www.example.com/v');
    const second = await build([narrow, wide]).resolve('https://www.example.com/v');
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.value.profileId).toBe(narrow.profileId);
    expect(second.value.profileId).toBe(narrow.profileId);
  });

  it('does not串号: two profiles stay on their own hosts', async () => {
    const resolver = build([
      profile('00000000-0000-4000-8000-00000000000a', ['a.com']),
      profile('00000000-0000-4000-8000-00000000000b', ['b.com']),
    ]);
    const a = await resolver.resolve('https://a.com/v');
    const b = await resolver.resolve('https://b.com/v');
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.profileId).toBe('00000000-0000-4000-8000-00000000000a');
    expect(b.value.profileId).toBe('00000000-0000-4000-8000-00000000000b');
  });
});

describe('cookie resolver · 明确绑定与存储故障', () => {
  it('refuses an explicit profile that no longer exists (no fallback)', async () => {
    const resolved = await build([profile('p1', ['example.com'])], 'C:/cookies.txt')
      .resolve('https://example.com/v', 'p2');
    expect(resolved).toEqual({ ok: false, code: 'AUTH_PROFILE_NOT_FOUND' });
  });

  it('refuses an explicit profile that does not authorize this url', async () => {
    const resolved = await build([profile('p1', ['other.com'])])
      .resolve('https://example.com/v', 'p1');
    expect(resolved).toEqual({ ok: false, code: 'AUTH_DOMAIN_NOT_ALLOWED' });
  });

  it('refuses when the credential store cannot be read — never "no profiles"', async () => {
    const resolved = await build({ fail: 'AUTH_VAULT_CORRUPT' }).resolve('https://example.com/v');
    expect(resolved).toEqual({ ok: false, code: 'AUTH_VAULT_CORRUPT' });
  });
});
