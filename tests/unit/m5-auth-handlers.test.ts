/**
 * D-342 / D-346 · A1 + A3 认证域 IPC handler。
 *
 * 断言的是通道层的边界：payload 白名单、id 形状、**不接受任何路径 / URL / Cookie**、
 * sender 绑定，以及 `deps.auth` / `deps.authLogin` 缺席时的稳定码。
 */
import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '@ytvdlt/shared';
import { createAuthHandlers } from '../../apps/desktop/src/main/m5-auth-handlers.js';
import type { AuthLoginPortLike, AuthPortLike } from '../../apps/desktop/src/main/m5-auth-handlers.js';
import type { M5ChannelDeps, M5HandlerContext, M5PrecheckScope } from '../../apps/desktop/src/main/m5-channels.js';

const UUID = '11111111-2222-3333-4444-555555555555';

interface Calls {
  begin: Array<number | null>;
  confirm: Array<{ senderId: number | null; importId: string; domains?: readonly string[] }>;
  remove: string[];
}

function fakeAuth(calls: Calls): AuthPortLike {
  return {
    authWorkDir: 'C:/data/auth-work',
    list: async () => ({ ok: true, value: [] }),
    beginImport: async (senderId) => {
      calls.begin.push(senderId);
      return {
        ok: true,
        value: {
          importId: UUID,
          expiresAt: 1,
          domains: ['example.com'],
          stats: { parsed: 1, expiredDropped: 0, session: 0, httpOnly: 0, secure: 0 },
          fileBytes: 10,
        },
      };
    },
    confirmImport: async (senderId, input) => {
      calls.confirm.push({ senderId, importId: input.importId, ...(input.domains === undefined ? {} : { domains: input.domains }) });
      return { ok: false, code: 'AUTH_TICKET_INVALID' };
    },
    deleteProfile: async (profileId) => {
      calls.remove.push(profileId);
      return { ok: true, value: null };
    },
    readProfileCookies: async () => ({ ok: false, code: 'AUTH_PROFILE_NOT_FOUND' }),
  } as unknown as AuthPortLike;
}

interface LoginCalls {
  start: string[];
  complete: string[];
  cancel: string[];
  logout: string[];
  deleteAccount: string[];
}

const PROVIDER = {
  providerId: 'demo-site',
  displayName: 'Demo Site',
  loginMode: 'embedded-session' as const,
  supportsEmbeddedLogin: true,
};

function fakeLogin(calls: LoginCalls): AuthLoginPortLike {
  return {
    listProviders: () => [PROVIDER],
    start: async (providerId: string) => {
      calls.start.push(providerId);
      return { ok: true, value: PROVIDER };
    },
    complete: async (providerId: string) => {
      calls.complete.push(providerId);
      return {
        ok: true,
        value: {
          profile: {
            profileId: UUID,
            providerId,
            displayName: 'Demo Site',
            cookieDomains: ['demo.example'],
            source: 'embedded-login',
            createdAt: '2026-12-12T00:00:00.000Z',
            updatedAt: '2026-12-12T00:00:00.000Z',
            validationStatus: 'imported',
            lastValidatedAt: null,
            stats: { cookieCount: 1, sessionCount: 1, expiredDropped: 0, httpOnlyCount: 0 },
          },
          replaced: false,
          validationStatus: 'imported',
          exported: 1,
          dropped: { expired: 0, malformed: 0, outsideOrigins: 0, duplicates: 0 },
        },
      };
    },
    cancel: async (providerId: string) => {
      calls.cancel.push(providerId);
      return { ok: true, value: null };
    },
    logout: async (profileId: string) => {
      calls.logout.push(profileId);
      return { ok: false, code: 'AUTH_SESSION_CLEAR_FAILED', profileRemoved: true };
    },
    deleteAccount: async (profileId: string) => {
      calls.deleteAccount.push(profileId);
      return { ok: true };
    },
  } as unknown as AuthLoginPortLike;
}

function handlers(auth?: AuthPortLike, login?: AuthLoginPortLike) {
  const ctx = {
    deps: {
      ...(auth === undefined ? {} : { auth }),
      ...(login === undefined ? {} : { authLogin: login }),
    } as unknown as M5ChannelDeps,
    precheck: {} as unknown as M5PrecheckScope,
  } satisfies M5HandlerContext;
  return createAuthHandlers(ctx);
}

function eventWith(id: number): unknown {
  return { sender: { id } };
}

describe('auth handlers · 注册与降级', () => {
  it('registers exactly the nine auth channels', () => {
    const map = handlers(fakeAuth({ begin: [], confirm: [], remove: [] }));
    expect([...map.keys()].sort()).toEqual([
      IPC_CHANNELS.AUTH_PROFILE_DELETE,
      IPC_CHANNELS.AUTH_PROFILE_IMPORT,
      IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM,
      IPC_CHANNELS.AUTH_PROFILE_LIST,
      IPC_CHANNELS.AUTH_PROVIDER_LIST,
      IPC_CHANNELS.AUTH_LOGIN_START,
      IPC_CHANNELS.AUTH_LOGIN_COMPLETE,
      IPC_CHANNELS.AUTH_LOGIN_CANCEL,
      IPC_CHANNELS.AUTH_LOGOUT,
    ].sort());
  });

  it('answers a stable code when the service is absent', async () => {
    const map = handlers();
    expect(await map.get(IPC_CHANNELS.AUTH_PROFILE_LIST)?.({})).toEqual({
      available: false, profiles: [], code: 'AUTH_UNAVAILABLE',
    });
    expect(await map.get(IPC_CHANNELS.AUTH_PROFILE_IMPORT)?.({}, eventWith(1))).toEqual({
      ok: false, code: 'AUTH_UNAVAILABLE',
    });
    expect(await map.get(IPC_CHANNELS.AUTH_PROFILE_DELETE)?.({ profileId: UUID })).toEqual({
      ok: false, code: 'AUTH_UNAVAILABLE',
    });
  });
});

describe('auth handlers · payload 边界', () => {
  const calls: Calls = { begin: [], confirm: [], remove: [] };
  const map = handlers(fakeAuth(calls));

  it('rejects unknown keys on every channel', async () => {
    await expect(map.get(IPC_CHANNELS.AUTH_PROFILE_LIST)?.({ path: 'C:/evil' }))
      .rejects.toThrow(/payload key not allowed/);
    await expect(map.get(IPC_CHANNELS.AUTH_PROFILE_IMPORT)?.({ filePath: 'C:/evil.txt' }))
      .rejects.toThrow(/payload key not allowed/);
    await expect(map.get(IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM)?.({ importId: UUID, path: 'C:/evil' }))
      .rejects.toThrow(/payload key not allowed/);
    await expect(map.get(IPC_CHANNELS.AUTH_PROFILE_DELETE)?.({ profileId: UUID, withFiles: true }))
      .rejects.toThrow(/payload key not allowed/);
  });

  it('rejects a non-UUID ticket / profile id — no path can reach the vault', async () => {
    for (const bad of ['../../evil', 'C:/evil', '', 'not-a-uuid']) {
      await expect(map.get(IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM)?.({ importId: bad }))
        .rejects.toThrow(/opaque id/);
      await expect(map.get(IPC_CHANNELS.AUTH_PROFILE_DELETE)?.({ profileId: bad }))
        .rejects.toThrow(/opaque id/);
    }
  });

  it('rejects a malformed domains array and a bad display name', async () => {
    await expect(map.get(IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM)?.({
      importId: UUID, domains: 'example.com',
    })).rejects.toThrow(/bounded string array/);
    await expect(map.get(IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM)?.({
      importId: UUID, domains: [42],
    })).rejects.toThrow(/bounded string array/);
    await expect(map.get(IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM)?.({
      importId: UUID, displayName: 'x'.repeat(200),
    })).rejects.toThrow(/short printable string/);
    await expect(map.get(IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM)?.({
      importId: UUID, displayName: 'bad\u0007name',
    })).rejects.toThrow(/short printable string/);
  });
});

describe('auth handlers · sender 绑定', () => {
  it('forwards the webContents id to the service', async () => {
    const calls: Calls = { begin: [], confirm: [], remove: [] };
    const map = handlers(fakeAuth(calls));
    await map.get(IPC_CHANNELS.AUTH_PROFILE_IMPORT)?.({}, eventWith(42));
    expect(calls.begin).toEqual([42]);
  });

  it('passes null when there is no event — the service then refuses', async () => {
    const calls: Calls = { begin: [], confirm: [], remove: [] };
    const map = handlers(fakeAuth(calls));
    await map.get(IPC_CHANNELS.AUTH_PROFILE_IMPORT)?.({});
    expect(calls.begin).toEqual([null]);
  });

  it('forwards the picked domains on confirm', async () => {
    const calls: Calls = { begin: [], confirm: [], remove: [] };
    const map = handlers(fakeAuth(calls));
    await map.get(IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM)?.(
      { importId: UUID, domains: ['example.com'] },
      eventWith(7),
    );
    expect(calls.confirm).toEqual([{ senderId: 7, importId: UUID, domains: ['example.com'] }]);
  });
});

describe('auth handlers · A3 应用内登录通道', () => {
  const newCalls = (): LoginCalls => ({ start: [], complete: [], cancel: [], logout: [], deleteAccount: [] });

  it('answers a stable code on every login channel when the service is absent', async () => {
    const map = handlers(fakeAuth({ begin: [], confirm: [], remove: [] }));
    expect(await map.get(IPC_CHANNELS.AUTH_PROVIDER_LIST)?.({})).toEqual({
      available: false, providers: [], code: 'AUTH_UNAVAILABLE',
    });
    expect(await map.get(IPC_CHANNELS.AUTH_LOGIN_START)?.({ providerId: 'demo-site' }))
      .toEqual({ ok: false, code: 'AUTH_UNAVAILABLE' });
    expect(await map.get(IPC_CHANNELS.AUTH_LOGIN_COMPLETE)?.({ providerId: 'demo-site' }))
      .toEqual({ ok: false, code: 'AUTH_UNAVAILABLE' });
    expect(await map.get(IPC_CHANNELS.AUTH_LOGIN_CANCEL)?.({ providerId: 'demo-site' }))
      .toEqual({ ok: false, code: 'AUTH_UNAVAILABLE' });
    expect(await map.get(IPC_CHANNELS.AUTH_LOGOUT)?.({ profileId: UUID }))
      .toEqual({ ok: false, code: 'AUTH_UNAVAILABLE' });
  });

  it('rejects unknown keys — no URL, origin, cookie or path can ride along', async () => {
    const map = handlers(fakeAuth({ begin: [], confirm: [], remove: [] }), fakeLogin(newCalls()));
    await expect(map.get(IPC_CHANNELS.AUTH_LOGIN_START)?.({
      providerId: 'demo-site', url: 'https://evil.example/login',
    })).rejects.toThrow(/payload key not allowed/);
    await expect(map.get(IPC_CHANNELS.AUTH_LOGIN_COMPLETE)?.({
      providerId: 'demo-site', cookies: ['a=b'],
    })).rejects.toThrow(/payload key not allowed/);
    await expect(map.get(IPC_CHANNELS.AUTH_LOGIN_CANCEL)?.({
      providerId: 'demo-site', partition: 'persist:evil',
    })).rejects.toThrow(/payload key not allowed/);
    await expect(map.get(IPC_CHANNELS.AUTH_LOGOUT)?.({
      profileId: UUID, withSession: true,
    })).rejects.toThrow(/payload key not allowed/);
    await expect(map.get(IPC_CHANNELS.AUTH_PROVIDER_LIST)?.({ providerId: 'demo-site' }))
      .rejects.toThrow(/payload key not allowed/);
  });

  it('rejects anything that is not a registry provider id', async () => {
    const map = handlers(fakeAuth({ begin: [], confirm: [], remove: [] }), fakeLogin(newCalls()));
    for (const bad of ['../evil', 'C:/evil', '', 'UPPER', 'a'.repeat(65), 42, null]) {
      await expect(map.get(IPC_CHANNELS.AUTH_LOGIN_START)?.({ providerId: bad }))
        .rejects.toThrow(/registry id/);
    }
    await expect(map.get(IPC_CHANNELS.AUTH_LOGOUT)?.({ profileId: '../../evil' }))
      .rejects.toThrow(/opaque id/);
  });

  it('forwards only the providerId and answers the non-sensitive DTO', async () => {
    const calls = newCalls();
    const map = handlers(fakeAuth({ begin: [], confirm: [], remove: [] }), fakeLogin(calls));

    expect(await map.get(IPC_CHANNELS.AUTH_PROVIDER_LIST)?.({}))
      .toEqual({ available: true, providers: [PROVIDER] });
    expect(await map.get(IPC_CHANNELS.AUTH_LOGIN_START)?.({ providerId: 'demo-site' }))
      .toEqual({ ok: true, provider: PROVIDER });

    const completed = await map.get(IPC_CHANNELS.AUTH_LOGIN_COMPLETE)?.({ providerId: 'demo-site' });
    expect(completed).toMatchObject({ ok: true, replaced: false, validationStatus: 'imported', exported: 1 });
    // The renderer learns the stored profile's metadata and NOTHING else.
    expect(JSON.stringify(completed)).not.toContain('cookie.enc');
    expect(JSON.stringify(completed)).not.toContain('auth-work');

    expect(await map.get(IPC_CHANNELS.AUTH_LOGIN_CANCEL)?.({ providerId: 'demo-site' }))
      .toEqual({ ok: true });
    expect(calls).toMatchObject({ start: ['demo-site'], complete: ['demo-site'], cancel: ['demo-site'] });
  });

  it('reports a partially failed logout honestly — credentials gone, session not cleared', async () => {
    const map = handlers(fakeAuth({ begin: [], confirm: [], remove: [] }), fakeLogin(newCalls()));
    expect(await map.get(IPC_CHANNELS.AUTH_LOGOUT)?.({ profileId: UUID })).toEqual({
      ok: false, code: 'AUTH_SESSION_CLEAR_FAILED', profileRemoved: true,
    });
  });

  it('routes DELETE through the login service so an embedded account also loses its session', async () => {
    const authCalls: Calls = { begin: [], confirm: [], remove: [] };
    const loginCalls = newCalls();
    const map = handlers(fakeAuth(authCalls), fakeLogin(loginCalls));
    expect(await map.get(IPC_CHANNELS.AUTH_PROFILE_DELETE)?.({ profileId: UUID })).toEqual({ ok: true });
    expect(loginCalls.deleteAccount).toEqual([UUID]);
    // The raw service must NOT also run: that would be a second, silent path.
    expect(authCalls.remove).toEqual([]);
  });
});
