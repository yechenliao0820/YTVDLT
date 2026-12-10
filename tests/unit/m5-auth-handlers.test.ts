/**
 * D-342 · A1 认证域 IPC handler。
 *
 * 断言的是通道层的边界：payload 白名单、id 形状、**不接受任何路径**、
 * sender 绑定，以及 `deps.auth` 缺席时的稳定码。
 */
import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '@ytvdlt/shared';
import { createAuthHandlers } from '../../apps/desktop/src/main/m5-auth-handlers.js';
import type { AuthPortLike } from '../../apps/desktop/src/main/m5-auth-handlers.js';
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

function handlers(auth?: AuthPortLike) {
  const ctx = {
    deps: { ...(auth === undefined ? {} : { auth }) } as unknown as M5ChannelDeps,
    precheck: {} as unknown as M5PrecheckScope,
  } satisfies M5HandlerContext;
  return createAuthHandlers(ctx);
}

function eventWith(id: number): unknown {
  return { sender: { id } };
}

describe('auth handlers · 注册与降级', () => {
  it('registers exactly the four auth channels', () => {
    const map = handlers(fakeAuth({ begin: [], confirm: [], remove: [] }));
    expect([...map.keys()].sort()).toEqual([
      IPC_CHANNELS.AUTH_PROFILE_DELETE,
      IPC_CHANNELS.AUTH_PROFILE_IMPORT,
      IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM,
      IPC_CHANNELS.AUTH_PROFILE_LIST,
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
