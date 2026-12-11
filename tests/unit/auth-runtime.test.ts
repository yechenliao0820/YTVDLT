/**
 * A2 (D-343) · 认证核心接到三条既有链路上的适配层。
 *
 * 断言重点：三条链路共用同一个解析器与同一份租约；执行期**不再解析**；
 * Legacy 配置存在但不可用必须明确报错，绝不静默退化为匿名下载。
 */
import { describe, expect, it } from 'vitest';
import { normalize } from 'node:path';
import {
  createCookieResolver, type ResolverProfile,
} from '../../apps/desktop/src/main/auth/cookie-resolver.js';
import {
  createCookieTaskLease, type AuthWorkIo, type ProfileCookiesResult,
} from '../../apps/desktop/src/main/auth/cookie-task-lease.js';
import {
  authCodeToErrorCode, createIntakeAuth, createPrecheckAuth, createQueueAuthLease,
} from '../../apps/desktop/src/main/auth/auth-runtime.js';
import { parseNetscapeCookies, type ParsedCookie } from '../../apps/desktop/src/main/auth/cookie-parse.js';

const ROOT = 'C:/data/auth-work';
const NOW_SEC = 1_800_000_000;
const PROFILE_A = '11111111-2222-3333-4444-555555555555';
const PROFILE_B = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function cookiesFor(domain: string): readonly ParsedCookie[] {
  const text = ['# Netscape HTTP Cookie File', `.${domain}\tTRUE\t/\tFALSE\t${NOW_SEC + 3600}\tsid\tV`].join('\n');
  const parsed = parseNetscapeCookies(new TextEncoder().encode(text), NOW_SEC);
  if (!parsed.ok) throw new Error(parsed.code);
  return parsed.cookies;
}

function fakeIo(): AuthWorkIo {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  return {
    async mkdir(dir) { dirs.add(normalize(dir)); },
    async writeTextAtomic(path, text) { files.set(normalize(path), text); },
    async lstat(path) {
      const key = normalize(path);
      if (dirs.has(key)) return { isSymbolicLink: () => false, isFile: () => false, isDirectory: () => true };
      if (files.has(key)) return { isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false };
      throw new Error(`ENOENT: ${path}`);
    },
    async realpath(path) { return normalize(path); },
    async readdir(dir) {
      const target = normalize(dir);
      const names = new Set<string>();
      for (const key of [...dirs, ...files.keys()]) {
        const normalized = normalize(key);
        const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
        if (index >= 0 && normalized.slice(0, index) === target) names.add(normalized.slice(index + 1));
      }
      return [...names];
    },
    async unlink(path) { files.delete(normalize(path)); },
    async rmdir(path) { dirs.delete(normalize(path)); },
  };
}

let seq = 0;
function nextId(): string {
  seq += 1;
  return `${String(seq).padStart(8, '0')}-2222-3333-4444-555555555555`;
}

function build(options: {
  profiles?: readonly ResolverProfile[];
  storeFails?: boolean;
  legacy?: string | null;
  legacyUsable?: boolean;
  known?: readonly string[];
} = {}) {
  const profiles = options.profiles ?? [{
    profileId: PROFILE_A, providerId: 'manual:example.com',
    cookieDomains: ['example.com'], validationStatus: 'imported' as const,
  }];
  const resolver = createCookieResolver({
    listProfiles: async () => (options.storeFails === true
      ? { ok: false, code: 'AUTH_VAULT_CORRUPT' }
      : { ok: true, value: profiles }),
    legacyCookiesFile: () => options.legacy ?? null,
  });
  const readProfileCookies = async (profileId: string): Promise<ProfileCookiesResult> => {
    const known = options.known ?? [PROFILE_A, PROFILE_B];
    if (!known.includes(profileId)) return { ok: false, code: 'AUTH_PROFILE_NOT_FOUND' };
    const profile = profiles.find((entry) => entry.profileId === profileId);
    return {
      ok: true,
      value: {
        profile: { profileId, validationStatus: profile?.validationStatus ?? 'imported' },
        cookies: cookiesFor(profile?.cookieDomains[0] ?? 'example.com'),
      },
    };
  };
  const lease = createCookieTaskLease({
    authWorkDir: ROOT, readProfileCookies, io: fakeIo(), newId: nextId,
  });
  const deps = {
    resolver,
    lease,
    legacyCookiesFile: () => options.legacy ?? null,
    legacyFileUsable: async () => options.legacyUsable !== false,
    newId: nextId,
  };
  return {
    deps,
    queue: createQueueAuthLease(deps),
    intake: createIntakeAuth(deps),
    precheck: createPrecheckAuth(deps),
  };
}

describe('authCodeToErrorCode', () => {
  it('separates "the account is gone" from "the credential is unusable"', () => {
    expect(authCodeToErrorCode('AUTH_PROFILE_NOT_FOUND')).toBe('AUTH_PROFILE_MISSING');
    expect(authCodeToErrorCode('AUTH_VAULT_CORRUPT')).toBe('AUTH_CREDENTIAL_UNAVAILABLE');
    expect(authCodeToErrorCode('AUTH_CREDENTIAL_EXPIRED')).toBe('AUTH_CREDENTIAL_UNAVAILABLE');
    expect(authCodeToErrorCode('AUTH_NO_COOKIES_FOR_HOST')).toBe('AUTH_CREDENTIAL_UNAVAILABLE');
    expect(authCodeToErrorCode('AUTH_LEASE_FAILED')).toBe('AUTH_CREDENTIAL_UNAVAILABLE');
  });
});

describe('intake auth · 入队前解析一次', () => {
  it('binds the matching profile', async () => {
    const { intake } = build();
    expect(await intake('https://www.example.com/v'))
      .toEqual({ ok: true, binding: { profileId: PROFILE_A, providerId: 'manual:example.com' } });
  });

  it('writes no binding for legacy / anonymous downloads', async () => {
    const legacy = build({ profiles: [], legacy: 'C:/cookies.txt' });
    expect(await legacy.intake('https://other.com/v')).toEqual({ ok: true, binding: null });
    const anonymous = build({ profiles: [] });
    expect(await anonymous.intake('https://other.com/v')).toEqual({ ok: true, binding: null });
  });

  it('refuses when the credential store cannot be read', async () => {
    const { intake } = build({ storeFails: true });
    const result = await intake('https://example.com/v');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('AUTH_VAULT_CORRUPT');
    expect(result.message).not.toContain('auth-work');
  });
});

describe('queue auth lease · 执行期不再解析', () => {
  it('issues a lease for a bound task', async () => {
    const { queue } = build();
    const acquired = await queue.acquire({
      scopeId: 'task-1', url: 'https://www.example.com/v',
      profileId: PROFILE_A, providerId: 'manual:example.com',
    });
    expect(acquired.ok).toBe(true);
    if (!acquired.ok) return;
    expect(acquired.cookiesFile).toContain('cookies.txt');
    await queue.release('task-1');
  });

  it('refuses a binding whose profile was deleted — never another account', async () => {
    const { queue } = build({ known: [] });
    const acquired = await queue.acquire({
      scopeId: 'task-1', url: 'https://example.com/v',
      profileId: PROFILE_A, providerId: 'manual:example.com',
    });
    expect(acquired).toEqual({ ok: false, code: 'AUTH_PROFILE_MISSING' });
  });

  it('runs anonymously when nothing is bound and no legacy file is configured', async () => {
    const { queue } = build({ profiles: [] });
    const acquired = await queue.acquire({
      scopeId: 'task-1', url: 'https://other.com/v', profileId: null, providerId: null,
    });
    expect(acquired).toEqual({ ok: true, cookiesFile: null });
  });

  it('uses a usable legacy file when nothing is bound', async () => {
    const { queue } = build({ profiles: [], legacy: 'C:/cookies.txt' });
    const acquired = await queue.acquire({
      scopeId: 'task-1', url: 'https://other.com/v', profileId: null, providerId: null,
    });
    expect(acquired).toEqual({ ok: true, cookiesFile: 'C:/cookies.txt' });
  });

  it('refuses an unusable legacy file instead of degrading to anonymous', async () => {
    const { queue } = build({ profiles: [], legacy: 'C:/gone.txt', legacyUsable: false });
    const acquired = await queue.acquire({
      scopeId: 'task-1', url: 'https://other.com/v', profileId: null, providerId: null,
    });
    expect(acquired).toEqual({ ok: false, code: 'AUTH_COOKIE_FILE_UNAVAILABLE' });
  });

  it('two concurrent tasks never share one writable cookie file', async () => {
    const { queue } = build();
    const a = await queue.acquire({
      scopeId: 'task-A', url: 'https://example.com/v', profileId: PROFILE_A, providerId: 'p',
    });
    const b = await queue.acquire({
      scopeId: 'task-B', url: 'https://example.com/v', profileId: PROFILE_A, providerId: 'p',
    });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.cookiesFile).not.toBe(b.cookiesFile);
    await queue.release('task-A');
    await queue.release('task-B');
  });
});

describe('precheck auth · 短命租约', () => {
  it('reports the profile id without issuing a lease', async () => {
    const { precheck, deps } = build();
    expect(await precheck.profileIdFor('https://www.example.com/v'))
      .toEqual({ ok: true, profileId: PROFILE_A });
    expect(deps.lease.activeCount()).toBe(0);
  });

  it('issues a short-lived lease and releases it', async () => {
    const { precheck, deps } = build();
    const profileId = PROFILE_A;
    const leased = await precheck.lease('https://www.example.com/v', profileId);
    expect(leased).not.toBeNull();
    if (leased === null) return;
    expect(leased.cookiesFile).toContain('cookies.txt');
    expect(deps.lease.activeCount()).toBe(1);
    await leased.release();
    expect(deps.lease.activeCount()).toBe(0);
  });

  it('returns null (never a fallback) when the credentials cannot be produced', async () => {
    const { precheck } = build({ known: [] });
    expect(await precheck.lease('https://example.com/v', PROFILE_A)).toBeNull();
  });

  it('reports an unreadable store as a failure, not as "no profile"', async () => {
    const { precheck } = build({ storeFails: true });
    expect(await precheck.profileIdFor('https://example.com/v')).toEqual({ ok: false });
  });

  it('an unusable legacy file yields null for the pre-check too', async () => {
    const { precheck } = build({ profiles: [], legacy: 'C:/gone.txt', legacyUsable: false });
    expect(await precheck.lease('https://other.com/v', null)).toBeNull();
  });
});
