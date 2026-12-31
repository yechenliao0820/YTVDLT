/**
 * M5Host — composes the M4 host with the M5 IPC surface (M5-0).
 *
 * `createM4Host()` already assembles queue/restore/batch/notifications/templates/
 * task-detail; this file adds the channels the renderer needs to actually DRIVE
 * those services (task list, task detail, the seven actions, template CRUD,
 * settings), and exposes one gateway so `registerAll()` registers everything.
 *
 * Still no `electron` import: the window, tray and nativeTheme live in
 * `bootstrap.ts`, which takes them injected. That keeps this composition
 * L0-testable — which is the only honest way to verify it in an environment
 * without an Electron binary (D-39).
 */
import type { TaskDetailAction } from '@ytvdlt/core';
import { createM4Host, type M4Host, type M4HostOptions } from './m4-host.js';
import {
  createM5Handlers, M5_CHANNELS,
  type AppUpdatePortLike, type AppearanceDto, type ComponentUpdatePortLike,
  type EngineUpdatePortLike,
  type PathPickerPort, type SubtitlePreviewPortLike, type SystemAppearancePort,
  type TaskDetailPort, type TaskListPort, type ThumbnailPort, type TrashFilesPort,
} from './m5-channels.js';
import type { IpcGateway, IpcHandler } from './ipc-gateway.js';
import type { LocalFileStatusPort } from './local-file-status.js';
import type { TempDirIo } from './task-temp-cleanup.js';
import type { ISystemStartupPort } from '@ytvdlt/shared';
import { IPC_CHANNELS } from '@ytvdlt/shared';
import { assertHttpUrl } from '@ytvdlt/engine-ytdlp';
import { createTxtImportService } from './txt-import-service.js';
import type { TxtImportFilePort } from './txt-import-service.js';
import { randomUUID } from 'node:crypto';
import { PlaylistPreviewService } from './playlist-preview-service.js';
import { runWithPrecheckAuth } from './auth/auth-runtime.js';
import { SiteSupportService, type SiteSupportAuthPort } from './site-support-service.js';
import { createStarPromptService } from './star-prompt-service.js';
import { createPowerOffService, type PowerOffService } from './power-off-service.js';
import type { AuthLoginPortLike, AuthPortLike } from './m5-auth-handlers.js';
import type { ProfileIdLookup } from './auth/auth-runtime.js';
import type { FormatPreviewPortLike } from './format-preview-service.js';

export interface M5HostOptions extends M4HostOptions {
  /** OS probe (nativeTheme + registry accent); injected so tests stay offline. */
  readonly systemAppearance: SystemAppearancePort;
  /** D-166: HKCU Run entry writer; absent on non-Windows builds. */
  readonly systemStartup?: ISystemStartupPort;
  /** Called after SETTINGS_SET so the Electron layer can repaint native chrome. */
  readonly onAppearanceChanged?: (snapshot: AppearanceDto) => void;
  /** Resolved data directory (portable vs %APPDATA%%) — shown in the About box. */
  readonly dataDir?: string;
  /** Why that directory won; surfaced so support can see it without a debugger. */
  readonly dataDirReason?: string;
  /** D-67: component (yt-dlp / aria2c) updater; absent = button disabled. */
  readonly componentUpdate?: ComponentUpdatePortLike;
  /** D-321: stateful engine update surface (check / download / cancel). */
  readonly engineUpdate?: EngineUpdatePortLike;
  /** D-93: app updater (GitHub Releases); absent = "此构建不含更新器". */
  readonly appUpdate?: AppUpdatePortLike;
  /** D-96: cached cover images; absent = letter badges. */
  readonly thumbnails?: ThumbnailPort;
  /** D-98: `%VAR%` expansion for the download roots. */
  readonly expandPath?: (raw: string) => string;
  /** D-98: native folder picker; absent = path rows stay read-only. */
  readonly pathPicker?: PathPickerPort;
  /** D-87: recycle-bin adapter for "also delete local files". */
  readonly trashFiles?: TrashFilesPort;
  /** D-120: local artifact state probe; absent keeps the old (no field) DTO. */
  readonly fileStatus?: LocalFileStatusPort;
  /** D-291: temp-dir cleanup primitives; absent = cleanup skipped (tests). */
  readonly tempDirIo?: TempDirIo;
  /** Subtitle preview (stage 2): live probe + ticket store; absent = disabled. */
  readonly subtitlePreview?: SubtitlePreviewPortLike;
  /** Task 3: live format preview + ticket store; absent = disabled. */
  readonly formatPreview?: FormatPreviewPortLike;
  /** Task 3: lease-free account lookup for format-ticket consistency. */
  readonly profileOf?: (url: string) => Promise<ProfileIdLookup>;
  /**
   * TXT batch import: the native picker/read adapter. Absent = both channels
   * report TXT_IMPORT_UNAVAILABLE (unit-test builds stay offline).
   */
  readonly txtImportFile?: TxtImportFilePort;
  /**
   * D-134 / D-135: absolute path of the engine `options.engine` wraps.
   *
   * Half of the supported-site cache identity (§3.2). Passed explicitly rather
   * than read off the engine object because `DownloadEngine` is FROZEN at five
   * methods and carries no path; this is the same value the bootstrap handed to
   * the engine factory, so the two cannot drift.
   *
   * REQUIRED, not optional (R1-02): while it was optional the caller could omit
   * it, the host filled in `''`, and the catalog slot was written with the
   * engine's own reported path but looked up with `''` — the two never matched,
   * so every panel open re-spawned `--list-extractors`. A required field turns
   * that silent write-off into a compile error at the call site.
   */
  readonly enginePath: string;
  /** D-134: where catalog/pre-check diagnostics go; absent = silent. */
  readonly siteSupportLogger?: {
    warn(scope: string, message: string, detail?: Record<string, unknown>): Promise<void> | void;
    error(scope: string, message: string, detail?: Record<string, unknown>): Promise<void> | void;
  };
  /**
   * D-134 / D-135: the network context a pre-check should run under.
   *
   * A function, not a value: the user can change proxy / cookies while the app
   * is open, and a pre-check that kept the startup snapshot would answer for a
   * network the download no longer uses.
   *
   * REQUIRED (R1-01): it was optional, the bootstrap simply omitted it, and the
   * pre-check then ran WITHOUT the user's proxy / cookies / UA — on a network
   * that needs a proxy every URL degrades to `INDETERMINATE` and the feature
   * looks implemented while doing nothing. Nothing failed, nothing was logged.
   * Making it required means "I have no network context" has to be stated as
   * `() => ({})` at the call site instead of happening by omission.
   */
  readonly siteSupportNetwork: () => {
    readonly proxy?: string;
    readonly cookiesFile?: string;
    readonly userAgent?: string;
  };
  /**
   * D-148: Electron `shell.openExternal`, injected by the entry file (the same
   * wrapper the app updater already uses). Absent = the "去 Star" button still
   * records its answer, just opens no page (unit-test builds).
   */
  readonly openExternal?: (url: string) => Promise<void>;
  /**
   * D-342: the auth-profile service (Cookie Vault + import tickets). Assembled
   * by `startup/host.ts`, which owns the two Electron adapters it needs
   * (`safeStorage` + the native picker). Absent = the four auth channels answer
   * `AUTH_UNAVAILABLE`.
   */
  readonly auth?: AuthPortLike;
  /**
   * A3 (D-346): in-app sign-in. Assembled by `startup/host.ts` from the
   * provider registry + the two Electron adapters. Absent = the five login
   * channels answer `AUTH_UNAVAILABLE`.
   */
  readonly authLogin?: AuthLoginPortLike;
  /**
   * A2 (D-343): the credential seam of the URL pre-check. Absent = this build
   * has no auth service and the pre-check keeps its exact pre-A2 behaviour.
   * Built by `startup/host.ts` from the SAME resolver + lease the queue uses,
   * so "pre-check account == download account" is structural.
   */
  readonly precheckAuth?: SiteSupportAuthPort;
}

/**
 * Pure data for the About box (M5-4). No `electron` import, no timestamp —
 * it is a snapshot the renderer can render and a test can compare verbatim.
 */
export interface AboutInfo {
  readonly appVersion: string;
  readonly runtimeDir: string;
  readonly dataDir: string;
  readonly dataDirReason: string;
  readonly runtime: readonly ['yt-dlp', 'node', 'ffmpeg'];
  readonly license: 'LGPL-3.0';
}

export interface M5Host {
  readonly m4: M4Host;
  /** Merged gateway: M3 fixture channels + M5 service channels. */
  readonly gateway: IpcGateway;
  /** Channels added by M5 (for the preload whitelist assertion). */
  readonly channels: readonly string[];
  /** Main-process ticket store; cleared on `before-quit`. */
  readonly playlistPreview: PlaylistPreviewService;
  /**
   * D-369: supported-sites / URL-precheck service. Exposed so the startup host
   * can `invalidate()` its caches after an in-app engine swap.
   */
  readonly siteSupport: SiteSupportService;
  readonly appearance: () => Promise<AppearanceDto>;
  /** Static About-box payload (M5-4). */
  readonly aboutInfo: () => AboutInfo;
  /** Delegates to the M4 host; kept here so callers depend on one object. */
  readonly taskDetail: M4Host['taskDetail'];
  /**
   * D-324: the Windows "shut down when this queue finishes" singleton, or
   * `undefined` on a build that cannot power the machine off. The quit
   * pipeline calls `abortOnQuit()` so a pending `shutdown /s` never outlives
   * the app.
   */
  readonly powerOff?: PowerOffService;
  readonly dispose: () => void;
}

/** Compose several handler maps into one gateway (first registration wins). */
export function mergeGateways(...gateways: readonly IpcGateway[]): IpcGateway {
  const handlers = new Map<string, IpcHandler>();
  for (const gateway of gateways) {
    for (const [channel, handler] of gateway.handlers) {
      if (handlers.has(channel)) throw new Error(`[m5-host] duplicate channel: ${channel}`);
      handlers.set(channel, handler);
    }
  }
  return {
    handlers,
    async dispatch(channel: string, payload: unknown): Promise<unknown> {
      const handler = handlers.get(channel);
      if (handler === undefined) throw new Error(`[ipc] unregistered channel: ${channel}`);
      return handler(payload ?? {});
    },
    registerAll(registrar): void {
      for (const [channel, handler] of handlers) {
        registrar.register(channel, (payload: unknown, event?: unknown) => handler(payload ?? {}, event));
      }
    },
  };
}

/** Adapt the M4 task detail service to the narrow port M5 channels need. */
function detailPort(host: M4Host): TaskDetailPort {
  return {
    perform: (taskId: string, action: TaskDetailAction) => host.taskDetail.perform(taskId, action),
  };
}

/**
 * D-131: adapt the existing D-120 recycle-bin port to the queue's narrow
 * cleanup hook. `trashed` / `missing` (and legacy string replies) mean the
 * file is no longer on disk; a real OS `error` keeps BOTH the file and its
 * artifact record. A thrown adapter degrades to "remove nothing" — cleanup is
 * cosmetic and must never fail a verified download.
 *
 * D-209: this hook now runs the SAME `TrashFilesPort.preflight` gate the
 * `TASK_ACTION` withFiles branch runs (D-207) before anything reaches the
 * recycle bin. The queue's own rules are name-level: the artifact intake gate
 * only proves the STRING is inside the output roots, and the adapter's
 * per-entry `lstat` only inspects the LAST component — on Windows a junction
 * in a middle component makes `<videoDir>/link/clip.en.srt` resolve anywhere.
 * A refused pre-flight answers "removed nothing", so the files stay and every
 * artifact/link survives (cleanup is skipped, the download keeps Completed).
 * Provably-gone entries (`missingPaths`) are reported as removed, preserving
 * the D-120 idempotent contract. A port without `preflight` (legacy fakes)
 * keeps its exact previous behaviour. D-221 re-audit: the recycler runs the
 * pre-flight itself, so its confirmed canonical roots (`verificationRoots`)
 * are bound into the executor call — root identity is re-verified before the
 * recycle bin, same as the withFiles branch.
 */
function makeSubtitleRecycler(
  port: TrashFilesPort,
): (paths: readonly string[], roots: readonly string[]) => Promise<readonly string[]> {
  return async (paths, roots) => {
    try {
      let targets: readonly string[] = paths;
      let provablyGone: readonly string[] = [];
      // D-221 re-audit · root binding: the recycler runs the pre-flight right
      // here, so the verdict's confirmed canonical roots (`verificationRoots`)
      // are available and travel into the executor call — the executor then
      // re-verifies root identity before anything destructive and judges the
      // per-entry re-validation against the pre-flight-confirmed roots, same
      // as the withFiles branch. `undefined` for ports without `preflight`
      // (legacy fakes) or verdicts without the field → previous behaviour.
      let boundVerificationRoots: readonly string[] | undefined;
      if (port.preflight !== undefined) {
        const verdict = await port.preflight(paths, roots);
        // ONE unprovable path refuses the whole batch: nothing is trashed, so
        // a legitimate sibling can never be recycled and then abandoned in the
        // bin behind a refusal.
        if (verdict.kind === 'refused') return [];
        provablyGone = verdict.missingPaths;
        boundVerificationRoots = verdict.verificationRoots;
        const gone = new Set(provablyGone);
        targets = paths.filter((path) => !gone.has(path));
      }
      // D-207/D-209 backstop: the pre-flight-bound trusted roots (non-null —
      // the queue refuses `null` roots before ever calling this hook)
      // re-validated in the executor immediately before `trashItem`, same as
      // the withFiles branch. A port whose `trash` ignores the optional
      // roots / third argument (legacy fake) simply keeps its previous
      // behaviour.
      const outcomes = targets.length === 0
        ? []
        : await port.trash(targets, roots, boundVerificationRoots);
      const trashed = outcomes
        .filter((entry) => typeof entry === 'string'
          || entry.status === 'trashed' || entry.status === 'missing')
        .map((entry) => (typeof entry === 'string' ? entry : entry.path));
      return [...provablyGone, ...trashed];
    } catch {
      return [];
    }
  };
}

export async function createM5Host(options: M5HostOptions): Promise<M5Host> {
  const m4 = await createM4Host({
    ...options,
    // D-131: the production queue now honours keepSubtitleFile=false through
    // the SAME `shell.trashItem` adapter as "also delete local files".
    ...(options.trashFiles === undefined
      ? {} : { recycleSubtitleFiles: makeSubtitleRecycler(options.trashFiles) }),
  });

  const queue: TaskListPort = {
    list: () => m4.task.queue.list(),
    get: (taskId: string) => m4.task.queue.get(taskId),
    // D-164: the queue owns the FIFO; the channel layer must not guess.
    isPending: (taskId: string) => m4.task.queue.isPending?.(taskId) === true,
    autoRetryOf: (taskId: string) => m4.task.queue.autoRetryOf?.(taskId),
  };

  // D-327: the download-control panel edits the RUNNING slot limit. `get` is
  // the queue's own getter (not the `general.concurrency` mirror) and `set`
  // returns the clamped value it applied, so the renderer never re-derives 1..8.
  const queueControl = {
    get: (): number => m4.task.queue.concurrency,
    set: (value: number): number => m4.task.queue.setConcurrency(value),
  };

  // Live playlist probe: the real yt-dlp engine, an opaque UUID ticket and the
  // same 5-minute / single-use / URL-bound cache contract as subtitle preview.
  // D-348: the listing runs under the account this URL resolves to, so a
  // private or members-only playlist can be listed at all.
  const precheckAuth = options.precheckAuth;
  const playlistPreview = new PlaylistPreviewService({
    probe: (url: string, cookiesFile?: string) => options.engine.probePlaylist(url, {
      jsRuntimePath: options.jsRuntimePath,
      noPlaylist: false,
      flatPlaylist: true,
      ...(cookiesFile === undefined ? {} : { cookiesFile }),
    }),
    ...(precheckAuth === undefined ? {} : {
      withAuth: (url, run) => runWithPrecheckAuth(precheckAuth, url, run),
      // D-349: account-keyed in-flight de-duplication. Lease-free by design —
      // this runs on every preview click just to pick a map key.
      profileOf: (url: string) => precheckAuth.profileIdFor(url),
    }),
    clock: options.ports.clock,
    newId: () => randomUUID(),
  });

  // D-134 / D-369: supported-site discovery + per-URL pre-check. No engine is
  // spawned until asked. Engine identity (path + live version) changes the cache
  // key by construction; concrete type lets startup call `invalidate()` on swap.
  const siteSupport = new SiteSupportService({
    engine: options.engine,
    // Required upstream (R1-02), so this can never silently become `''`.
    enginePath: options.enginePath,
    // The LIVE engine version, not `options.engineVersion` (a startup snapshot
    // string): the whole point of the cache identity is to notice a self-update,
    // and a frozen string could never change.
    engineVersion: () => options.engine.version(),
    jsRuntimePath: options.jsRuntimePath,
    clock: options.ports.clock,
    ...(options.siteSupportLogger === undefined ? {} : { logger: options.siteSupportLogger }),
    // Always forwarded: the option is required upstream (R1-01), so there is no
    // "forgot to pass it" branch left to compile.
    network: options.siteSupportNetwork,
    ...(options.precheckAuth === undefined ? {} : { auth: options.precheckAuth }),
  });

  // D-148: the "Star on GitHub" nudge. TIMING NOTE: this runs after
  // `createM4Host()` has awaited `config.load()` (task-host.ts), so the five
  // `advanced.starPrompt*` keys are already the user's real stored values when
  // `recordLaunch()` bumps the launch counter — the record happens during host
  // assembly, i.e. before the window finishes loading, and never delays it
  // (fire-and-forget: a failed config write must not block start-up).
  const starPrompt = createStarPromptService({
    config: m4.task.config,
    clock: options.ports.clock,
    appVersion: options.appVersion,
    ...(options.openExternal === undefined ? {} : { openExternal: options.openExternal }),
    ...(options.siteSupportLogger === undefined ? {} : { logger: options.siteSupportLogger }),
  });
  void starPrompt.recordLaunch().catch(() => undefined);

  // D-324: the Windows-only "shut down when this queue finishes" singleton.
  // Constructing it costs nothing (no timer, no process until a user arms it);
  // `armed` is memory only, so a restart simply forgets the request. Every
  // non-win32 build constructs nothing and the two channels answer
  // `supported:false` — there is deliberately no osascript / systemctl branch.
  const powerOff = options.ports.env.platform() === 'win32'
    ? createPowerOffService({
      supported: true,
      queue: m4.task.queue,
      now: () => options.ports.clock.nowEpochMs(),
    })
    : undefined;

  const handlers = createM5Handlers({
    queue,
    // D-327: the live slot limit behind DOWNLOAD_CONTROL_GET/SET.
    queueControl,
    taskDetail: detailPort(m4),
    templates: m4.commandTemplates,
    config: m4.task.config,
    systemAppearance: options.systemAppearance,
    ...(options.systemStartup === undefined ? {} : { systemStartup: options.systemStartup }),
    ...(options.onAppearanceChanged === undefined ? {} : { onAppearanceChanged: options.onAppearanceChanged }),
    ...(options.componentUpdate === undefined ? {} : { componentUpdate: options.componentUpdate }),
    // D-344: without this pass-through the panel had no `engine` field to paint.
    ...(options.engineUpdate === undefined ? {} : { engineUpdate: options.engineUpdate }),
    ...(options.appUpdate === undefined ? {} : { appUpdate: options.appUpdate }),
    ...(options.thumbnails === undefined ? {} : { thumbnails: options.thumbnails }),
    ...(options.expandPath === undefined ? {} : { expandPath: options.expandPath }),
    ...(options.pathPicker === undefined ? {} : { pathPicker: options.pathPicker }),
    ...(options.trashFiles === undefined ? {} : { trashFiles: options.trashFiles }),
    ...(options.fileStatus === undefined ? {} : { fileStatus: options.fileStatus }),
    ...(options.tempDirIo === undefined ? {} : { tempDirIo: options.tempDirIo }),
    ...(options.subtitlePreview === undefined ? {} : { subtitlePreview: options.subtitlePreview }),
    ...(options.formatPreview === undefined ? {} : { formatPreview: options.formatPreview }),
    ...(options.profileOf === undefined ? {} : { profileOf: options.profileOf }),
    // D-114: the authoritative build identity. Sourced from the same
    // `app.getVersion()` the package metadata carries, never from a literal.
    appInfo: {
      version: options.appVersion,
      name: 'YTVDLT',
      packaged: options.ports.env.isPackaged(),
    },
    enqueueSingle: (input) => m4.enqueueSingle(input),
    playlistPreview,
    playlistBatch: (input) => m4.enqueuePlaylistBatchWithReport(input),
    siteSupport,
    // D-148: assembled above (config + clock + version + injected openExternal).
    starPrompt,
    ...(powerOff === undefined ? {} : { powerOff }),
    // D-173: the same injected `ClipboardPort` the TASK_ACTION copy actions
    // use (electron-entry hands it in). Absent = CLIPBOARD_WRITE reports
    // `CLIPBOARD_UNAVAILABLE` instead of a silent fake success.
    ...(options.clipboard === undefined ? {} : { clipboard: options.clipboard }),
    // D-342: the auth-profile service. Absent = the four auth channels report
    // AUTH_UNAVAILABLE rather than pretending a profile list exists.
    ...(options.auth === undefined ? {} : { auth: options.auth }),
    // D-346: the in-app sign-in service. D-344's lesson: a port that is not
    // forwarded here simply does not exist for the panels.
    ...(options.authLogin === undefined ? {} : { authLogin: options.authLogin }),
    // TXT import reuses the ENGINE's own URL whitelist (assertHttpUrl), the
    // same one `argv-builder-download.ts` calls before building argv. We do
    // not invent a site registry: whether yt-dlp supports a host is decided
    // by yt-dlp when the existing engine runs.
    ...(options.txtImportFile === undefined ? {} : {
      txtImport: createTxtImportService({
        pickFile: options.txtImportFile,
        validateUrl: assertHttpUrl,
        enqueueBatch: (input) => m4.enqueueTxtBatch(input),
        // D-134: the same pre-check the single path uses. Applied here because
        // the renderer never receives these URLs (D-129 trust boundary), so this
        // is the only place the rule can be enforced for a TXT import.
        siteSupport,
      }),
    }),
  });

  const m5Gateway: IpcGateway = {
    handlers,
    async dispatch(channel: string, payload: unknown): Promise<unknown> {
      const handler = handlers.get(channel);
      if (handler === undefined) throw new Error(`[ipc] unregistered channel: ${channel}`);
      return handler(payload ?? {});
    },
    registerAll(registrar): void {
      for (const [channel, handler] of handlers) {
        registrar.register(channel, (payload: unknown, event?: unknown) => handler(payload ?? {}, event));
      }
    },
  };

  const gateway = mergeGateways(m4.gateway, m5Gateway);

  const aboutInfo = (): AboutInfo => ({
    appVersion: options.appVersion,
    runtimeDir: options.ports.env.runtimeDir(),
    dataDir: options.dataDir ?? options.ports.env.appDataDir(),
    dataDirReason: options.dataDirReason ?? '',
    runtime: ['yt-dlp', 'node', 'ffmpeg'],
    license: 'LGPL-3.0',
  });

  return {
    m4,
    gateway,
    channels: M5_CHANNELS,
    playlistPreview,
    // D-369: returned so the startup host can invalidate the site-support
    // caches after an in-app engine swap (D-365/D-367 override path).
    siteSupport,
    appearance: async () => gateway.dispatch(IPC_CHANNELS.SETTINGS_GET, {}) as Promise<AppearanceDto>,
    aboutInfo,
    taskDetail: m4.taskDetail,
    ...(powerOff === undefined ? {} : { powerOff }),
    dispose: () => {
      powerOff?.dispose();
      m4.dispose();
    },
  };
}
