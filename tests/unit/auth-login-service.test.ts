/**
 * D-346 · A3 应用内登录编排（`auth/auth-login-service.ts`）。
 *
 * 零 electron：窗口 / Session / 探测全部是注入的假端口，所以这里断言的是
 * **流程与边界**，而不是 Electron 的行为：
 *   - Renderer 只提交 providerId；导出只认 `cookieOrigins`；
 *   - 「Cookie 数量 > 0」永远不等于「已验证」；
 *   - 退出登录 / 删除账号不会留下站点会话。
 */
import { describe, expect, it } from 'vitest';
import { createAuthProviderRegistry, type AuthProvider } from '../../apps/desktop/src/main/auth/auth-provider-registry.js';
import {
  createAuthLoginService, type AuthLoginSessionPort, type AuthLoginWindowSpec,
  type AuthValidationProbePort,
} from '../../apps/desktop/src/main/auth/auth-login-service.js';
import type { SessionCookie } from '../../apps/desktop/src/main/auth/cookie-export.js';
import type { AuthProfileDto, AuthSaveLoginInput, AuthService } from '../../apps/desktop/src/main/auth/auth-service.js';
import type { AuthProbeOutcome } from '../../apps/desktop/src/main/auth/validation.js';

const NOW_SEC = 1_800_000_000;
const NOW_ISO = '2026-12-12T00:00:00.000Z';
const PROFILE_ID = '11111111-2222-3333-4444-555555555555';

const EMBEDDED: AuthProvider = {
  providerId: 'demo-site',
  displayName: 'Demo Site',
  loginMode: 'embedded-session',
  loginUrl: 'https://accounts.demo.example/login',
  allowedNavigationOrigins: ['https://accounts.demo.example', 'https://idp.example'],
  cookieOrigins: ['https://www.demo.example'],
  validationStrategy: 'none',
  supportsEmbeddedLogin: true,
};

const PROBE_PROVIDER: AuthProvider = {
  ...EMBEDDED,
  providerId: 'probe-site',
  displayName: 'Probe Site',
  cookieOrigins: ['https://www.demo.example'],
  validationStrategy: 'cookie-presence-plus-probe',
  validationUrl: 'https://www.demo.example/account',
};

const MANUAL: AuthProvider = {
  providerId: 'manual-site',
  displayName: 'Manual Site',
  loginMode: 'manual-only',
  loginUrl: '',
  allowedNavigationOrigins: [],
  cookieOrigins: [],
  validationStrategy: 'none',
  supportsEmbeddedLogin: false,
};

const SITE_COOKIE: SessionCookie = {
  name: 'sid', value: 'abc', domain: 'www.demo.example', hostOnly: true, path: '/',
  secure: true, httpOnly: true, session: true,
};
const IDP_COOKIE: SessionCookie = {
  name: 'idp', value: 'leak-me', domain: 'idp.example', hostOnly: true, path: '/', session: true,
};

function dtoOf(input: AuthSaveLoginInput): AuthProfileDto {
  return {
    profileId: PROFILE_ID,
    providerId: input.providerId,
    displayName: input.displayName,
    cookieDomains: [...new Set(input.cookies.map((cookie) => cookie.domain))].sort(),
    source: 'embedded-login',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    validationStatus: input.validationStatus,
    lastValidatedAt: input.lastValidatedAt,
    stats: {
      cookieCount: input.cookies.length,
      sessionCount: input.cookies.filter((cookie) => cookie.expiration === 0).length,
      expiredDropped: input.expiredDropped,
      httpOnlyCount: input.cookies.filter((cookie) => cookie.httpOnly).length,
    },
  };
}

interface Harness {
  service: ReturnType<typeof createAuthLoginService>;
  opened: AuthLoginWindowSpec[];
  closed: string[];
  flushed: string[];
  cleared: string[];
  saved: AuthSaveLoginInput[];
  deleted: string[];
  probes: Array<{ url: string; cookieHeader: string }>;
  cookies: Map<string, readonly SessionCookie[]>;
  profiles: AuthProfileDto[];
  failSave: boolean;
  failClear: boolean;
  /** D-351: the port itself, so a test can close the window the way a USER does. */
  session: AuthLoginSessionPort;
}

function build(options: {
  providers?: readonly AuthProvider[];
  probe?: AuthProbeOutcome;
  probeThrows?: boolean;
  cookies?: readonly SessionCookie[];
  profiles?: AuthProfileDto[];
} = {}): Harness {
  const state: Harness = {
    service: null as never,
    opened: [], closed: [], flushed: [], cleared: [], saved: [], deleted: [], probes: [],
    cookies: new Map(),
    profiles: options.profiles ?? [],
    failSave: false,
    failClear: false,
    session: null as never,
  };
  state.cookies.set('persist:ytvdlt-auth-v1-demo-site', options.cookies ?? [SITE_COOKIE, IDP_COOKIE]);
  state.cookies.set('persist:ytvdlt-auth-v1-probe-site', options.cookies ?? [SITE_COOKIE, IDP_COOKIE]);

  const open = new Set<string>();
  const session: AuthLoginSessionPort = {
    async open(spec) {
      state.opened.push(spec);
      open.add(spec.partition);
      return { ok: true, value: null };
    },
    isOpen: (partition) => open.has(partition),
    async close(partition) { state.closed.push(partition); open.delete(partition); },
    async readCookies(partition) {
      const cookies = state.cookies.get(partition);
      return cookies === undefined
        ? { ok: false, code: 'AUTH_SESSION_READ_FAILED' }
        : { ok: true, value: cookies };
    },
    async flush(partition) { state.flushed.push(partition); },
    async clear(partition) {
      state.cleared.push(partition);
      return state.failClear ? { ok: false, code: 'AUTH_SESSION_CLEAR_FAILED' } : { ok: true, value: null };
    },
  };

  state.session = session;

  const auth = {
    authWorkDir: 'C:/data/auth-work',
    list: async () => ({ ok: true, value: state.profiles }),
    deleteProfile: async (profileId: string) => {
      state.deleted.push(profileId);
      state.profiles = state.profiles.filter((entry) => entry.profileId !== profileId);
      return { ok: true, value: null };
    },
    saveLoginProfile: async (input: AuthSaveLoginInput) => {
      if (state.failSave) return { ok: false, code: 'AUTH_ENCRYPTION_UNAVAILABLE' };
      state.saved.push(input);
      return { ok: true, value: { profile: dtoOf(input), replaced: false } };
    },
  } as unknown as AuthService;

  const outcome = options.probe;
  const probePort: AuthValidationProbePort | undefined = outcome === undefined ? undefined : {
    async probe(input: { url: string; cookieHeader: string }): Promise<AuthProbeOutcome> {
      state.probes.push(input);
      if (options.probeThrows === true) throw new Error('boom');
      return outcome;
    },
  };

  state.service = createAuthLoginService({
    registry: createAuthProviderRegistry(options.providers ?? [EMBEDDED, PROBE_PROVIDER, MANUAL]),
    auth,
    session,
    ...(probePort === undefined ? {} : { probe: probePort }),
    nowIso: () => NOW_ISO,
    nowEpochSec: () => NOW_SEC,
  });
  return state;
}

describe('auth login · 开始登录', () => {
  it('refuses an unknown site and a site without an embedded login', async () => {
    const h = build();
    expect(await h.service.start('nope')).toEqual({ ok: false, code: 'AUTH_PROVIDER_UNKNOWN' });
    expect(await h.service.start('manual-site')).toEqual({ ok: false, code: 'AUTH_LOGIN_NOT_SUPPORTED' });
    expect(h.opened).toEqual([]);
  });

  it('opens ONE isolated window per provider, with the declared url and origins', async () => {
    const h = build();
    const started = await h.service.start('demo-site');
    expect(started).toEqual({ ok: true, value: {
      providerId: 'demo-site', displayName: 'Demo Site', loginMode: 'embedded-session', supportsEmbeddedLogin: true,
    } });
    expect(h.opened).toEqual([{
      partition: 'persist:ytvdlt-auth-v1-demo-site',
      loginUrl: 'https://accounts.demo.example/login',
      allowedNavigationOrigins: ['https://accounts.demo.example', 'https://idp.example'],
      title: 'Demo Site',
    }]);
  });

  it('refuses a second login while one is open, and allows one after the window is gone', async () => {
    const h = build();
    await h.service.start('demo-site');
    expect(await h.service.start('probe-site')).toEqual({ ok: false, code: 'AUTH_LOGIN_ACTIVE' });
    await h.service.cancel('demo-site');
    expect((await h.service.start('probe-site')).ok).toBe(true);
  });
});

describe('auth login · 完成登录与导出边界', () => {
  it('refuses to finish a login that was never started or whose window is gone', async () => {
    const h = build();
    expect(await h.service.complete('demo-site')).toEqual({ ok: false, code: 'AUTH_LOGIN_NOT_ACTIVE' });
    await h.service.start('demo-site');
    await h.service.cancel('demo-site');
    expect(await h.service.complete('demo-site')).toEqual({ ok: false, code: 'AUTH_LOGIN_NOT_ACTIVE' });
  });

  it('saves ONLY the declared cookie origins — the identity provider never leaves the session', async () => {
    const h = build();
    await h.service.start('demo-site');
    const done = await h.service.complete('demo-site');
    expect(done.ok).toBe(true);
    expect(h.saved).toHaveLength(1);
    const saved = h.saved[0];
    expect(saved?.cookies.map((cookie) => cookie.domain)).toEqual(['www.demo.example']);
    expect(JSON.stringify(saved)).not.toContain('leak-me');
    expect(saved?.providerId).toBe('demo-site');
  });

  it('never writes `verified` just because cookies exist', async () => {
    const h = build();
    await h.service.start('demo-site');
    const done = await h.service.complete('demo-site');
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.value.validationStatus).toBe('imported');
    expect(h.saved[0]?.validationStatus).toBe('imported');
    expect(h.saved[0]?.lastValidatedAt).toBeNull();
  });

  it('keeps the window open when nothing exportable was found', async () => {
    const h = build({ cookies: [IDP_COOKIE] });
    await h.service.start('demo-site');
    expect(await h.service.complete('demo-site')).toEqual({
      ok: false, code: 'AUTH_LOGIN_NO_CREDENTIALS',
    });
    expect(h.saved).toEqual([]);
    expect(h.closed).toEqual([]);
  });

  it('keeps the window open when the credentials could not be stored', async () => {
    const h = build();
    h.failSave = true;
    await h.service.start('demo-site');
    expect(await h.service.complete('demo-site')).toEqual({
      ok: false, code: 'AUTH_ENCRYPTION_UNAVAILABLE',
    });
    expect(h.closed).toEqual([]);
  });

  it('closes the window but KEEPS the session after a successful login', async () => {
    const h = build();
    await h.service.start('demo-site');
    await h.service.complete('demo-site');
    expect(h.closed).toEqual(['persist:ytvdlt-auth-v1-demo-site']);
    expect(h.flushed).toEqual(['persist:ytvdlt-auth-v1-demo-site']);
    expect(h.cleared).toEqual([]);
  });

  it('reports a session that cannot be read', async () => {
    const h = build();
    h.cookies.delete('persist:ytvdlt-auth-v1-demo-site');
    await h.service.start('demo-site');
    expect(await h.service.complete('demo-site')).toEqual({
      ok: false, code: 'AUTH_SESSION_READ_FAILED',
    });
  });
});

describe('auth login · 验证策略', () => {
  const cases: Array<[string, AuthProbeOutcome, string]> = [
    ['2xx', { kind: 'status', status: 200 }, 'verified'],
    ['401', { kind: 'status', status: 401 }, 'expired'],
    ['403', { kind: 'status', status: 403 }, 'expired'],
    ['500', { kind: 'status', status: 503 }, 'site-unavailable'],
    ['404', { kind: 'status', status: 404 }, 'validation-failed'],
    ['network', { kind: 'unavailable' }, 'site-unavailable'],
    ['policy', { kind: 'blocked' }, 'validation-failed'],
  ];

  for (const [label, outcome, expected] of cases) {
    it(`maps a ${label} probe to ${expected}`, async () => {
      const h = build({ probe: outcome });
      await h.service.start('probe-site');
      const done = await h.service.complete('probe-site');
      expect(done.ok).toBe(true);
      if (!done.ok) return;
      expect(done.value.validationStatus).toBe(expected);
      expect(h.saved[0]?.validationStatus).toBe(expected);
      expect(h.saved[0]?.lastValidatedAt).toBe(NOW_ISO);
    });
  }

  it('probes with a header scoped to the validation url', async () => {
    const h = build({ probe: { kind: 'status', status: 200 } });
    await h.service.start('probe-site');
    await h.service.complete('probe-site');
    expect(h.probes).toEqual([{
      url: 'https://www.demo.example/account',
      cookieHeader: 'sid=abc',
    }]);
  });

  it('never claims `verified` when this build has no probe at all', async () => {
    const h = build();
    await h.service.start('probe-site');
    const done = await h.service.complete('probe-site');
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.value.validationStatus).toBe('validation-failed');
    expect(h.saved[0]?.lastValidatedAt).toBeNull();
  });

  it('treats a throwing probe as "the site could not answer"', async () => {
    const h = build({ probe: { kind: 'status', status: 200 }, probeThrows: true });
    await h.service.start('probe-site');
    const done = await h.service.complete('probe-site');
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    // A 200 was never observed, so `verified` must not be written.
    expect(done.value.validationStatus).toBe('site-unavailable');
    expect(h.probes).toHaveLength(1);
  });
});

describe('auth login · 取消、退出与删除', () => {
  const embedded: AuthProfileDto = {
    profileId: PROFILE_ID,
    providerId: 'demo-site',
    displayName: 'Demo Site',
    cookieDomains: ['www.demo.example'],
    source: 'embedded-login',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    validationStatus: 'imported',
    lastValidatedAt: null,
    stats: { cookieCount: 1, sessionCount: 1, expiredDropped: 0, httpOnlyCount: 1 },
  };
  const manual: AuthProfileDto = { ...embedded, providerId: 'manual:example.com', source: 'manual-import' };

  it('cancel closes the window and writes nothing', async () => {
    const h = build();
    await h.service.start('demo-site');
    expect(await h.service.cancel('demo-site')).toEqual({ ok: true, value: null });
    expect(h.closed).toEqual(['persist:ytvdlt-auth-v1-demo-site']);
    expect(h.saved).toEqual([]);
    expect(await h.service.cancel('demo-site')).toEqual({ ok: false, code: 'AUTH_LOGIN_NOT_ACTIVE' });
  });

  it('D-370: cancel reports a failed partition cleanup instead of claiming the login was cancelled', async () => {
    const h = build();
    await h.service.start('demo-site');
    h.failClear = true;
    expect(await h.service.cancel('demo-site')).toEqual({
      ok: false, code: 'AUTH_SESSION_CLEAR_FAILED',
    });
    expect(h.cleared).toEqual(['persist:ytvdlt-auth-v1-demo-site']);
    // The login is still the active one, so the user can retry the cancel.
    h.failClear = false;
    expect(await h.service.cancel('demo-site')).toEqual({ ok: true, value: null });
    expect(h.cleared).toHaveLength(2);
  });

  it('D-371: start() clears a dirty partition before reusing it, and refuses while cleanup still fails', async () => {
    const h = build();
    await h.service.start('demo-site');
    h.failClear = true;
    expect(await h.service.cancel('demo-site')).toEqual({
      ok: false, code: 'AUTH_SESSION_CLEAR_FAILED',
    });
    expect(h.opened).toHaveLength(1);
    // The previous cancel failed: re-clicking sign-in must not open a window on
    // the dirty persist: partition while clear is still failing.
    expect(await h.service.start('demo-site')).toEqual({
      ok: false, code: 'AUTH_SESSION_CLEAR_FAILED',
    });
    expect(h.opened).toHaveLength(1);
    h.failClear = false;
    expect(await h.service.start('demo-site')).toEqual({
      ok: true, value: expect.objectContaining({ providerId: 'demo-site' }),
    });
    expect(h.opened).toHaveLength(2);
    expect(h.cleared).toHaveLength(3); // cancel fail, start fail, start success
  });

  it('D-371: logout keeps the login handle when the session cleanup fails, so cancel can retry', async () => {
    const h = build({ profiles: [embedded] });
    await h.service.start('demo-site');
    h.failClear = true;
    expect(await h.service.logout(PROFILE_ID)).toEqual({
      ok: false, code: 'AUTH_SESSION_CLEAR_FAILED', profileRemoved: true,
    });
    h.failClear = false;
    expect(await h.service.cancel('demo-site')).toEqual({ ok: true, value: null });
    expect(h.cleared).toHaveLength(2);
  });

  it('signs out by deleting the credentials AND the site session', async () => {
    const h = build({ profiles: [embedded] });
    expect(await h.service.logout(PROFILE_ID)).toEqual({ ok: true });
    expect(h.deleted).toEqual([PROFILE_ID]);
    expect(h.cleared).toEqual(['persist:ytvdlt-auth-v1-demo-site']);
  });

  it('refuses to "sign out" a manually imported account — there is no session', async () => {
    const h = build({ profiles: [manual] });
    expect(await h.service.logout(PROFILE_ID)).toEqual({
      ok: false, code: 'AUTH_LOGOUT_UNSUPPORTED', profileRemoved: false,
    });
    expect(h.deleted).toEqual([]);
    expect(h.cleared).toEqual([]);
  });

  it('says so when the credentials are gone but the session could not be cleared', async () => {
    const h = build({ profiles: [embedded] });
    h.failClear = true;
    expect(await h.service.logout(PROFILE_ID)).toEqual({
      ok: false, code: 'AUTH_SESSION_CLEAR_FAILED', profileRemoved: true,
    });
    expect(h.deleted).toEqual([PROFILE_ID]);
  });

  it('deletes a manual account without touching any session', async () => {
    const h = build({ profiles: [manual] });
    expect(await h.service.deleteAccount(PROFILE_ID)).toEqual({ ok: true });
    expect(h.deleted).toEqual([PROFILE_ID]);
    expect(h.cleared).toEqual([]);
  });

  it('deletes an embedded account together with its session', async () => {
    const h = build({ profiles: [embedded] });
    expect(await h.service.deleteAccount(PROFILE_ID)).toEqual({ ok: true });
    expect(h.cleared).toEqual(['persist:ytvdlt-auth-v1-demo-site']);
  });

  it('refuses an id that is not an opaque profile id, and an unknown one', async () => {
    const h = build({ profiles: [embedded] });
    expect(await h.service.logout('../../evil')).toEqual({
      ok: false, code: 'AUTH_PROFILE_NOT_FOUND', profileRemoved: false,
    });
    expect(await h.service.deleteAccount('22222222-2222-3333-4444-555555555555')).toEqual({
      ok: false, code: 'AUTH_PROFILE_NOT_FOUND', profileRemoved: false,
    });
    expect(h.deleted).toEqual([]);
  });
});

describe('auth login · Renderer 只拿非敏感信息', () => {
  it('lists providers without any url, origin or partition', () => {
    const h = build();
    const providers = h.service.listProviders();
    expect(providers).toHaveLength(3);
    const serialized = JSON.stringify(providers);
    for (const forbidden of ['https://', 'persist:', 'idp.example', 'demo.example']) {
      expect(serialized).not.toContain(forbidden);
    }
  });
});

/**
 * D-351 · 关掉登录窗口不等于放弃这次登录。
 *
 * 真机反馈：B 站扫码、手机确认之后，用户自然会**关掉那个窗口**再回到设置页点
 * 「完成登录」。旧的 `complete()` 还要求窗口仍开着，于是这一步必然回
 * `AUTH_LOGIN_NOT_ACTIVE`——用户看到的报告是「登录未进行」，尽管 Cookie 早就在
 * 那个 `persist:` 分区里了。会话是持久的，读 Cookie 不需要窗口活着；
 * 真正的「放弃」只有 `cancel()`（它同时清分区，D-349）。
 */
describe('auth login · D-351 窗口已关闭仍可完成', () => {
  it('completes the export after the user closes the window', async () => {
    const h = build();
    await h.service.start('demo-site');
    // The user closes the sign-in window (no cancel: the session must survive).
    await h.session.close('persist:ytvdlt-auth-v1-demo-site');
    expect(h.session.isOpen('persist:ytvdlt-auth-v1-demo-site')).toBe(false);

    const done = await h.service.complete('demo-site');
    expect(done.ok).toBe(true);
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0]?.providerId).toBe('demo-site');
  });

  it('still refuses a provider that was never started', async () => {
    const h = build();
    expect(await h.service.complete('demo-site')).toEqual({ ok: false, code: 'AUTH_LOGIN_NOT_ACTIVE' });
  });

  it('a closed window with no cookies reports "nothing to export", not a fake success', async () => {
    const h = build();
    h.cookies.set('persist:ytvdlt-auth-v1-demo-site', []);
    await h.service.start('demo-site');
    await h.session.close('persist:ytvdlt-auth-v1-demo-site');
    expect(await h.service.complete('demo-site')).toEqual({ ok: false, code: 'AUTH_LOGIN_NO_CREDENTIALS' });
    expect(h.saved).toEqual([]);
  });
});

/**
 * D-380 · `complete()` spans async cookie reads, an HTTP probe and a vault
 * write. A `cancel()` arriving in that window must wait for the write to
 * finish instead of wiping the persist: partition and claiming "cancelled"
 * while the abandoned session's cookies are still persisted to the vault.
 */
describe('auth login · D-380 完成/取消串行化', () => {
  it('a cancel arriving mid-complete waits and refuses after the vault write', async () => {
    let releaseProbe: () => void = () => undefined;
    let enterProbe: () => void = () => undefined;
    const probeEntered = new Promise<void>((resolve) => { enterProbe = resolve; });
    const probeGate = new Promise<void>((resolve) => { releaseProbe = resolve; });
    const saved: AuthSaveLoginInput[] = [];
    const cleared: string[] = [];
    const partition = 'persist:ytvdlt-auth-v1-probe-site';
    const session: AuthLoginSessionPort = {
      async open() { return { ok: true, value: null }; },
      isOpen: () => true,
      async close() { return; },
      async readCookies() { return { ok: true, value: [SITE_COOKIE] }; },
      async flush() { return; },
      async clear(target) {
        cleared.push(target);
        return { ok: true, value: null };
      },
    };
    const auth = {
      authWorkDir: 'C:/data/auth-work',
      list: async () => ({ ok: true, value: [] }),
      deleteProfile: async () => ({ ok: true, value: null }),
      saveLoginProfile: async (input: AuthSaveLoginInput) => {
        saved.push(input);
        return { ok: true, value: { profile: dtoOf(input), replaced: false } };
      },
    } as unknown as AuthService;
    const service = createAuthLoginService({
      registry: createAuthProviderRegistry([PROBE_PROVIDER]),
      auth,
      session,
      probe: {
        async probe() {
          enterProbe();
          await probeGate;
          return { kind: 'unavailable' };
        },
      },
      nowIso: () => NOW_ISO,
      nowEpochSec: () => NOW_SEC,
    });

    expect((await service.start('probe-site')).ok).toBe(true);
    const completing = service.complete('probe-site');
    await probeEntered;
    const cancelling = service.cancel('probe-site');
    // The cancel is queued behind complete: it must not clear the partition yet.
    await Promise.resolve();
    expect(cleared).toEqual([]);
    expect(saved).toEqual([]);
    releaseProbe();
    expect((await completing).ok).toBe(true);
    expect(saved).toHaveLength(1);
    expect(await cancelling).toEqual({ ok: false, code: 'AUTH_LOGIN_NOT_ACTIVE' });
    expect(cleared).toEqual([]);
  });

  it('a cancel that wins first leaves complete with no credentials to save', async () => {
    const h = build({ probe: { kind: 'unavailable' } });
    await h.service.start('probe-site');
    const cancelling = h.service.cancel('probe-site');
    const completing = h.service.complete('probe-site');
    expect(await cancelling).toEqual({ ok: true, value: null });
    expect(await completing).toEqual({ ok: false, code: 'AUTH_LOGIN_NOT_ACTIVE' });
    expect(h.saved).toEqual([]);
    expect(h.cleared).toEqual(['persist:ytvdlt-auth-v1-probe-site']);
  });
});
