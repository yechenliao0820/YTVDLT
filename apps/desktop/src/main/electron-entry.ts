/**
 * electron-entry — the ONLY runtime file that imports `electron` and builds the
 * production dependency graph (M5-0).
 *
 * P7 (D-304/D-305): the start-up environment, the createHost assembly and the
 * quit-time pipeline live in `startup/` — electron-free modules wired by this
 * composition root, which keeps the mutable holders (`refs`) and the only
 * `electron` imports of the main-process graph (main.ts aside).
 *
 * Status: typechecked, NOT executed. `node_modules/electron/dist` has no binary
 * in this environment (B1/D-39), so this is the seam that the packaging block
 * (M5-4, needs N1) runs for the first time. Everything it composes — ports,
 * logger, error mapper, verifier, engine, host, window, tray — is already tested
 * individually, and `bootstrap()` is tested with fakes.
 *
 * Known gap carried over from M3 (D-31): the fixture-driven PROBE channel is
 * still the renderer's probe path; replacing it with `engine.probe()` belongs to
 * the same N1 block.
 */
import {
  app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, session, shell, Tray,
} from 'electron';
import { join } from 'node:path';
import { Logger, type IConfigStore } from '@ytvdlt/core';
import type { UpdateNetworkSurface } from './adapters/electron-update-network.js';
import { cleanupCompletedUpdate, createUpdateCleanupFiles, sweepLegacyInstallers } from './app-update-cleanup.js';
import type { M5Host } from './m5-host.js';
import type { ThumbnailCache } from './thumbnail-cache.js';
import type { SubtitlePreviewService } from './subtitle-preview-service.js';
import { bootstrap, type BootstrapHandle, type ElectronLike } from './bootstrap.js';
import { resolveStartupEnvironment } from './startup/environment.js';
import { installShutdownPipeline } from './startup/shutdown.js';
import { createHostFactory } from './startup/host.js';

// P7B (D-305): the feed constants and their only consumers (the createHost
// assembly) moved to startup/host.ts; the public export surface is preserved.
export { UPDATE_REPO, YTDLP_COMPONENT_FEED, YTDLP_VERSION_API } from './startup/host.js';

export interface StartOptions {
  /** Defaults to `process.argv`. */
  readonly argv?: readonly string[];
  /** Absolute path of `pages/queue/index.html` inside the installed app. */
  readonly pageUrl: string;
  readonly preloadPath: string;
  readonly trayIconPath: string;
  /** `resources/runtime/win-x64/runtime-manifest.json` (dev) or `resources/runtime/...`. */
  readonly manifestPath?: string;
}

/** Assemble the Electron surface as a plain object (also the test seam). */
export function electronSurface(): ElectronLike {
  return {
    app: app as unknown as ElectronLike['app'],
    ipcMain: ipcMain as unknown as ElectronLike['ipcMain'],
    BrowserWindow: BrowserWindow as unknown as ElectronLike['BrowserWindow'],
    nativeTheme: nativeTheme as unknown as ElectronLike['nativeTheme'],
    Tray: Tray as unknown as ElectronLike['Tray'],
    Menu: Menu as unknown as ElectronLike['Menu'],
    clipboard: clipboard as unknown as ElectronLike['clipboard'],
    // D-198: the ACTUAL wiring point of the D-170 permission gate. Without this
    // key, `electron.session?.defaultSession` in bootstrap() short-circuits and
    // the deny-all handlers are never installed in a real Electron run. Only
    // unit-test fakes that omit `session` keep the silently-skipped behaviour.
    session: session as unknown as NonNullable<ElectronLike['session']>,
  };
}

/**
 * D-214: the ONLY production injection point of Electron's Chromium network
 * stack for the UPDATE channel. `net.request()` (never `node:http(s)`) gives
 * both updaters OS proxy / PAC / WPAD / TUN routing, while the application's
 * default session — and therefore ordinary page, thumbnail and pre-check
 * traffic — is left exactly as it was. The structural cast is the same seam
 * `electronSurface()` uses: offline unit tests inject a fake surface instead
 * of loading the Electron binary (B1/D-39).
 */
export function electronUpdateNetworkSurface(): UpdateNetworkSurface {
  return { net, session } as unknown as UpdateNetworkSurface;
}

export async function startApplication(options: StartOptions): Promise<BootstrapHandle | null> {
  // P7A (D-304): the start-up environment resolves in startup/environment.ts
  // (same values, same order, the single `await` on resolveDataDir unchanged).
  // Only the Electron-bound accessors stay here — `app` is the one API this
  // composition root still touches directly; everything process-bound
  // (`process.env` / `process.cwd()` / `process.resourcesPath`) is read
  // inside the module.
  const env = await resolveStartupEnvironment({
    isPackaged: () => app.isPackaged,
    exePath: () => app.getPath('exe'),
    appDataPath: () => app.getPath('appData'),
    videosPath: () => app.getPath('videos'),
    appVersion: () => app.getVersion(),
  });
  // P7B (D-305): the remaining environment consumers here are the post-bootstrap
  // installer cleanups; the rest of the values are consumed inside
  // startup/host.ts via `deps.env`.
  const { packaged, appDataDir, appVersion } = env;

  // D-88: shared by the private-mode cleanup hooks and the queue intake gate.
  // It is assigned inside createHost(), which bootstrap() awaits before the
  // first window close can happen.
  // D-103: the cache is assembled inside createHost(), but the private-mode
  // cleanup and the boot auto-prune live in this scope. Mutable holders keep
  // the dependency direction one-way (same pattern as `hostRef`).
  //
  // Subtitle preview (stage 2): holds probe results keyed by an opaque ticket,
  // so a user who never opens the subtitle picker never triggers a probe. The
  // tickets die with the process — `before-quit` clears them explicitly.
  //
  // Delivery report 五-1: bootstrap's tray-creation fallback logs through the
  // real Logger so a packaged failure lands in the JSONL log under <dataDir>/logs
  // (a bare console fallback would be invisible in a windowed packaged build).
  // The Logger is constructed INSIDE createHost() — it needs the ports object
  // that is only assembled there — so this holder (same mutable-ref pattern as
  // `hostRef`/`configRef` above) is filled the moment it exists. bootstrap()
  // awaits createHost() BEFORE it reaches the tray step, so the ref is always
  // set by the time the tray logger can fire; before that it degrades to
  // console via `forwardLog` below.
  //
  // P7B (D-305): the five mutable holders stay in THIS function scope (never
  // module-level globals, per the task book) and are passed explicitly to the
  // startup modules below — the original five `let` declarations became one
  // holder object with identical semantics.
  const refs = {
    hostRef: null as M5Host | null,
    configRef: null as IConfigStore | null,
    thumbnailsRef: null as ThumbnailCache | null,
    subtitlePreviewRef: null as SubtitlePreviewService | null,
    loggerRef: null as Logger | null,
  };

  // P7B (D-305): the quit-time pipeline — the D-232/D-240/D-242/D-252 private
  // purge (`clearPrivateHistory`), the D-247/D-255 cancel and the D-257 quit
  // gate — lives in startup/shutdown.ts, moved verbatim. It reads the holders
  // above through `refs` and logs through `forwardLog` below (function
  // declaration: hoisted, so it is defined at this call site). The install
  // happens at the exact position of the original inline
  // `installShutdownQuitGate(app, …)` call.
  const { clearPrivateHistory } = installShutdownPipeline({ app, refs, forwardLog });

  // P7B (D-305): createHost assembles in startup/host.ts — createHostFactory
  // returns the same async function, so bootstrap consumes it unchanged and
  // the assembly runs at the same moment in the same order. The electron
  // objects the assembly needs are injected here; `electronUpdateNetworkSurface`
  // stays a function of this file (D-214's only net/session injection point).
  const createHost = createHostFactory({
    env,
    refs,
    electron: {
      shell,
      clipboard,
      nativeTheme,
      dialog,
      app,
      updateNetworkSurface: electronUpdateNetworkSurface,
    },
  });

  // Delivery report 五-1: forward the tray-failure log to the real Logger once
  // createHost has built it; console fallback before that (and in unit tests).
  //
  // Post-D-220 review audit: the real Logger's error/warn/info return
  // `Promise<void>` whose rejection (Logger -> logSink.appendJsonl: disk full,
  // locked file, ...) used to escape as an UNHANDLED REJECTION and the record
  // was lost anyway; a partial/fake Logger that throws synchronously would
  // abort the caller outright. Design tradeoff: a log line is never worth a
  // crash — losing this one record and printing a console hint is strictly
  // better than breaking the start-up / tray path the log call is only a
  // bystander to. The console summary carries ONLY scope, message and the
  // sink's own error message: `fields` is deliberately NOT re-printed, since
  // it can hold paths and other sensitive context that is only safe after the
  // Logger's redact pipeline — which, in this failure mode, never ran.
  function forwardLog(
    level: 'error' | 'warn' | 'info',
    scope: string,
    message: string,
    fields?: Record<string, unknown>,
  ): void {
    const target = refs.loggerRef;
    if (target === null) {
      console[level](`[${scope}]`, message, fields ?? '');
      return;
    }
    try {
      void Promise.resolve(target[level](scope, message, fields)).catch((cause: unknown) => {
        console.error('[log] sink failure:', {
          scope, message, reason: cause instanceof Error ? cause.message : String(cause),
        });
      });
    } catch (cause: unknown) {
      // Same minimal summary for a synchronous throw from the logger itself.
      console.error('[log] sink failure:', {
        scope, message, reason: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  const handle = await bootstrap(electronSurface(), {
    pageUrl: options.pageUrl,
    preloadPath: options.preloadPath,
    trayIconPath: options.trayIconPath,
    argv: options.argv ?? process.argv,
    createHost,
    onSystemAppearanceChanged: () => { /* renderer re-reads SETTINGS_GET on focus */ },
    onWindowClose: clearPrivateHistory,
    // Delivery report 五-1: tray-creation failures used to vanish into `catch {}`.
    logger: {
      error: (scope, message, fields) => { forwardLog('error', scope, message, fields); },
      warn: (scope, message, fields) => { forwardLog('warn', scope, message, fields); },
      info: (scope, message, fields) => { forwardLog('info', scope, message, fields); },
    },
    platform: process.platform,
  });
  if (handle !== null && packaged) {
    const cleanupFiles = createUpdateCleanupFiles(async (path) => {
      const { createHash } = await import('node:crypto');
      const { createReadStream } = await import('node:fs');
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
      return hash.digest('hex');
    });
    // `refs.configRef` is assigned inside `createHost()`, which this closure cannot
    // see, so TS narrows it to `null` here. Re-assert the declared union.
    const cleanupConfig = refs.configRef as IConfigStore | null;
    // D-286: Settings → App update → "自动清理安装包" (default ON). Both
    // housekeeping passes below honor the same switch.
    const cleanupEnabled = cleanupConfig === null
      ? true : cleanupConfig.get('advanced', 'autoCleanUpdateInstaller') !== false;
    // Two cleanups on the SAME updates dir, with a strict boundary:
    //   1. `cleanupCompletedUpdate` — the pending marker names the ONE installer
    //      the running version was just upgraded from; removed only after a
    //      SHA-256 re-verification (its version EQUALS the running one).
    //   2. `sweepLegacyInstallers` — version-based one-shot for the pre-D-289
    //      era (0.3.0–0.3.3 wrote no markers at all, so those installers are
    //      orphans the marker can never name): removes whitelisted names
    //      STRICTLY OLDER than the running version, so it can never
    //      double-handle the file the marker flow owns.
    // Never awaited: housekeeping must not delay start-up (same style as the
    // task-temp sweep in createHost above). A partial sweep failure is WARN,
    // never a crash.
    void cleanupCompletedUpdate(cleanupFiles, join(appDataDir, 'updates'), appVersion, {
      enabled: cleanupEnabled,
    });
    void sweepLegacyInstallers(cleanupFiles, join(appDataDir, 'updates'), appVersion, {
      enabled: cleanupEnabled,
    }).then((report) => {
      if (report.failed.length > 0) {
        forwardLog('warn', 'app-update', 'legacy installer sweep finished with failures', {
          removed: [...report.removed], kept: report.kept.length, failed: [...report.failed],
        });
      } else if (report.removed.length > 0) {
        forwardLog('info', 'app-update', 'legacy installers removed', { removed: [...report.removed] });
      }
    }).catch((cause: unknown) => {
      forwardLog('warn', 'app-update', 'legacy installer sweep skipped', {
        reason: cause instanceof Error ? cause.message : String(cause),
      });
    });
  }
  return handle;
}
