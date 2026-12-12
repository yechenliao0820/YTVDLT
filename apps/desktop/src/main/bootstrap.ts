/**
 * Bootstrap — window / tray / IPC registration (M5-0).
 *
 * `electron` is INJECTED (`ElectronLike`) rather than imported, for the same
 * reason `tray.ts` and `preload/bridge.ts` are: this environment has no Electron
 * binary (D-39), and a module that cannot even be imported cannot be tested.
 * `electron-entry.ts` is the only file that touches the real `electron` module.
 *
 * What is real here (and tested with fakes):
 *   - single-instance lock + second-instance focus/prefill (A-4.1-02);
 *   - registering EVERY gateway channel on `ipcMain.handle`;
 *   - a hardened BrowserWindow (contextIsolation, no nodeIntegration, sandbox);
 *   - tray icon + menu rebuilt from the M4 `buildTrayMenu()` model;
 *   - close-to-tray policy and the "quit only when idle" rule.
 *
 * What is NOT here: engine / verifier construction (packaging-block N1:
 * `createHost` injected) and the page-trust / IPC-sender / prefill / language
 * helpers — those live in `bootstrap-trust.ts` (S1, D-314), re-exported below.
 */
import { IPC_CHANNELS } from '@ytvdlt/shared';
import type { M5Host } from './m5-host.js';
import { buildTrayMenu, trayTooltip, shouldHideToTray, canQuit, type TrayStats } from './tray.js';
import { buildAppMenu } from './app-menu.js';
import {
  isTrustedLocalPage,
  assertTrustedIpcSender,
  pageUrlWithPrefill,
  withLocale,
  resolveStartupLanguage,
  deepLinkFromArgv,
  readRawLanguage,
} from './bootstrap-trust.js';

// D-314: moved to bootstrap-trust.ts (move-only). Re-exported so the module
// surface of bootstrap.js is unchanged for every existing importer.
export {
  isTrustedLocalPage,
  assertTrustedIpcSender,
  pageUrlWithPrefill,
  withLocale,
  resolveStartupLanguage,
  deepLinkFromArgv,
} from './bootstrap-trust.js';

export interface BrowserWindowOptionsLike {
  readonly width: number;
  readonly height: number;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly show: boolean;
  readonly backgroundColor: string;
  /** 0.2.1 (D-97): optional window/taskbar icon (`.ico` path). */
  readonly icon?: string;
  readonly webPreferences: {
    readonly preload: string;
    readonly contextIsolation: true;
    readonly nodeIntegration: false;
    readonly sandbox: true;
    readonly webSecurity: true;
  };
}

export interface WebContentsLike {
  loadURL(url: string): Promise<void>;
  on(event: string, listener: () => void): void;
  /** D-91: optional so the unit-test fake needs no change; real Electron has it. */
  executeJavaScript?(code: string): Promise<unknown>;
  /** D-137 (F-04): optional for the same reason; absent = no new-window policy. */
  setWindowOpenHandler?(
    handler: (details: { readonly url: string }) => { readonly action: 'deny' },
  ): void;
}

export interface BrowserWindowLike {
  readonly webContents: WebContentsLike;
  on(event: string, listener: () => void): void;
  show(): void;
  focus(): void;
  isMinimized(): boolean;
  restore(): void;
  hide(): void;
  destroy(): void;
  /** D-106: optional so the unit-test fake stays valid without an Electron binary. */
  isFullScreen?(): boolean;
  setFullScreen?(flag: boolean): void;
}

export interface TrayLike {
  setToolTip(text: string): void;
  setContextMenu(menu: unknown): void;
  on(event: string, listener: () => void): void;
  destroy(): void;
}

export interface MenuItemLike {
  readonly id?: string;
  readonly label?: string;
  readonly role?: string;
  readonly accelerator?: string;
  readonly type?: 'normal' | 'separator' | 'submenu';
  readonly enabled?: boolean;
  readonly submenu?: readonly MenuItemLike[];
  readonly click?: () => void;
}

export interface ElectronLike {
  readonly app: {
    whenReady(): Promise<void>;
    on(event: string, listener: (...args: never[]) => void): void;
    quit(): void;
    requestSingleInstanceLock(): boolean;
    getVersion(): string;
    getPath(name: string): string;
    /**
     * D-147: OS locale for the one-time first-launch language detection.
     * Optional so the existing unit-test fake stays valid; the real Electron
     * app always has it, and it is reliable after `whenReady()` (the only
     * place `bootstrap` reads it).
     */
    getLocale?(): string;
    readonly isPackaged: boolean;
  };
  readonly ipcMain: {
    handle(channel: string, listener: (event: unknown, payload: unknown) => unknown): void;
  };
  readonly BrowserWindow: new (options: BrowserWindowOptionsLike) => BrowserWindowLike;
  readonly nativeTheme: {
    readonly shouldUseDarkColors: boolean;
    on(event: string, listener: () => void): void;
  };
  readonly Tray: new (iconPath: string) => TrayLike;
  readonly Menu: {
    buildFromTemplate(template: readonly MenuItemLike[]): unknown;
    /** Optional so the unit-test fake (buildFromTemplate only) stays valid. */
    setApplicationMenu?(menu: unknown): void;
  };
  readonly clipboard: {
    readText(): string;
  };
  /**
   * D-170: the default session is where Chromium asks "may this page use the
   * camera / mic / notifications / clipboard-read / geolocation?". Nothing in
   * this app needs any of them, and no handler was installed — Electron's
   * default is to grant some of them. Optional so the existing unit-test fake
   * stays valid.
   */
  readonly session?: {
    readonly defaultSession: {
      setPermissionRequestHandler?(handler: (contents: unknown, permission: string, callback: (granted: boolean) => void) => void): void;
      setPermissionCheckHandler?(handler: (contents: unknown, permission: string) => boolean): void;
    };
  };
}

/**
 * Minimal logging seam for the tray-creation path (`createTrayWithFallback`).
 *
 * The signatures MIRROR the real `Logger` from `@ytvdlt/core`
 * (`error(scope, event, fields?)`), so `electron-entry` can pass its Logger
 * without any adapter; the `void` returns keep every call fire-and-forget here
 * — a broken log sink must never abort start-up — while the real Logger's
 * `Promise<void>` returns stay structurally assignable.
 *
 * That "never abort start-up" promise is ENFORCED at the call site, not
 * assumed from the types: `logTrayFailure` guards both a synchronous throw and
 * a rejected-promise return, degrading to a minimal console.error (post-D-220
 * review audit — the same contract electron-entry's `forwardLog` upholds for
 * the real Logger). Unit-tested with a rejecting and a throwing fake.
 */
export interface TrayLogger {
  error(scope: string, message: string, fields?: Record<string, unknown>): void;
  warn(scope: string, message: string, fields?: Record<string, unknown>): void;
  info(scope: string, message: string, fields?: Record<string, unknown>): void;
}

export interface BootstrapOptions {
  /** `file://.../pages/queue/index.html` (dev) or `app://…` (packaged). */
  readonly pageUrl: string;
  readonly preloadPath: string;
  readonly trayIconPath: string;
  /** `process.argv` at launch; only `--url=` matters here. */
  readonly argv: readonly string[];
  /** Builds the assembled host; injected so the packaging block owns engine wiring. */
  readonly createHost: () => Promise<M5Host>;
  /** Live counters for the tray menu; defaults to zeros. */
  readonly trayStats?: () => TrayStats;
  /** Called when the OS theme / accent changes (A-4.4-20 "跟随系统"). */
  readonly onSystemAppearanceChanged?: () => void;
  /**
   * D-88: private-mode cleanup hook. Fired on window close (which also covers
   * quitting) so the host can drop the task snapshot. Fire-and-forget here; the
   * desktop entry additionally guards `before-quit` to let it finish.
   */
  readonly onWindowClose?: () => Promise<void> | void;
  /**
   * Delivery report 五-1: the packaged build hit a tray-creation failure that
   * the old single-try `catch {}` swallowed without ONE log line, so the root
   * cause stayed unknown. Every attempt of `createTrayWithFallback()` now logs
   * through this logger; when it is absent (unit tests, dev runs without one)
   * the code degrades to `console.error` so nothing is ever silent again.
   */
  readonly logger?: TrayLogger;
  readonly platform?: string;
}

export interface BootstrapHandle {
  readonly host: M5Host;
  readonly window: BrowserWindowLike;
  readonly tray: TrayLike | null;
  readonly registeredChannels: readonly string[];
  showWindow(): void;
  dispose(): void;
}

const EMPTY_STATS: TrayStats = { active: 0, pending: 0, completed: 0, failed: 0 };

export async function bootstrap(electron: ElectronLike, options: BootstrapOptions): Promise<BootstrapHandle | null> {
  const { app, ipcMain, BrowserWindow, nativeTheme, Tray, Menu } = electron;
  const platform = options.platform ?? 'win32';

  // 1. Single instance: a second launch focuses the window and prefills the URL.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return null;
  }

  await app.whenReady();

  const host = await options.createHost();

  // D-85: read the persisted language before the first page load. The unit-test
  // fake returns `{}`, which deliberately falls back to Chinese.
  //
  // D-147: `''` is the factory sentinel "language not determined yet". On the
  // FIRST launch, detect once from the OS locale (`app.getLocale()`, reliable
  // after `whenReady()`) and write the concrete value back through the SAME
  // SETTINGS_SET path the settings page uses — awaited, so the store is
  // durable BEFORE the first loadURL and `menuLocale`, the `?lang=` pin, the
  // app menu and the context menu all follow the detected value. A concrete
  // stored value — the user's manual switch in particular — is never
  // re-detected and never rewritten; every later reader (did-finish-load
  // below included) sees exactly that persisted choice.
  let menuLocale: 'zh-CN' | 'en';
  const rawLanguage = readRawLanguage(host);
  if (rawLanguage === '') {
    const systemLocale = typeof app.getLocale === 'function' ? app.getLocale() : '';
    const detected = resolveStartupLanguage('', systemLocale);
    try {
      await host.gateway.dispatch(IPC_CHANNELS.SETTINGS_SET, { language: detected });
    } catch {
      // A failed first-launch write must not abort start-up: this session
      // still runs with the detected value and the sentinel stays in config,
      // so the NEXT launch retries the write.
    }
    menuLocale = detected;
  } else {
    const appearance = typeof host.appearance === 'function' ? await host.appearance() : null;
    menuLocale = appearance?.language === 'en' ? 'en' : 'zh-CN';
  }
  const launchUrl = withLocale(options.pageUrl, menuLocale);

  // 2. Register every channel of the merged gateway (M3 + M5).
  // D-137 (F-04): `_event` used to be discarded, so ANY webContents/frame that
  // somehow obtained the bridge could invoke a sensitive channel. The window is
  // created in step 3, so the guard reads it through a reference that is set
  // before the first page load; registration ORDER and channel SET stay intact.
  const registeredChannels: string[] = [];
  let windowRef: BrowserWindowLike | null = null;
  const guarded = (event: unknown): void => {
    assertTrustedIpcSender(event, windowRef, options.pageUrl);
  };
  host.gateway.registerAll({
    register(channel, handler) {
      ipcMain.handle(channel, (event, payload) => {
        guarded(event);
        // D-342: the event travels down to the handler so an import ticket can
        // bind to the webContents that started it.
        return handler(payload, event);
      });
      registeredChannels.push(channel);
    },
  });

  // 3. Hardened window: no node integration, isolated context, sandboxed.
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    // 0.2.1 (D-97): pin the window/taskbar icon as well. A packaged build inherits
    // the exe icon, but a dev run (`electron .`) would otherwise show the stock
    // Electron atom — the same visual bug as a stale desktop shortcut.
    icon: options.trayIconPath,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0e1720' : '#eef2f6',
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  windowRef = window;

  // D-137 (F-04): keep the renderer on a trusted LOCAL page. A compromised
  // page must not be able to navigate this window (which still holds the
  // preload bridge) to a remote origin, and must not open new windows with it.
  // `webContents.loadURL()` (menu navigation, `--url` prefill) does NOT emit
  // `will-navigate`, so those paths are unaffected. External links are opened
  // by the main process through `shell.openExternal`, never by the renderer.
  window.webContents.on('will-navigate', ((event: { preventDefault(): void }, url: string) => {
    if (!isTrustedLocalPage(url, options.pageUrl)) event.preventDefault();
  }) as () => void);
  window.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));

  // D-170: deny every permission request and every synchronous permission
  // check. A local page has no business asking for the camera, the microphone,
  // geolocation, clipboard-read or OS notifications, and `YTVDLT` never calls
  // `Notification` from the renderer (notifications are native, main-side).
  // Denying at the session level is the only place that covers every frame.
  // D-198: when the surface provides no session these gates are silently
  // skipped (only unit-test fakes do that); the production surface wires the
  // real `session.defaultSession` in electron-entry.ts.
  const defaultSession = electron.session?.defaultSession;
  defaultSession?.setPermissionRequestHandler?.((_contents, _permission, callback) => { callback(false); });
  defaultSession?.setPermissionCheckHandler?.(() => false);

  window.webContents.on('context-menu', ((_event: unknown, params: {
    isEditable: boolean;
    editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean };
  }) => {
    if (!params.isEditable) return;
    const labels: readonly [string, string, string, string] = menuLocale === 'en'
      ? ['Cut', 'Copy', 'Paste', 'Select all']
      : ['剪切', '复制', '粘贴', '全选'];
    const menu = Menu.buildFromTemplate([
      { label: labels[0], role: 'cut', enabled: params.editFlags.canCut },
      { label: labels[1], role: 'copy', enabled: params.editFlags.canCopy },
      { label: labels[2], role: 'paste', enabled: params.editFlags.canPaste },
      { type: 'separator' },
      { label: labels[3], role: 'selectAll', enabled: params.editFlags.canSelectAll },
    ]) as { popup(options: { window: BrowserWindowLike }): void };
    menu.popup({ window });
  }) as () => void);

  // D-106: ONE fullscreen authority. Every renderer page and the 视图 menu
  // ask this handler; enter/leave events push the resulting state back so the
  // visible button always says the truth (and can always exit).
  const currentFullscreen = (): boolean =>
    typeof window.isFullScreen === 'function' ? window.isFullScreen() : false;
  function pushFullscreenState(flag: boolean): void {
    void Promise.resolve(window.webContents.executeJavaScript?.(
      `window.YTVDLTShell && window.YTVDLTShell.setFullscreenState(${flag === true})`,
    )).catch(() => { /* renderer not ready yet */ });
  }
  function applyFullscreen(flag: boolean): boolean {
    if (typeof window.setFullScreen === 'function') window.setFullScreen(flag);
    const actual = currentFullscreen();
    pushFullscreenState(actual);
    return actual;
  }
  ipcMain.handle(IPC_CHANNELS.WINDOW_FULLSCREEN, (event, payload) => {
    guarded(event);
    const record = payload !== null && typeof payload === 'object'
      ? payload as Record<string, unknown> : {};
    const action = record['action'] === 'get' || record['action'] === 'set'
      ? record['action'] : 'toggle';
    const current = currentFullscreen();
    if (action === 'get') return { ok: true, fullscreen: current };
    const target = action === 'set' ? record['value'] === true : !current;
    return { ok: true, fullscreen: target === current ? current : applyFullscreen(target) };
  });
  window.on('enter-full-screen', () => { pushFullscreenState(true); });
  window.on('leave-full-screen', () => { pushFullscreenState(false); });
  registeredChannels.push(IPC_CHANNELS.WINDOW_FULLSCREEN);

  const stats = options.trayStats ?? (() => EMPTY_STATS);
  let quitting = false;

  // 4. Close-to-tray: only when a tray really exists. Without this guard a
  //    failed tray creation would hide the window with no way to bring it back
  //    (D-60 fallback). When hiding, the `close` event MUST be prevented:
  //    real Electron DESTROYS the window unless preventDefault() runs, which
  //    fires `window-all-closed` -> `app.quit()` and kills running downloads
  //    instead of minimizing to the tray (D-197). While quitting — menu quit,
  //    tray quit or `dispose()` — the event is left untouched so the real
  //    quit path stays intact.
  let trayReady = false;
  window.on('close', ((event: { preventDefault(): void }) => {
    const intent = { action: 'close' as const, minimizeToTray: trayReady, active: stats().active };
    if (shouldHideToTray(intent) && !quitting) {
      event.preventDefault();
      window.hide();
    }
    // D-88: private mode clears the history on every window close (hiding to
    // the tray included). The desktop entry also guards before-quit for the
    // case where the process really exits.
    void Promise.resolve(options.onWindowClose?.()).catch(() => { /* best effort */ });
  }) as () => void);

  // 4.5 应用菜单（D-82 中文化 / D-85 跟随语言）。没有这一步 Electron 会自带
  //     英文默认菜单（File / Edit / View / Window）。语言切换会让渲染层重载
  //     页面，`did-finish-load` 时再刷一次菜单即可，无需新增 IPC 通道。
  // D-91: the Settings menu owns navigation to the settings page and the About
  // dialog. No new IPC channel — navigation uses loadURL, and About is opened
  // by calling a renderer-side function through executeJavaScript.
  const settingsPageUrl = options.pageUrl.replace(/pages[\\/]queue[\\/]index\.html/, 'pages/settings/index.html');
  function refreshAppMenu(locale: 'zh-CN' | 'en'): void {
    const appMenu: readonly MenuItemLike[] = buildAppMenu({
      showWindow: () => { showWindow(); },
      quit: () => {
        void Promise.resolve(options.onWindowClose?.()).catch(() => { /* best effort */ });
        quitting = true;
        app.quit();
      },
      platform,
      locale,
      openSettings: () => {
        void window.webContents.loadURL(withLocale(settingsPageUrl, menuLocale));
      },
      openQueue: () => {
        void window.webContents.loadURL(withLocale(options.pageUrl, menuLocale));
      },
      openAbout: () => {
        void window.webContents.executeJavaScript?.('window.YTVDLTAbout && window.YTVDLTAbout.open()');
      },
      toggleFullscreen: () => { applyFullscreen(!currentFullscreen()); },
    });
    Menu.setApplicationMenu?.(Menu.buildFromTemplate(appMenu));
  }
  refreshAppMenu(menuLocale);

  // 5. Tray: same menu model as M4, rebuilt from live counters.
  //
  // Delivery report 五-1: the packaged build hit a tray-creation failure that
  // the old single-try `catch {}` swallowed without ONE log line, so the root
  // cause stayed unknown while `trayReady = false` made every window close quit
  // the app mid-download. (The D-60 fallback itself is correct and stays.) Two
  // INDEPENDENT, individually-logged attempts now: the configured icon path
  // first, then `process.execPath` — the exe always carries the app icon
  // resource (the same fallback `main.ts` already uses for the window icon).
  function buildTray(iconPath: string): TrayLike {
    const instance = new Tray(iconPath);
    try {
      const template: MenuItemLike[] = buildTrayMenu(stats()).map((item) => ({
        ...(item.type === 'separator' ? {} : { id: item.id }),
        label: item.label,
        type: item.type,
        enabled: item.enabled,
        ...(item.id === 'show' ? { click: () => { window.show(); window.focus(); } } : {}),
        ...(item.id === 'quit' ? {
          click: () => {
            if (!canQuit(stats())) return;
            quitting = true;
            app.quit();
          },
        } : {}),
      }));
      instance.setToolTip(trayTooltip(stats()));
      instance.setContextMenu(Menu.buildFromTemplate(template));
      return instance;
    } catch (error) {
      // Post-D-220 review audit: a failure AFTER the constructor (menu
      // mapping / setToolTip / setContextMenu) must not leak the half-built
      // native Tray — the exe retry in `createTrayWithFallback` would
      // otherwise run next to a live orphan and produce a SECOND tray icon.
      // destroy() is itself guarded: a dying Tray may throw again, and that
      // secondary error must neither escape nor replace the original one.
      try {
        instance.destroy();
      } catch {
        // Nothing further to clean; the original error below is what matters.
      }
      throw error;
    }
  }
  /** One log line per failed attempt — never silent, never fatal. */
  function logTrayFailure(attempt: 'icon' | 'exe', error: unknown): void {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    if (options.logger === undefined) {
      console.error('[tray] creation failed:', { attempt, detail });
      return;
    }
    // Post-D-220 review audit: the injected logger is fire-and-forget by
    // contract, but a broken sink (rejected-promise return) or a throwing
    // fake must not turn the log call itself into an unhandled rejection or
    // abort the tray fallback. Same tradeoff as electron-entry's forwardLog:
    // drop the record and print a MINIMAL console hint — scope, message and
    // the sink's own error message only. `fields` (here the tray error detail
    // with its stack) is never re-printed to console.
    const reportSinkFailure = (cause: unknown): void => {
      console.error('[log] sink failure:', {
        scope: 'tray',
        message: 'tray creation failed',
        reason: cause instanceof Error ? cause.message : String(cause),
      });
    };
    try {
      const reported: unknown = options.logger.error('tray', 'tray creation failed', { attempt, detail });
      void Promise.resolve(reported).catch(reportSinkFailure);
    } catch (cause) {
      reportSinkFailure(cause);
    }
  }
  function createTrayWithFallback(): TrayLike | null {
    try {
      return buildTray(options.trayIconPath);
    } catch (error) {
      logTrayFailure('icon', error);
    }
    try {
      return buildTray(process.execPath);
    } catch (error) {
      logTrayFailure('exe', error);
    }
    // A missing tray icon must not abort start-up (headless CI / first run):
    // `trayReady` stays false so the D-60 close fallback (let the close pass,
    // the app quits) keeps protecting the window from being hidden invisibly.
    return null;
  }
  const tray: TrayLike | null = createTrayWithFallback();
  trayReady = tray !== null;

  // 6. OS theme / accent changes repaint the renderer without a reload.
  nativeTheme.on('updated', () => { options.onSystemAppearanceChanged?.(); });

  // 7. Launch the queue page; `--url` arrives as a query parameter.
  //    D-215: the `did-finish-load` listener MUST be attached BEFORE `loadURL()`.
  //    The loadURL promise resolves inside the same event emission as the event
  //    itself, and the `await` continuation only runs after that emission has
  //    fully finished — a listener registered after the `await` therefore never
  //    sees the FIRST load. The window is created with `show: false`, so
  //    `window.show()` never ran on launch and the app could only be surfaced
  //    from the tray (the second-instance path and the tray "show" item were
  //    the only survivors). Later loads (language switch, menu navigation) hit
  //    the same listener either way; only the registration point changes.
  const deepLink = deepLinkFromArgv(options.argv);
  window.webContents.on('did-finish-load', () => {
    window.show();
    // D-106: a page jump (menu / nav bar) rebuilds the renderer, so re-push
    // the current window state instead of leaving the fresh button stale.
    pushFullscreenState(currentFullscreen());
    // D-85: switching the language reloads the renderer. Re-read the setting
    // and repaint the native menu so File/Edit/View/Window follow the page.
    void (async () => {
      const next = typeof host.appearance === 'function' ? await host.appearance() : null;
      menuLocale = next?.language === 'en' ? 'en' : 'zh-CN';
      refreshAppMenu(menuLocale);
    })();
  });
  await window.webContents.loadURL(pageUrlWithPrefill(launchUrl, deepLink));

  app.on('second-instance', ((...args: never[]) => {
    const argv = Array.isArray(args[1]) ? (args[1] as unknown as readonly string[]) : [];
    showWindow();
    const url = deepLinkFromArgv(argv);
    if (url !== null) void window.webContents.loadURL(pageUrlWithPrefill(withLocale(options.pageUrl, menuLocale), url));
  }) as (...args: never[]) => void);

  app.on('window-all-closed', (() => {
    if (platform !== 'darwin') app.quit();
  }) as (...args: never[]) => void);

  function showWindow(): void {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  return {
    host,
    window,
    tray,
    registeredChannels,
    showWindow,
    dispose(): void {
      quitting = true;
      host.dispose();
      tray?.destroy();
      window.destroy();
    },
  };
}
