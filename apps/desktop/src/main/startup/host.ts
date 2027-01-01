/**
 * startup/host — the createHost assembly of electron-entry (P7 7B, D-305).
 * Moved from `electron-entry.ts::startApplication`: ports, update network,
 * logger, runtime check, engine, previews, M5 host, updaters and helpers.
 * No runtime `electron` imports: Electron objects are injected via
 * `HostElectronSurface` so offline unit tests can fake them (B1/D-39).
 * `refs` holders are owned by electron-entry; `createHostFactory(deps)`
 * returns the original async `createHost` unchanged.
 */
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { CorePorts, EngineUpdateSource } from '@ytvdlt/shared';
import {
  ArtifactVerifier, ErrorMapper, Logger, expandEnvVars, hasUnresolvedEnvToken,
  PRIVATE_OUTPUT_DIR,
  type IConfigStore,
} from '@ytvdlt/core';
import { createEngine, HttpUpdateSource } from '@ytvdlt/engine-ytdlp';
import { createNodePorts } from '../adapters/node-ports.js';
import {
  createElectronUpdateNetwork, type UpdateNetworkSurface,
} from '../adapters/electron-update-network.js';
import { createElectronShellPort } from '../adapters/electron-shell-port.js';
import { createPathPicker } from '../adapters/path-picker.js';
import { createLocalFileStatusPort, createTrashFilesPort } from '../adapters/local-file-status-port.js';
import { createTempDirIo } from '../adapters/temp-dir-io.js';
import { realInstallerWaiter } from '../installer-waiter.js';
import { sweepEmptyTempDirs, tempDirOf } from '../task-temp-cleanup.js';
import { createWinStartup } from '../adapters/win-startup.js';
import {
  inspectRuntimeForApp, missingRequiredLabels, resolvedEngineVersion, runtimeCheckErrorMessage,
} from '../runtime-resolver.js';
import { overridePathFor } from '../runtime-overrides.js';
import { createEffectiveEngineRef } from '../effective-engine.js';
import type { StartupEnvironment } from './environment.js';
import { createQueueIntakeGate } from '../adapters/queue-intake-gate.js';
import { LocalDirUpdateSource } from '../adapters/local-dir-update-source.js';
import { createAppUpdateService, type AppUpdateService } from '../app-update-service.js';
import { resumableDownloadToFile } from '../adapters/http-download.js';
import { createThumbnailCache, type ThumbnailCache } from '../thumbnail-cache.js';
import {
  createComponentUpdater, allowedComponentFeed, type ComponentUpdatePort,
} from '../component-updater.js';
import { createEngineUpdateService, type EngineUpdateService } from '../engine-update-service.js';
import { isTrustedReleaseHost } from '../github-releases.js';
import { createM5Host, type M5Host } from '../m5-host.js';
import type { EngineUpdatePortLike } from '../m5-channels.js';
import { readSiteSupportNetwork } from '../site-support-network.js';
import { createTxtFilePicker } from '../adapters/txt-file-picker.js';
import { createAuthFilePicker } from '../adapters/auth-file-picker.js';
import { createSafeStoragePort } from '../adapters/safe-storage.js';
import { createAuthService } from '../auth/auth-service.js';
import { createCookieResolver } from '../auth/cookie-resolver.js';
import { createCookieTaskLease } from '../auth/cookie-task-lease.js';
import {
  createIntakeAuth, createPrecheckAuth, createQueueAuthLease, runWithPrecheckAuth,
  type PrecheckAuthPort, type ProfileIdLookup,
} from '../auth/auth-runtime.js';
import { createAuthWorkIo } from '../adapters/auth-work-io.js';
import { createElectronAuthSessionPort } from '../adapters/electron-auth-session.js';
import { createAuthValidationProbe } from '../adapters/auth-validation-probe.js';
import { createAuthLoginService } from '../auth/auth-login-service.js';
import { AUTH_PROVIDERS, createAuthProviderRegistry } from '../auth/auth-provider-registry.js';
import { createSubtitlePreviewService, type SubtitlePreviewService } from '../subtitle-preview-service.js';
import { createEngineFormatPreviewService, type FormatPreviewService } from '../format-preview-service.js';
import type { AppUpdatePortLike } from '../m5-channels.js';

/** The public repository the updater reads (D-93). */
export const UPDATE_REPO = Object.freeze({ owner: 'yechenliao0820', repo: 'YTVDLT' });

/** yt-dlp publishes `yt-dlp.exe` + `SHA2-256SUMS` at this stable redirect. */
export const YTDLP_COMPONENT_FEED = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
export const YTDLP_VERSION_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';

/**
 * The mutable holders the assembly fills. Owned by electron-entry (created
 * per startApplication call; the composition root and the shutdown pipeline
 * read them through the same object), filled exactly where the original
 * inline assignments ran.
 */
export interface HostRefs {
  hostRef: M5Host | null;
  configRef: IConfigStore | null;
  thumbnailsRef: ThumbnailCache | null;
  subtitlePreviewRef: SubtitlePreviewService | null;
  formatPreviewRef: FormatPreviewService | null;
  loggerRef: Logger | null;
}

/**
 * Structural slices of the Electron objects the assembly touches — the real
 * objects from electron-entry satisfy these, and unit-test fakes can too.
 * (Method-style declarations; no electron typings import, matching
 * `ElectronShellLike` in electron-shell-port.ts.)
 */
export interface HostElectronSurface {
  readonly shell: {
    trashItem(path: string): Promise<void>;
    openExternal(url: string): Promise<void>;
    openPath(path: string): Promise<string>;
    showItemInFolder(fullPath: string): void;
  };
  readonly clipboard: {
    writeText(text: string): void;
  };
  readonly nativeTheme: {
    readonly shouldUseDarkColors: boolean;
  };
  readonly dialog: {
    showErrorBox(title: string, content: string): void;
  };
  readonly app: {
    quit(): void;
  };
  /** electron-entry's `electronUpdateNetworkSurface()` — called where the original body called it. */
  readonly updateNetworkSurface: () => UpdateNetworkSurface;
}

export interface HostAssemblyDeps {
  readonly env: StartupEnvironment;
  readonly refs: HostRefs;
  readonly electron: HostElectronSurface;
}

export function createHostFactory(deps: HostAssemblyDeps): () => Promise<M5Host> {
  const {
    packaged, resourcesPath, runtimeDir, appDataDir, configDir, logsDir,
    fixtureDir, appVersion, dataDir, pathEnv,
  } = deps.env;
  const refs = deps.refs;
  const { shell, clipboard, nativeTheme, dialog, app, updateNetworkSurface } = deps.electron;
  return async () => {
    const ports = createNodePorts({
      packaged,
      resourcesPath,
      runtimeDir,
      appDataDir,
      configDir,
      logsDir,
      appVersion,
      shell: createElectronShellPort(shell),
    });
    /**
     * D-214: ONE update-only network object shared by BOTH update chains.
     * `readProxy` is LAZY — the ConfigStore does not exist yet at this point,
     * and reading `network.proxy` at the start of each request means a settings
     * change applies to the NEXT request without re-routing a download already
     * in flight. `''` means "use the OS proxy" (never force DIRECT).
     */
    const updateNetwork = createElectronUpdateNetwork({
      surface: updateNetworkSurface(),
      readProxy: () => {
        if (refs.configRef === null) return '';
        const raw = refs.configRef.getDomain('network')['proxy'];
        if (raw === undefined || raw === null) return '';
        // A malformed non-string value must surface as an INVALID proxy error
        // in parseUpdateProxy(), never silently degrade into "no proxy".
        return typeof raw === 'string' ? raw : String(raw);
      },
    });
    /**
     * Update modules get their OWN ports object: even a stray `ports.http`
     * read inside an updater lands on the update transport. Thumbnails, URL
     * pre-checks and the rest of the host keep the original D-143-pinned ports.
     */
    const updatePorts: CorePorts = { ...ports, http: updateNetwork.httpPort };
    const logger = new Logger({ ports, appVersion });
    refs.loggerRef = logger;
    // D-169: the runtime was never checked at start-up. `checkRuntimeForApp()`
    // existed since M1 and had ZERO callers, so a build shipped without
    // `yt-dlp.exe` / `node.exe` / `ffmpeg` opened a perfectly normal window and
    // failed on the first download with a confusing spawn error. Check once, log
    // the full report, and tell the user in their own words when a REQUIRED
    // component is missing. Deliberately non-fatal: the queue, history, settings
    // and cover cache still work, and refusing to start would be worse.
    const statePath = join(dataDir.dataDir, 'runtime-state.json');
    const cachePath = join(dataDir.dataDir, 'runtime-hash-cache.json');
    // D-366: ONE effective-engine resolution feeds the self-check, engine,
    // component/engine updaters and the settings version display. The verified
    // override lives under <dataDir>/runtime-overrides; bundle remains baseline.
    const runtimeCheck = await inspectRuntimeForApp(
      { isPackaged: packaged, resourcesPath, appVersion },
      // D-169 follow-up: hash verdicts for the ~279 MB of required files are
      // cached by (path, size, mtimeMs) in the data dir, so a healthy install
      // re-hashes nothing before the first window; a corrupt cache degrades to
      // hashing everything (fail closed). D-319 / D-366: state + override file
      // are passed explicitly; the data dir owns both.
      { cachePath, statePath, dataDir: dataDir.dataDir },
    ).catch((error: unknown) => {
      void logger.warn('runtime', 'start-up check threw', {
        detail: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    const runtimeReport = runtimeCheck === null ? null : runtimeCheck.report;
    if (runtimeReport !== null && runtimeReport.allRequiredOk) {
      await logger.info('runtime', 'start-up check ok', {
        runtimeDir: runtimeReport.runtimeDir,
        requiredOk: runtimeReport.summary.requiredOk,
        optionalMissing: runtimeReport.summary.optionalMissing,
      });
    } else if (runtimeReport !== null) {
      const missing = missingRequiredLabels(runtimeReport);
      await logger.error('runtime', 'start-up check failed', {
        runtimeDir: runtimeReport.runtimeDir,
        missing,
        failed: runtimeReport.summary.failed,
      });
      if (packaged) {
        dialog.showErrorBox('YTVDLT - runtime incomplete', runtimeCheckErrorMessage(runtimeReport));
      }
    }
    // D-169 follow-up: the check above already probed `yt-dlp.exe --version`;
    // backfill it into the error report (and the engine's own error context)
    // instead of keeping a dead 'unknown (resolved at runtime …)' string.
    // D-366: because the probe ran at the effective path, this is the override
    // version when a newer verified override is active, else the bundle version.
    const engineVersion = resolvedEngineVersion(runtimeReport);

    const mapper = new ErrorMapper();
    const verifier = new ArtifactVerifier({ ports });
    const enginePath = runtimeCheck === null
      ? join(runtimeDir, 'yt-dlp.exe')
      : runtimeCheck.effectiveEngine.path;
    const overrideTargetPath = overridePathFor(dataDir.dataDir);
    // D-367: the effective engine is re-resolved after every verified in-app
    // update, so this session stops using the binary it started with.
    const effectiveEngine = createEffectiveEngineRef(
      { ports, runtimeDir, dataDir: dataDir.dataDir, statePath, logger },
      {
        path: enginePath,
        version: engineVersion,
        useOverride: runtimeCheck?.effectiveEngine.useOverride ?? false,
        reason: runtimeCheck?.effectiveEngine.reason ?? 'startup-unresolved',
      },
    );
    const aria2cPath = join(runtimeDir, 'aria2c.exe');

    // The engine exists before the host, the queue exists inside the host:
    // a lazy gate is what breaks that cycle (§3.4).
    const intakeGate = createQueueIntakeGate(() => refs.hostRef?.m4.task.queue);
    const updateSource = resolveEngineUpdateSource(ports, runtimeDir);

    const engine = createEngine('ytdlp', {
      ports,
      logger,
      mapper,
      enginePath,
      enginePathProvider: () => effectiveEngine.path(),
      targetPath: overrideTargetPath,
      jsRuntimePath: join(runtimeDir, 'node.exe'),
      fixturesDir: fixtureDir,
      appVersion,
      // The version probed at start-up feeds the engine's own error context
      // (previously a hardcoded fallback); omitted when the check failed.
      ...(engineVersion === 'unknown' ? {} : { engineVersion }),
      ...(updateSource === null ? {} : { updateSource }),
      intakeGate,
    });

    /**
     * Subtitle preview (stage 2).
     *
     * Constructing this service costs nothing: no probe runs until the renderer
     * explicitly asks for one, so a user who never opens the picker pays no
     * extra network call. It reuses `engine.probe` (the frozen five-method
     * contract stays five methods) and keeps the resulting `MediaInfo` in the
     * ticket cache, which is what lets the enqueue path skip the queue's own
     * probe later.
     *
     * D-348: the probe runs under the account this URL resolves to — the same
     * resolver the pre-check and the download use — so a members-only video's
     * format list is the account's, not an anonymous one. The auth runtime is
     * assembled further down (it needs the vault), so a holder breaks the
     * cycle, exactly like the updaters below; a preview can only be requested
     * after assembly, so the holder is always filled by then.
     */
    let precheckAuth: PrecheckAuthPort | undefined;
    // D-349: both preview services key their in-flight maps by ACCOUNT as well as
    // URL. The holder is empty until assembly below finishes; a preview can only
    // be requested after that, and an early call would resolve to "anonymous",
    // which is exactly what it is at that moment.
    const profileOf = async (url: string): Promise<ProfileIdLookup> => {
      const port = precheckAuth;
      if (port === undefined) return { ok: true, profileId: null };
      return port.profileIdFor(url);
    };
    const subtitlePreview = createSubtitlePreviewService({
      probe: (url: string, cookiesFile?: string) => engine.probe(url, {
        jsRuntimePath: join(runtimeDir, 'node.exe'),
        noPlaylist: true,
        ...(cookiesFile === undefined ? {} : { cookiesFile }),
      }),
      withAuth: (url, run) => runWithPrecheckAuth(precheckAuth, url, run),
      profileOf,
      clock: ports.clock,
      newId: () => randomUUID(),
      logger,
    });
    refs.subtitlePreviewRef = subtitlePreview;

    // Task 3: own ticket cache, same account-bound probe seam.
    const formatPreview = createEngineFormatPreviewService({
      engine, jsRuntimePath: join(runtimeDir, 'node.exe'),
      withAuth: (url, run) => runWithPrecheckAuth(precheckAuth, url, run),
      profileOf, clock: ports.clock, newId: () => randomUUID(), logger,
    });
    refs.formatPreviewRef = formatPreview;

    // D-67: the updater needs the host's ConfigStore, the host needs the
    // updater for its IPC surface — a mutable holder breaks the cycle, exactly
    // like the queue intake gate above.
    let componentUpdater: ComponentUpdatePort | null = null;
    const componentUpdateProxy = {
      status: async () => componentUpdater === null
        ? { components: [], source: null, updating: false }
        : componentUpdater.status(),
      check: async () => componentUpdater === null
        ? { checkedAt: '', results: [] }
        : componentUpdater.check(),
      run: async () => componentUpdater === null
        ? { ok: false, source: null, reason: '组件更新尚未就绪', results: [] }
        : componentUpdater.run(),
    };

    // D-321: same holder trick for the stateful engine surface. Until the
    // service exists the panel gets an honest "not ready" idle state instead
    // of a half-built one.
    let engineUpdater: EngineUpdateService | null = null;
    const engineUpdateProxy: EngineUpdatePortLike = {
      stateOf: () => engineUpdater?.stateOf() ?? null,
      check: async () => engineUpdater?.check()
        ?? { ok: false, action: 'check', message: '引擎更新尚未就绪', state: null },
      download: async () => engineUpdater?.download()
        ?? { ok: false, action: 'download', message: '引擎更新尚未就绪', state: null },
      cancel: async () => engineUpdater?.cancel()
        ?? { ok: false, action: 'cancel-download', message: '引擎更新尚未就绪', state: null },
    };

    // 0.2.1 (D-93): same mutable-holder trick for the app updater.
    let appUpdater: AppUpdateService | null = null;
    const appUpdateProxy: AppUpdatePortLike = {
      state: () => appUpdater === null
        ? {
          phase: 'idle', currentVersion: appVersion, latest: null, message: '更新器尚未就绪',
          releaseNotes: [], omittedReleaseNotes: 0,
          downloadedBytes: 0, totalBytes: null, skippedVersion: null,
          lastCheckedAt: null, canAutoInstall: false,
        }
        : appUpdater.state(),
      perform: async (action) => appUpdater === null
        ? {
          ok: false, action, message: '更新器尚未就绪',
          state: {
            phase: 'idle', currentVersion: appVersion, latest: null, message: '',
            releaseNotes: [], omittedReleaseNotes: 0,
            downloadedBytes: 0, totalBytes: null, skippedVersion: null,
            lastCheckedAt: null, canAutoInstall: false,
          },
        }
        : appUpdater.perform(action),
    };

    // 0.2.1 (D-96): covers are cached next to the config, never hot-linked.
    // D-103: the same cache now owns its own retention. All policy values come
    // from `advanced.*` in config.json, so the Settings page and a manual edit
    // of the config file are the same source of truth.
    const numeric = (value: unknown, fallback: number): number =>
      typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    const thumbnails = createThumbnailCache({
      dir: join(dataDir.dataDir, 'thumbs'),
      ...(ports.http === undefined ? {} : { http: ports.http }),
      logger,
      // D-288: when the pinned cover fetch is refused because the system proxy
      // handed back a Fake-IP (198.18.0.0/15), retry the same https URL through
      // Chromium's stack — the transport D-214 already gave the update channel.
      // Its default policy is `isPublicHttpsUrl`; the bytes still have to pass
      // the image-signature + size checks in the cache.
      fetchViaProxy: (url, limits) => updateNetwork.httpPort.getBytes(url, {
        timeoutMs: limits.timeoutMs,
        maxBytes: limits.maxBytes,
      }),
      liveTaskIds: () => (refs.hostRef?.m4.task.queue.list().map((item) => item.id) ?? []),
      policy: () => ({
        enabled: refs.configRef?.get('advanced', 'autoCleanThumbnailCache') !== false,
        maxBytes: numeric(refs.configRef?.get('advanced', 'thumbnailCacheMaxBytes'), 128 * 1024 * 1024),
        maxFiles: numeric(refs.configRef?.get('advanced', 'thumbnailCacheMaxFiles'), 500),
        maxAgeDays: numeric(refs.configRef?.get('advanced', 'thumbnailCacheMaxAgeDays'), 30),
      }),
      setPolicy: async (patch) => {
        const config = refs.configRef;
        if (config === null) return;
        const next: Record<string, unknown> = {};
        if (patch['enabled'] !== undefined) next['autoCleanThumbnailCache'] = patch['enabled'];
        if (patch['maxBytes'] !== undefined) next['thumbnailCacheMaxBytes'] = patch['maxBytes'];
        if (Object.keys(next).length > 0) await config.setDomain('advanced', next);
      },
      // §0.1 of the maintenance handbook: the ONLY deletion primitive is the
      // OS recycle bin. Nothing in the cache adapter can permanently unlink.
      trash: async (path) => {
        try { await shell.trashItem(path); return true; }
        catch { return false; }
      },
    });
    refs.thumbnailsRef = thumbnails;

    // D-342: Cookie Vault + import tickets. The two Electron adapters
    // (`safeStorage`, native picker) are created HERE, so no auth module
    // imports `electron` and every other auth file stays offline-testable.
    const authService = createAuthService({
      fs: ports.fs,
      safeStorage: createSafeStoragePort(),
      filePicker: createAuthFilePicker(),
      dataDir: dataDir.dataDir,
      nowIso: () => ports.clock.nowIso(),
      nowEpochMs: () => ports.clock.nowEpochMs(),
      newId: () => randomUUID(),
    });
    // A2 (D-343): ONE resolver + ONE lease instance behind all three seams
    // (intake / pre-check / run), so "which account" is answered by a single
    // implementation and the verdict cache key, the intake binding and the
    // working copy can never disagree.
    const authRuntime = {
      resolver: createCookieResolver({
        listProfiles: async () => {
          const listed = await authService.list();
          return listed.ok ? { ok: true as const, value: listed.value } : { ok: false as const, code: listed.code };
        },
        // Lazy on purpose: a settings change inside one session must be picked
        // up, and the host's config ref only exists after `createM5Host`.
        legacyCookiesFile: () => readSiteSupportNetwork(refs.configRef).cookiesFile ?? null,
      }),
      lease: createCookieTaskLease({
        authWorkDir: authService.authWorkDir,
        readProfileCookies: (profileId: string) => authService.readProfileCookies(profileId),
        io: createAuthWorkIo(ports.fs),
        newId: () => randomUUID(),
      }),
      legacyCookiesFile: () => readSiteSupportNetwork(refs.configRef).cookiesFile ?? null,
      legacyFileUsable: async (path: string): Promise<boolean> => {
        try {
          const info = await ports.fs.stat(path);
          return info.isFile && info.sizeBytes > 0;
        } catch {
          return false;
        }
      },
      newId: () => randomUUID(),
    };

    // A3 (D-346): in-app sign-in. The registry (D-348) ships Vimeo / Bilibili /
    // YouTube, so this wiring can really open a window. Both Electron adapters
    // are created HERE, keeping every `auth/` module free of `import 'electron'`.
    const authLogin = createAuthLoginService({
      registry: createAuthProviderRegistry(AUTH_PROVIDERS),
      auth: authService,
      session: createElectronAuthSessionPort({
        // D-351: a refused navigation must leave a trace — it used to be the
        // only evidence-free failure in the sign-in path.
        warn: (event, payload) => { void logger.warn('auth.session', event, payload); },
      }),
      probe: createAuthValidationProbe(),
      nowIso: () => ports.clock.nowIso(),
      nowEpochSec: () => Math.floor(ports.clock.nowEpochMs() / 1000),
    });
    // D-348: ONE pre-check auth port for the pre-check gate AND both preview
    // probes — "which account" is answered by the same resolver everywhere.
    const precheckAuthPort = createPrecheckAuth(authRuntime);
    precheckAuth = precheckAuthPort;

    const host = await createM5Host({
      ports,
      engine,
      verifier,
      // D-135 (R1-01/R1-02): the pre-check needs the SAME engine identity and
      // the SAME network the download will use.
      //  - `enginePath` is half the catalog cache key. Omitting it made the key
      //    `"::<version>"`, which never matched the slot built from the engine's
      //    own reported path — the catalog re-spawned the engine on every panel
      //    open instead of being cached.
      //  - `siteSupportNetwork` is read LAZILY so a proxy/cookie change inside
      //    one session is picked up; a startup snapshot would answer for a
      //    network the next download no longer uses.
      enginePath,
      siteSupportNetwork: () => readSiteSupportNetwork(refs.configRef),
      siteSupportLogger: logger,
      jsRuntimePath: join(runtimeDir, 'node.exe'),
      // D-167: L1 fixtures are a development surface (D-31). In a packaged
      // build the directory does not even exist, so the channels are NOT
      // registered instead of being registered and failing on read.
      ...(packaged ? {} : {
        videoFixturePath: join(fixtureDir, 'info-video.json'),
        playlistFixturePath: join(fixtureDir, 'info-flat-playlist.json'),
      }),
      appVersion,
      engineVersion,
      dataDir: dataDir.dataDir,
      dataDirReason: dataDir.reason,
      ...(existsSync(aria2cPath) ? { bundledAria2cPath: aria2cPath } : {}),
      componentUpdate: componentUpdateProxy,
      engineUpdate: engineUpdateProxy,
      appUpdate: appUpdateProxy,
      thumbnails,
      // D-166: `planAutostart` was policy with no caller; this is the caller.
      // Windows only — elsewhere the port stays undefined and SETTINGS_SET
      // refuses instead of pretending the toggle worked.
      ...(process.platform === 'win32' ? { systemStartup: createWinStartup({ exePath: process.execPath }) } : {}),
      // 0.2.1 (D-98): the output root is user-selectable. Expansion happens here
      // (main owns `process.env`); the channel layer only persists/validates.
      // D-117: `%USERVIDEOS%` is NOT a Windows variable — `app.getPath('videos')`
      // is the only API that follows a OneDrive / folder redirect, so it is
      // injected into the expansion map instead of being read from the process.
      expandPath: (raw: string) => expandEnvVars(raw, pathEnv),
      // D-117: manifests and child-process temp files live under `<dataDir>/work`,
      // never in the folder the user browses for their videos.
      internalWorkDir: join(dataDir.dataDir, 'work'),
      pathPicker: createPathPicker(),
      clipboard: { writeText: async (text: string) => { clipboard.writeText(text); } },
      systemAppearance: {
        prefersDark: () => nativeTheme.shouldUseDarkColors,
        // Reduced motion is a CSS media query; the renderer owns it (theme.js).
        prefersReducedMotion: () => false,
        accent: () => null,
      },
      // D-87 / D-120: `shell.trashItem` is STILL the only deletion primitive
      // (Windows Recycle Bin, never a permanent unlink). The adapter now returns
      // one outcome per path so ENOENT counts as "already clean" while a real
      // OS error keeps the record and reports its actual reason. See
      // `adapters/local-file-status-port.ts`.
      trashFiles: createTrashFilesPort((path) => shell.trashItem(path)),
      // D-120: on-demand `stat` of recorded artifact paths only. No directory
      // scan, no renderer filesystem access; short TTL + forced re-checks.
      fileStatus: createLocalFileStatusPort(),
      // D-291: a removed record's per-task temp dir (`<work>/<taskId>`) is
      // discarded through the guarded path in `task-temp-cleanup.ts`.
      tempDirIo: createTempDirIo(),
      // Subtitle preview (stage 2): live probe behind an opaque, short-lived,
      // single-use ticket bound to the target URL.
      subtitlePreview,
      formatPreview,
      profileOf,
      // TXT batch import: native .txt picker + bounded read stay in main.
      txtImportFile: createTxtFilePicker(),
      // D-148: the SAME `shell.openExternal` seam the app updater uses below —
      // the Star prompt opens its repo URL inside the main process, never via
      // a renderer-supplied link.
      openExternal: async (url: string) => { await shell.openExternal(url); },
      // D-342: Cookie Vault + import tickets (assembled above).
      auth: authService,
      // A3 (D-346): in-app sign-in (assembled above).
      authLogin,
      // A2 (D-343): the three credential seams, all over the same resolver + lease.
      authLease: createQueueAuthLease(authRuntime),
      resolveAuth: createIntakeAuth(authRuntime),
      precheckAuth: precheckAuthPort,
    });
    refs.hostRef = host;
    refs.configRef = host.m4.task.config;

    componentUpdater = createComponentUpdater({
      // D-214: the component chain (version query, SHA2-256SUMS manifest and
      // yt-dlp.exe binary) is entirely on the update-only transport.
      ports: updatePorts,
      updateHttp: updateNetwork.httpPort,
      logger,
      components: [
        {
          id: 'yt-dlp',
          label: 'yt-dlp',
          fileName: 'yt-dlp.exe',
          path: enginePath,
          pathProvider: () => effectiveEngine.path(),
          targetPath: overrideTargetPath,
          feedUrl: YTDLP_COMPONENT_FEED,
          versionApiUrl: YTDLP_VERSION_API,
        },
        {
          id: 'aria2c',
          label: 'aria2c',
          fileName: 'aria2c.exe',
          path: aria2cPath,
          // aria2c publishes no SHA2-256SUMS at a stable URL: it follows the
          // operator mirror only, and stays hidden as "updatable" otherwise.
          feedUrl: null,
          versionApiUrl: null,
        },
      ],
      baseUrl: resolveComponentFeed(host.m4.task.config),
      // D-375: the legacy COMPONENT_UPDATE path shares this exact state file
      // with EngineUpdateService; without it a swap reports success but the
      // next start rejects the override.
      statePath,
      // D-367/D-369: a legacy blocking swap must refresh the effective engine
      // AND drop the site-support caches (the memoised `--version` /
      // `--list-extractors` slot otherwise keeps answering for the old binary).
      onComponentChanged: async () => {
        try { await effectiveEngine.refresh(); } finally { host.siteSupport.invalidate(); }
      },
      intakeGate,
    });

    // D-321: the engine's own update surface — same feed and policy as the
    // component updater above, but with a streaming download so the settings
    // panel can paint bytes and offer a cancel. The swap still goes through
    // SelfUpdater (pause intake → wait idle → .bak → rename → verify → rollback).
    const engineChecksumSource = new HttpUpdateSource({
      baseUrl: YTDLP_COMPONENT_FEED,
      fileName: 'yt-dlp.exe',
      http: updateNetwork.httpPort,
      urlPolicy: isTrustedReleaseHost,
    });
    engineUpdater = createEngineUpdateService({
      ports: updatePorts,
      logger,
      enginePath,
      enginePathProvider: () => effectiveEngine.path(),
      targetPath: overrideTargetPath,
      // D-367/D-369: after a verified swap the host re-resolves the effective
      // engine AND invalidates the site-support cache (identitySlot is memoised
      // for the catalog TTL, so the old version would otherwise keep hitting
      // the old catalog / verdicts for up to 10 minutes).
      onUpdated: async () => {
        try { await effectiveEngine.refresh(); } finally { host.siteSupport.invalidate(); }
      },
      statePath,
      cachePath,
      fetchChecksums: () => engineChecksumSource.fetchChecksums(),
      binaryUrl: `${YTDLP_COMPONENT_FEED}/yt-dlp.exe`,
      checkLatest: async () => {
        if (componentUpdater === null) {
          return {
            id: 'yt-dlp', label: 'yt-dlp', installedVersion: '',
            latestVersion: null, updateAvailable: false, error: '组件更新尚未就绪',
          };
        }
        const report = await componentUpdater.check();
        const item = report.results.find((entry) => entry.id === 'yt-dlp');
        return item ?? {
          id: 'yt-dlp', label: 'yt-dlp', installedVersion: '',
          latestVersion: null, updateAvailable: false, error: '检查结果缺少 yt-dlp',
        };
      },
      readPersistedLatest: () => {
        const raw = host.m4.task.config.get<string>('advanced', 'engineUpdateLatest');
        return typeof raw === 'string' ? raw.trim() : '';
      },
      persistLatest: async (version: string) => {
        await host.m4.task.config.setDomain('advanced', { engineUpdateLatest: version });
      },
      intakeGate,
      hostPolicy: isTrustedReleaseHost,
      openResponse: updateNetwork.openResponse,
      installedVersion: engineVersion === 'unknown' ? '' : engineVersion,
    });

    // 0.2.1 (D-94) / D-321: the engine gets its own startup check, throttled to
    // once a day. It still never interrupts start-up with a modal — but it is no
    // longer a log line nobody sees: the result is persisted and the Settings
    // panel opens on 「发现新版本 x，可以一键下载」 with a real download button.
    const engineAuto = host.m4.task.config.get<boolean>('advanced', 'autoCheckEngineUpdate') !== false;
    const lastEngineRaw = host.m4.task.config.get<string>('advanced', 'lastEngineUpdateCheckAt');
    const lastEngineMs = typeof lastEngineRaw === 'string' && lastEngineRaw.trim() !== ''
      ? Date.parse(lastEngineRaw)
      : Number.NaN;
    const engineDue = Number.isNaN(lastEngineMs) || Date.now() - lastEngineMs >= 24 * 60 * 60 * 1000;
    if (engineAuto && engineDue && engineUpdater !== null) {
      const updater = engineUpdater;
      void updater.check().then(async () => {
        await host.m4.task.config.setDomain('advanced', {
          lastEngineUpdateCheckAt: ports.clock.nowIso(),
        });
      }).catch(() => undefined);
    }

    // 0.2.1 (D-93): the app updater, now on GitHub Releases rather than the
    // electron-updater generic feed (which needs `latest.yml` we do not publish).
    appUpdater = createAppUpdateService({
      // D-214 / D-384 / D-385: update-only HttpPort for Releases JSON; the
      // installer uses resumableDownloadToFile + net.request() for pause/Range.
      ports: updatePorts,
      updateHttp: updateNetwork.httpPort,
      resumeDownloader: (request) => resumableDownloadToFile({ ...request, openResponse: updateNetwork.openResponse }),
      logger,
      config: host.m4.task.config,
      currentVersion: appVersion,
      source: UPDATE_REPO,
      updatesDir: join(dataDir.dataDir, 'updates'),
      openExternal: async (url: string) => { await shell.openExternal(url); },
      // D-284 / D-355: quit first, launch the STAGED installer after exit.
      launchAfterExit: (installerPath, context) => scheduleInstallerAfterExit(installerPath, context),
      trashPartial: async (path: string) => shell.trashItem(path),
      quit: () => { app.quit(); },
    });

    // Covers: one attempt per task, triggered the moment the probe result is
    // known (first progress event) and once at boot for restored tasks.
    // D-103: `ensure()` now hits the local file first, so the boot restore is
    // also what rebuilds the task -> cover references before the first prune.
    const ensureCover = (taskId: string): Promise<string | null> => {
      const record = host.m4.task.queue.get(taskId);
      const url = record?.mediaInfo?.thumbnail ?? null;
      if (url === null) return Promise.resolve(null);
      // external online audit P3: the cover of a private-mode task is
      // PRE-marked purgePending at ensure time, so an abnormal exit (crash /
      // taskkill — private records are never persisted, D-240, and the
      // close-time purge never ran) leaves residue the boot prune can recycle
      // regardless of the auto-clean switch. A still-running task stays safe:
      // the purge-pending channel sits behind the policy's live guard.
      return thumbnails.ensure(taskId, url, { privateCover: record?.privateMode === true });
    };
    host.m4.task.queue.onEvent((event) => {
      if (event.type === 'progress') { void ensureCover(event.taskId); return; }
      if (event.type === 'state-changed' && event.to === 'Running') void ensureCover(event.taskId);
    });
    let bootCovers = 0;
    const bootCoverAttempts: Promise<string | null>[] = [];
    for (const record of host.m4.task.queue.list()) {
      if (bootCovers >= 20) break;
      if (record.mediaInfo?.thumbnail) { bootCoverAttempts.push(ensureCover(record.id)); bootCovers += 1; }
    }
    // Never delay the first frame, and never prune before the references above
    // have been attached. A failed/slow fetch cannot block housekeeping.
    // D-252: the boot pass runs regardless of the auto-clean switch — with the
    // switch off, `prune()` internally recycles ONLY the `purgePending` entries
    // a private-mode close marked (privacy correctness), never the regular
    // age/budget/lost-reference sweep.
    void Promise.allSettled(bootCoverAttempts).then(async () => {
      await thumbnails.prune();
    }).catch(() => undefined);

    // D-291: empty per-task temp dirs are pure residue (yt-dlp only removes
    // them on a clean success, D-118). The sweep is `rmdir`-only, so a folder
    // holding a resumable `.part` is kept by the filesystem itself. Never
    // awaited: housekeeping must not delay the first frame.
    // D-291: private-mode tasks park their partials under the private tree;
    // those records are never persisted (D-240), so the only way to find their
    // orphaned folders after a crash is to scan that root too.
    const privateRoot = expandEnvVars(PRIVATE_OUTPUT_DIR, process.env);
    const privateWorkRoot = hasUnresolvedEnvToken(privateRoot)
      ? []
      : [`${privateRoot.replace(/[\\/]+$/, '')}/work`];
    void sweepEmptyTempDirs(createTempDirIo(), {
      recordTempDirs: host.m4.task.queue.list().map((record) => tempDirOf(record)),
      workRoots: [join(dataDir.dataDir, 'work'), ...privateWorkRoot],
    }).then(async (removed) => {
      if (removed > 0) await logger.info('task-temp', 'empty temp dirs removed', { removed });
    }).catch(() => undefined);

    // A2 (D-343): credential working copies left behind by a crash or a forced
    // quit. Nothing is running at this point — D-209 keeps restored tasks from
    // auto-starting — so every directory under `<dataDir>/auth-work` is
    // residue. Direct unlink, never the recycle bin (D-341). Never awaited:
    // housekeeping must not delay the first frame.
    void authRuntime.lease.sweep().then(async (removed) => {
      if (removed > 0) await logger.info('auth-work', 'stale credential leases removed', { removed });
    }).catch(() => undefined);

    // Never awaited: a slow network must not delay the first frame.
    // D-384: offline discovery of a paused installer partial runs FIRST (local
    // fs only, no network) so a restart shows the resume entry even when the
    // 6 h auto-check throttle below would skip check().
    void appUpdater.discoverPaused().then(() => {
      if (appUpdater.shouldAutoCheck()) return appUpdater.check();
      return undefined;
    }).catch(() => undefined);
    await logger.info('data-dir', 'resolved', {
      mode: dataDir.mode, dataDir: dataDir.dataDir, reason: dataDir.reason,
    });

    return host;
  };
}

/**
 * Where engine bytes come from (M5-5).
 *
 * The official HTTPS release feed is 国际网 (N3) and therefore out of scope for
 * this round. What IS supported is an operator-supplied directory — an intranet
 * share or a USB stick holding `yt-dlp.exe` + `SHA2-256SUMS` — which is exactly
 * how a domestic/offline deployment would ship an engine update:
 *
 *     YTVDLT_ENGINE_SOURCE_DIR=D:/updates/yt-dlp
 *
 * Without the variable there is no source, and `selfUpdate()` reports
 * "nothing changed" instead of pretending.
 */
function resolveEngineUpdateSource(ports: CorePorts, _runtimeDir: string): EngineUpdateSource | null {
  const dir = (process.env['YTVDLT_ENGINE_SOURCE_DIR'] ?? '').trim();
  if (dir === '') return null;
  return new LocalDirUpdateSource({ dir, ports });
}

/**
 * D-284 / D-289 / D-291: start the verified installer ONLY after this process
 * is gone. The waiter (PID poll + `--updated` + ACK handshake + retry log)
 * lives in `installer-waiter.ts` so it stays unit-testable without importing
 * Electron; see that file for the full failure chain it closes.
 */
function scheduleInstallerAfterExit(installerPath: string, context?: Parameters<typeof realInstallerWaiter>[1]): Promise<boolean> {
  return realInstallerWaiter(installerPath, context);
}

/**
 * Where the component feed lives (D-67). Empty = feature disabled, and the
 * settings button explains why instead of failing silently.
 *
 * Precedence: `YTVDLT_COMPONENT_FEED` (deployment override) →
 * `advanced.componentFeedUrl` (user setting).
 *
 * D-161: HTTPS is REQUIRED by default. A plain-HTTP mirror (intranet NAS / LAN)
 * needs the explicit deployment opt-in `YTVDLT_ALLOW_HTTP_COMPONENT_FEED=1`;
 * without it the feed is silently disabled rather than fetched over cleartext.
 * The opt-in is the documented risk confirmation: SHA-256 over the same
 * untrusted link cannot detect a simultaneous manifest+binary substitution.
 *
 * 0.2.1 (D-94): yt-dlp no longer depends on this — it carries its own official
 * feed. This value now only feeds components that have no feed of their own
 * (aria2c), which is the domestic-mirror case.
 */
function resolveComponentFeed(config: M5Host['m4']['task']['config']): string | null {
  const fromEnv = (process.env['YTVDLT_COMPONENT_FEED'] ?? '').trim();
  const raw = fromEnv !== ''
    ? fromEnv
    : String(config.get<string>('advanced', 'componentFeedUrl') ?? '').trim();
  const allowInsecureHttp = (process.env['YTVDLT_ALLOW_HTTP_COMPONENT_FEED'] ?? '').trim() === '1';
  return allowedComponentFeed(raw, allowInsecureHttp);
}

/**
 * The `electron-updater` path (`app-updater.ts`) is deliberately no longer
 * called from start-up: the public releases ship no `latest.yml`, so the
 * generic feed can only answer 404. `app-update-service.ts` replaces it with a
 * GitHub-Releases check that verifies the installer itself before running it.
 * `app-updater.ts` stays compiled because its coordinator/interval rules are
 * still the reference for a future self-hosted feed (D-93).
 */
