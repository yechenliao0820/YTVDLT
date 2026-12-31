/**
 * D-346 · A3 两个新适配器的契约测试（`electron-auth-session.ts` / `auth-validation-probe.ts`）。
 *
 * 登录窗口是整个认证链路里安全边界最密集的地方，所以这里断言的是**契约**：
 *   - 独立 `persist:` Partition、不用默认 Session；
 *   - 无 preload、`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`；
 *   - 权限双门 deny-all、弹窗全拒、下载全拒；
 *   - 导航（含重定向与子框架）只放行登记来源，且**读 `details.url`**（Electron 45
 *     新签名），不碰已 `@deprecated` 的位置参数；
 *   - 探测只走 `http-policy` 那一跳，Cookie 头永远到不了第二个来源。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeSession {
  setPermissionRequestHandler: ReturnType<typeof vi.fn>;
  setPermissionCheckHandler: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  clearStorageData: ReturnType<typeof vi.fn>;
  clearCache: ReturnType<typeof vi.fn>;
  cookies: { get: ReturnType<typeof vi.fn>; flushStore: ReturnType<typeof vi.fn> };
}

interface FakeWindow {
  readonly options: Record<string, unknown>;
  readonly webContentsListeners: Array<[string, (details: { url: string; preventDefault(): void }) => void]>;
  readonly windowOpenHandlers: Array<(details: { url: string }) => unknown>;
  readonly windowEvents: Record<string, Array<() => void>>;
  loaded: string | null;
  destroyed: boolean;
  isDestroyed(): boolean;
  destroy(): void;
}

const state = vi.hoisted(() => ({
  windows: [] as unknown[],
  sessions: new Map<string, unknown>(),
  fromPartitionCalls: [] as unknown[][],
}));

vi.mock('electron', () => {
  class FakeBrowserWindow {
    readonly options: Record<string, unknown>;
    readonly webContentsListeners: Array<[string, (details: { url: string; preventDefault(): void }) => void]> = [];
    readonly windowOpenHandlers: Array<(details: { url: string }) => unknown> = [];
    readonly windowEvents: Record<string, Array<() => void>> = {};
    loaded: string | null = null;
    destroyed = false;

    constructor(options: Record<string, unknown>) {
      this.options = options;
      state.windows.push(this);
    }

    readonly webContents = {
      on: (event: string, listener: (details: { url: string; preventDefault(): void }) => void) => {
        this.webContentsListeners.push([event, listener]);
      },
      setWindowOpenHandler: (handler: (details: { url: string }) => unknown) => {
        this.windowOpenHandlers.push(handler);
      },
    };

    on(event: string, listener: () => void): this {
      (this.windowEvents[event] ??= []).push(listener);
      return this;
    }

    isDestroyed(): boolean { return this.destroyed; }

    destroy(): void {
      this.destroyed = true;
      for (const listener of this.windowEvents['closed'] ?? []) listener();
    }

    async loadURL(url: string): Promise<void> { this.loaded = url; }
  }

  return {
    BrowserWindow: FakeBrowserWindow,
    session: {
      fromPartition: (partition: string, options?: unknown) => {
        state.fromPartitionCalls.push([partition, options]);
        let ses = state.sessions.get(partition) as FakeSession | undefined;
        if (ses === undefined) {
          ses = {
            setPermissionRequestHandler: vi.fn(),
            setPermissionCheckHandler: vi.fn(),
            on: vi.fn(),
            clearStorageData: vi.fn(async () => undefined),
            clearCache: vi.fn(async () => undefined),
            cookies: { get: vi.fn(async () => []), flushStore: vi.fn(async () => undefined) },
          };
          state.sessions.set(partition, ses);
        }
        return ses;
      },
    },
  };
});

vi.mock('../../apps/desktop/src/main/adapters/http-policy.js', () => ({
  fetchFollowingRedirects: vi.fn(),
  publicHttpsOnly: {
    allow: () => true,
    allowResolvedAddress: (address: string) => !address.startsWith('127.'),
  },
}));

import { createElectronAuthSessionPort } from '../../apps/desktop/src/main/adapters/electron-auth-session.js';
import { createAuthValidationProbe } from '../../apps/desktop/src/main/adapters/auth-validation-probe.js';
import { fetchFollowingRedirects } from '../../apps/desktop/src/main/adapters/http-policy.js';

const SPEC = {
  partition: 'persist:ytvdlt-auth-v1-demo-site',
  loginUrl: 'https://accounts.demo.example/login',
  allowedNavigationOrigins: ['https://accounts.demo.example', 'https://idp.example'],
  title: 'Demo Site',
};

function sessionOf(partition = SPEC.partition): FakeSession {
  return state.sessions.get(partition) as FakeSession;
}

function windowOf(): FakeWindow {
  return state.windows[state.windows.length - 1] as FakeWindow;
}

beforeEach(() => {
  state.windows.length = 0;
  state.sessions.clear();
  state.fromPartitionCalls.length = 0;
  vi.mocked(fetchFollowingRedirects).mockReset();
});

describe('electron auth session adapter · 窗口加固', () => {
  it('uses its own persist: partition and never the default session', async () => {
    const port = createElectronAuthSessionPort();
    expect(await port.open(SPEC)).toEqual({ ok: true, value: null });
    expect(state.fromPartitionCalls).toEqual([[SPEC.partition, { cache: false }]]);
    expect(windowOf().options['webPreferences']).toMatchObject({ session: sessionOf() });
  });

  it('builds a window with no preload bridge, no node, isolation and sandbox on', async () => {
    const port = createElectronAuthSessionPort();
    await port.open(SPEC);
    const prefs = windowOf().options['webPreferences'] as Record<string, unknown>;
    expect(prefs).toMatchObject({
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
    });
    // No preload at all: the login page can never reach the app's IPC bridge.
    expect('preload' in prefs).toBe(false);
    expect('partition' in prefs).toBe(false);
  });

  it('denies every permission request, every permission check and every download', async () => {
    const port = createElectronAuthSessionPort();
    await port.open(SPEC);
    const ses = sessionOf();

    const requestHandler = ses.setPermissionRequestHandler.mock.calls[0]?.[0] as (
      webContents: unknown, permission: string, callback: (granted: boolean) => void,
    ) => void;
    const callback = vi.fn();
    requestHandler({}, 'media', callback);
    expect(callback).toHaveBeenCalledWith(false);

    const checkHandler = ses.setPermissionCheckHandler.mock.calls[0]?.[0] as () => boolean;
    expect(checkHandler()).toBe(false);

    const downloadHandler = ses.on.mock.calls.find((call) => call[0] === 'will-download')?.[1] as
      ((event: { preventDefault(): void }) => void) | undefined;
    const event = { preventDefault: vi.fn() };
    downloadHandler?.(event);
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it('denies every popup and guards navigation, redirects and sub-frames by details.url', async () => {
    const port = createElectronAuthSessionPort();
    await port.open(SPEC);
    const win = windowOf();

    expect(win.windowOpenHandlers[0]?.({ url: 'https://idp.example/popup' })).toEqual({ action: 'deny' });

    const guarded = win.webContentsListeners.filter(([event]) =>
      event === 'will-navigate' || event === 'will-redirect' || event === 'will-frame-navigate');
    expect(guarded.map(([event]) => event).sort())
      .toEqual(['will-frame-navigate', 'will-navigate', 'will-redirect']);

    for (const [, guard] of guarded) {
      const allowed = { url: 'https://idp.example/authorize?x=1', preventDefault: vi.fn() };
      guard(allowed);
      expect(allowed.preventDefault).not.toHaveBeenCalled();

      for (const url of [
        'https://evil.example/', 'http://accounts.demo.example/', 'file:///C:/Windows',
        'data:text/html,<script>1</script>', 'about:blank', 'not a url',
      ]) {
        const blocked = { url, preventDefault: vi.fn() };
        guard(blocked);
        expect(blocked.preventDefault, url).toHaveBeenCalled();
      }
    }
  });

  /**
   * D-351 · a refused navigation must leave a trace, without leaking the URL.
   *
   * The Bilibili QR failure was invisible for exactly one reason: `preventDefault`
   * was the only thing that happened. The log line names the origin + path; the
   * query string (tickets, session material) never reaches the log file.
   */
  it('logs a refused navigation with the origin and path only', async () => {
    const warn = vi.fn();
    const port = createElectronAuthSessionPort({ warn });
    await port.open(SPEC);
    const [, guard] = windowOf().webContentsListeners.find(([event]) => event === 'will-navigate') as [
      string, (details: { url: string; preventDefault(): void }) => void,
    ];
    guard({
      url: 'https://passport.biligame.com/x/passport-login/web/crossDomain?ticket=SECRET&gourl=x',
      preventDefault: vi.fn(),
    });
    expect(warn).toHaveBeenCalledTimes(1);
    const [event, payload] = warn.mock.calls[0] as [string, Record<string, unknown>];
    expect(event).toBe('navigation refused');
    expect(payload['target']).toBe('https://passport.biligame.com/x/passport-login/web/crossDomain');
    expect(JSON.stringify(payload)).not.toContain('SECRET');
  });

  it('opens the declared login url and reports a second window for the same partition', async () => {    const port = createElectronAuthSessionPort();
    await port.open(SPEC);
    expect(windowOf().loaded).toBe(SPEC.loginUrl);
    expect(port.isOpen(SPEC.partition)).toBe(true);
    expect(await port.open(SPEC)).toEqual({ ok: false, code: 'AUTH_LOGIN_ACTIVE' });
  });

  it('closes and re-opens, and a closed window is no longer "open"', async () => {
    const port = createElectronAuthSessionPort();
    await port.open(SPEC);
    await port.close(SPEC.partition);
    expect(windowOf().destroyed).toBe(true);
    expect(port.isOpen(SPEC.partition)).toBe(false);
    expect((await port.open(SPEC)).ok).toBe(true);
  });

  it('D-378: a late "closed" from the previous window never erases the newly opened one', async () => {
    const port = createElectronAuthSessionPort();
    await port.open(SPEC);
    const first = windowOf();
    await port.close(SPEC.partition);
    expect((await port.open(SPEC)).ok).toBe(true);
    const second = windowOf();
    expect(second).not.toBe(first);
    // Electron can deliver the old window's 'closed' after the new window was
    // registered under the same partition: replay it and the new one must stay.
    for (const listener of first.windowEvents['closed'] ?? []) listener();
    expect(port.isOpen(SPEC.partition)).toBe(true);
    expect(await port.open(SPEC)).toEqual({ ok: false, code: 'AUTH_LOGIN_ACTIVE' });
  });
});

describe('electron auth session adapter · Cookie 读写与清理', () => {
  it('reads the whole partition and hands back only the narrow cookie slice', async () => {
    const port = createElectronAuthSessionPort();
    await port.open(SPEC);
    sessionOf().cookies.get.mockResolvedValueOnce([
      {
        name: 'sid', value: 'abc', domain: '.demo.example', hostOnly: false, path: '/',
        secure: true, httpOnly: true, session: true, sameSite: 'lax',
      },
      { name: 'bare', value: 'v', sameSite: 'unspecified' },
    ]);
    expect(await port.readCookies(SPEC.partition)).toEqual({
      ok: true,
      value: [
        {
          name: 'sid', value: 'abc', domain: '.demo.example', hostOnly: false, path: '/',
          secure: true, httpOnly: true, session: true,
        },
        { name: 'bare', value: 'v' },
      ],
    });
    expect(sessionOf().cookies.get).toHaveBeenCalledWith({});
  });

  it('maps a failed read to a stable code (no path, no value)', async () => {
    const port = createElectronAuthSessionPort();
    await port.open(SPEC);
    sessionOf().cookies.get.mockRejectedValueOnce(new Error('EPERM C:/secret/path'));
    expect(await port.readCookies(SPEC.partition)).toEqual({
      ok: false, code: 'AUTH_SESSION_READ_FAILED',
    });
  });

  it('signing out clears cookies, storage and cache, then flushes', async () => {
    const port = createElectronAuthSessionPort();
    await port.open(SPEC);
    expect(await port.clear(SPEC.partition)).toEqual({ ok: true, value: null });
    const ses = sessionOf();
    expect(ses.clearStorageData).toHaveBeenCalledTimes(1);
    expect(ses.clearCache).toHaveBeenCalledTimes(1);
    expect(ses.cookies.flushStore).toHaveBeenCalledTimes(1);
  });

  it('maps a failed clear to a stable code', async () => {
    const port = createElectronAuthSessionPort();
    await port.open(SPEC);
    sessionOf().clearStorageData.mockRejectedValueOnce(new Error('EBUSY'));
    expect(await port.clear(SPEC.partition)).toEqual({
      ok: false, code: 'AUTH_SESSION_CLEAR_FAILED',
    });
  });

  it('flushes the cookie store so a session can survive a restart', async () => {
    const port = createElectronAuthSessionPort();
    await port.open(SPEC);
    await port.flush(SPEC.partition);
    expect(sessionOf().cookies.flushStore).toHaveBeenCalledTimes(1);
  });
});

describe('auth validation probe adapter', () => {
  const URL = 'https://www.demo.example/account';

  it('sends one GET with the cookie header, pins the policy to that exact url and drops the body', async () => {
    const cancel = vi.fn(async () => undefined);
    vi.mocked(fetchFollowingRedirects).mockResolvedValueOnce({
      status: 200,
      body: { cancel },
    } as unknown as Response);

    const outcome = await createAuthValidationProbe().probe({ url: URL, cookieHeader: 'sid=abc' });
    expect(outcome).toEqual({ kind: 'status', status: 200 });
    expect(cancel).toHaveBeenCalled();

    const [url, init, policy] = vi.mocked(fetchFollowingRedirects).mock.calls[0] ?? [];
    expect(url).toBe(URL);
    expect(init).toMatchObject({ method: 'GET', headers: { cookie: 'sid=abc', accept: '*/*' } });
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
    const allow = (policy as { allow: (raw: string) => boolean }).allow;
    expect(allow(URL)).toBe(true);
    // A redirect to ANY other url is refused, so the Cookie header never leaves.
    expect(allow('https://idp.example/')).toBe(false);
    expect(allow('http://www.demo.example/account')).toBe(false);
    const guard = (policy as { allowResolvedAddress?: (address: string) => boolean }).allowResolvedAddress;
    expect(guard?.('93.184.216.34')).toBe(true);
    expect(guard?.('127.0.0.1')).toBe(false);
  });

  it('separates our own policy refusal from "the site did not answer"', async () => {
    vi.mocked(fetchFollowingRedirects).mockRejectedValueOnce(
      new Error('blocked outbound URL at hop 1: https://idp.example/'),
    );
    expect(await createAuthValidationProbe().probe({ url: URL, cookieHeader: '' }))
      .toEqual({ kind: 'blocked' });

    vi.mocked(fetchFollowingRedirects).mockRejectedValueOnce(new Error('ECONNREFUSED 93.184.216.34:443'));
    expect(await createAuthValidationProbe().probe({ url: URL, cookieHeader: '' }))
      .toEqual({ kind: 'unavailable' });

    vi.mocked(fetchFollowingRedirects).mockRejectedValueOnce(new Error('The operation was aborted'));
    expect(await createAuthValidationProbe().probe({ url: URL, cookieHeader: '' }))
      .toEqual({ kind: 'unavailable' });
  });
});
