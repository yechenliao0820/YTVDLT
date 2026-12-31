/**
 * A3 · 登录窗口与独立 Session 的 Electron 适配器（D-346）。
 *
 * 这是认证链路里第二个 `import 'electron'` 的地方（另一个是 `safe-storage.ts`），
 * 所以它只做接线：安全判定全部来自 `auth/` 下的纯函数。
 *
 * 边界（与主窗口彻底隔离）：
 *   - 每个 Provider 一个 `persist:` Session Partition，**不用默认 Session**、
 *     不与主窗口共享；
 *   - **不加载主应用 Preload Bridge**（没有 `preload`），`nodeIntegration: false`、
 *     `contextIsolation: true`、`sandbox: true`；
 *   - 权限双门 deny-all；弹窗一律拒绝；下载一律拒绝；
 *   - 导航（含服务端重定向与子框架）只允许 Provider 登记的 https 来源——
 *     用 Electron 45 的新签名读 `details.url`，不碰已 `@deprecated` 的位置参数。
 */
import { BrowserWindow, session as electronSession, type Session } from 'electron';
import { isOriginAllowed } from '../auth/auth-provider-registry.js';
import type { AuthCode } from '../auth/auth-constants.js';
import type { AuthLoginSessionPort, AuthLoginWindowSpec } from '../auth/auth-login-service.js';
import type { SessionCookie } from '../auth/cookie-export.js';
import type { AuthResult } from '../auth/auth-service.js';

interface NavigationDetails {
  readonly url: string;
  preventDefault(): void;
}

/**
 * D-351 · diagnostic sink for refused navigations.
 *
 * A blocked navigation used to be completely silent: the login page simply
 * stopped advancing and neither the log nor the UI said why. Bilibili's QR flow
 * is exactly that failure (the post-confirm hop went to an origin that was not
 * declared), and it cost a real support round-trip. Only the origin and the
 * path are logged — the crossDomain hop carries `ticket` / session material in
 * its query string, which must never reach a log file.
 */
export interface AuthSessionLog {
  warn(event: string, payload: Record<string, unknown>): void;
}

/** `origin + pathname`, never the query / fragment. */
function safeLocation(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '<unparseable>';
  }
}

const WINDOW_WIDTH = 1024;
const WINDOW_HEIGHT = 768;

function ok(): AuthResult<null> {
  return { ok: true, value: null };
}

function failure(code: AuthCode): AuthResult<null> {
  return { ok: false, code };
}

export function createElectronAuthSessionPort(log?: AuthSessionLog): AuthLoginSessionPort {
  const windows = new Map<string, BrowserWindow>();
  // D-370: `harden` is idempotent per Session. Re-registering `will-download`
  // on every open() accumulated one listener per login (and eventually tripped
  // MaxListenersExceededWarning), because close() only destroys the window.
  const hardened = new WeakSet<Session>();

  const sessionOf = (partition: string): Session => electronSession.fromPartition(partition, { cache: false });

  /** Deny everything a website could ask for, and anything it could write to disk. */
  const harden = (ses: Session): void => {
    if (hardened.has(ses)) return;
    hardened.add(ses);
    ses.setPermissionRequestHandler((_webContents, _permission, callback) => { callback(false); });
    ses.setPermissionCheckHandler(() => false);
    ses.on('will-download', (event) => { event.preventDefault(); });
  };

  const isOpen = (partition: string): boolean => {
    const win = windows.get(partition);
    return win !== undefined && !win.isDestroyed();
  };

  return {
    isOpen,

    async open(spec: AuthLoginWindowSpec) {
      if (isOpen(spec.partition)) return failure('AUTH_LOGIN_ACTIVE');
      let ses: Session;
      let win: BrowserWindow;
      try {
        ses = sessionOf(spec.partition);
        harden(ses);
        win = new BrowserWindow({
          width: WINDOW_WIDTH,
          height: WINDOW_HEIGHT,
          show: true,
          autoHideMenuBar: true,
          title: spec.title,
          webPreferences: {
            session: ses,
            // No `preload`: the login page must never see the app's IPC bridge.
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            experimentalFeatures: false,
            webviewTag: false,
            navigateOnDragDrop: false,
            spellcheck: false,
          },
        });
      } catch {
        return failure('AUTH_LOGIN_WINDOW_FAILED');
      }

      windows.set(spec.partition, win);
      // D-378: a late 'closed' from an OLD window must not erase a newer one
      // registered under the same partition (close() → reopen can beat the
      // asynchronous 'closed' event; unconditional delete made isOpen lie).
      win.on('closed', () => { if (windows.get(spec.partition) === win) windows.delete(spec.partition); });

      const guard = (details: NavigationDetails): void => {
        if (isOriginAllowed(spec.allowedNavigationOrigins, details.url)) return;
        details.preventDefault();
        // D-351: speak up. A silently refused navigation is indistinguishable
        // from a page that hung, and that is the whole of this bug's symptom.
        log?.warn('navigation refused', {
          provider: spec.partition,
          target: safeLocation(details.url),
        });
      };
      win.webContents.on('will-navigate', guard);
      win.webContents.on('will-redirect', guard);
      win.webContents.on('will-frame-navigate', guard);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

      try {
        await win.loadURL(spec.loginUrl);
      } catch {
        // A blocked or failed first load leaves the window up with the error
        // page: the user can retry there or cancel, and the caller still gets
        // a window it can close.
      }
      return ok();
    },

    async close(partition: string) {
      const win = windows.get(partition);
      windows.delete(partition);
      if (win !== undefined && !win.isDestroyed()) win.destroy();
    },

    async readCookies(partition: string) {
      try {
        const cookies = await sessionOf(partition).cookies.get({});
        const narrow: SessionCookie[] = cookies.map((cookie) => ({
          name: cookie.name,
          value: cookie.value,
          ...(cookie.domain === undefined ? {} : { domain: cookie.domain }),
          ...(cookie.hostOnly === undefined ? {} : { hostOnly: cookie.hostOnly }),
          ...(cookie.path === undefined ? {} : { path: cookie.path }),
          ...(cookie.secure === undefined ? {} : { secure: cookie.secure }),
          ...(cookie.httpOnly === undefined ? {} : { httpOnly: cookie.httpOnly }),
          ...(cookie.session === undefined ? {} : { session: cookie.session }),
          ...(cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
        }));
        return { ok: true as const, value: narrow };
      } catch {
        return { ok: false as const, code: 'AUTH_SESSION_READ_FAILED' };
      }
    },

    async flush(partition: string) {
      // Cookies are only written to disk every 30 s / 512 operations, so a
      // session that must survive a restart has to be flushed explicitly.
      await sessionOf(partition).cookies.flushStore();
    },

    async clear(partition: string) {
      try {
        const ses = sessionOf(partition);
        await ses.clearStorageData();
        await ses.clearCache();
        await ses.cookies.flushStore();
        return ok();
      } catch {
        return failure('AUTH_SESSION_CLEAR_FAILED');
      }
    },
  };
}
