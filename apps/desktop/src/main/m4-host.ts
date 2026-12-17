/**
 * M4Host — main-process assembly of the M4 capabilities (no `electron` import).
 *
 * Before this file, the queue / notifications / task detail / command templates
 * existed but nothing assembled them. `createM4Host()` wires them over injected
 * ports so:
 *   - boot restores the previous session's tasks;
 *   - `PLAYLIST_ENQUEUE` actually creates tasks (probe → build → enqueueBatch);
 *   - queue events feed `NotificationCenter`;
 *   - the seven task-detail actions have a real service;
 *   - command templates are loaded and ready for the M5 IPC surface.
 *
 * The desktop entry (`app-host.ts`, which imports `electron`) should pass
 * `createAppHost()` ports into this function once a window exists (M5-4).
 *
 * P6 拆分 (D-302/D-303): the defaults assembly lives in m4-defaults.ts, the
 * format folding in m4-format.ts, the path helpers in m4-paths.ts and the
 * three intake flows in m4-intake-{single,playlist,txt}.ts — this file stays
 * the composition root and re-exports the moved public surface unchanged.
 */
import type {
  CorePorts, DownloadEngine, PlaylistInfo,
} from '@ytvdlt/shared';
import {
  CommandTemplateStore, NotificationCenter, TaskDetailService,
  buildErrorReport, formatErrorReport,
  type ClipboardPort, type IArtifactVerifier, type DesktopNotification, type TaskQueueDeps,
} from '@ytvdlt/core';
import { createTaskHost, type TaskHost } from './task-host.js';
import { createIpcGateway, type IpcGateway } from './ipc-gateway.js';
import type { AuthIntakeResolution } from './auth/auth-refusal.js';
import type { TxtBatchRequest, TxtBatchResult } from './txt-import-service.js';
// P6A (D-302) + P6B (D-303): the defaults / format / path helpers and the
// three intake flows moved to their single-purpose modules; the re-exports
// below keep every old public surface of this file byte-identical for its
// consumers.
import { readDefaults, type M4Defaults } from './m4-defaults.js';
import { type SingleEnqueueInput } from './m4-format.js';
import { createSingleIntake } from './m4-intake-single.js';
import { createPlaylistIntake, type PlaylistEnqueueInput, type PlaylistBatchReport } from './m4-intake-playlist.js';
import { createTxtIntake } from './m4-intake-txt.js';
export {
  PRIVATE_DIR_UNRESOLVABLE, DOWNLOAD_DIR_UNRESOLVABLE,
  isPrivateDirUnresolvableError, isDownloadDirUnresolvableError, dirUnresolvableCode,
} from './m4-defaults.js';
export { applyFormatChoice } from './m4-format.js';
export type { SingleEnqueueInput } from './m4-format.js';
export { resolveAria2cPath } from './m4-paths.js';
export type { PlaylistEnqueueInput, PlaylistBatchFailure, PlaylistBatchReport } from './m4-intake-playlist.js';

export interface M4HostOptions {
  ports: CorePorts;
  engine: DownloadEngine;
  verifier: IArtifactVerifier;
  jsRuntimePath: string;
  /** D-167: dev-only L1 fixtures. Absent in a packaged build → no PROBE channel. */
  videoFixturePath?: string;
  playlistFixturePath?: string;
  appVersion: string;
  engineVersion: string;
  snapshotPath?: string;
  configPath?: string;
  concurrency?: number;
  clipboard?: ClipboardPort;
  /** Injected Electron adapter; absent = notifications are only recorded. */
  notificationAdapter?: { show(notification: DesktopNotification): boolean };
  /**
   * M5 append-only: absolute path of the bundled `aria2c.exe`.
   *
   * D-111: NO LONGER used implicitly. It is only handed to a request when
   * `network.aria2cPath` says `'bundled'` (explicit opt-in); the default path is
   * yt-dlp's own downloader, because an external downloader suppresses the
   * byte-level progress the queue card depends on. See `resolveAria2cPath`.
   */
  bundledAria2cPath?: string;
  /**
   * D-117: `%USERVIDEOS%` and friends. Injected by the Electron entry (which is
   * the only layer allowed to call `app.getPath`); absent in unit tests, where
   * the token stays literal exactly as before.
   */
  expandPath?: (raw: string) => string;
  /**
   * D-117 / D-118: the app-private, always-writable directory (`<dataDir>/work`).
   *
   * Used for two things: the artefact manifest, and — when it is on the same
   * volume as the output — the per-task temp folder that holds `.part` /
   * `.ytdl`. Empty/absent keeps the legacy behaviour (manifest next to the
   * media, no temp dir at all).
   */
  internalWorkDir?: string;
  /**
   * D-131: recycle-bin hook for `keepSubtitleFile=false` cleanup. Wired by
   * `createM5Host()` from the existing D-120 `TrashFilesPort`; absent in the
   * M4-only unit tests, which keep the pre-D-131 behaviour.
   * D-209: the second argument carries the task's own trusted output roots so
   * the adapter can run the D-207 realpath pre-flight before trashing.
   */
  recycleSubtitleFiles?: (
    paths: readonly string[],
    roots: readonly string[],
  ) => Promise<readonly string[]>;
  /**
   * A2 (D-343): the credential lease handed to `TaskQueue`. Absent = the
   * queue keeps its pre-A2 behaviour (the request's own `cookiesFile`).
   */
  authLease?: TaskQueueDeps['authLease'];
  /**
   * A2 (D-343): intake-time credential resolution (one call per URL).
   */
  resolveAuth?: (url: string) => Promise<AuthIntakeResolution>;
}

export interface M4Host {
  readonly ports: CorePorts;
  readonly task: TaskHost;
  readonly notifications: NotificationCenter;
  readonly taskDetail: TaskDetailService;
  readonly commandTemplates: CommandTemplateStore;
  readonly gateway: IpcGateway;
  /** Real batch enqueue used by the `PLAYLIST_ENQUEUE` IPC channel. */
  enqueuePlaylistBatch(input: PlaylistEnqueueInput): Promise<readonly string[]>;
  /** Same implementation, with the honest per-item outcome for the live UI. */
  enqueuePlaylistBatchWithReport(input: PlaylistEnqueueInput): Promise<PlaylistBatchReport>;
  /** D-69: real single-video enqueue backing the `DOWNLOAD_START` IPC channel. */
  enqueueSingle(input: SingleEnqueueInput): Promise<readonly string[]>;
  /** TXT batch import: N independent TaskRecords via `TaskQueue.enqueueBatch()`. */
  enqueueTxtBatch(input: TxtBatchRequest): Promise<TxtBatchResult>;
  /** Restore result from the boot path. */
  readonly restore: TaskHost['restore'];
  /** Detach the queue listener (tests / hot reload). */
  dispose(): void;
}

/**
 * P6B (D-303, 业主任务书): the read-only dependency bundle shared by the three
 * intake flows (single / playlist / TXT), assembled ONCE per host in
 * `createM4Host`. The intakes never read config / ports / clock on their own —
 * see the assembly site for the per-field contract.
 */
export interface M4IntakeContext {
  /** The shared FIFO: `enqueue`, `enqueueBatch` and `get` (batch recovery). */
  readonly queue: TaskHost['queue'];
  /** The ONE config reader (m4-defaults.ts) — called fresh per submission. */
  readonly readDefaults: () => M4Defaults;
  /** The host clock (`ports.clock.nowIso()`). */
  readonly nowIso: () => string;
  /** D-117 expander; absent in unit harnesses → tokens stay literal. */
  readonly expandPath?: (raw: string) => string;
  /** D-118 internal work root; absent → the legacy no-temp-dir behaviour. */
  readonly internalWorkDir?: string;
  /** D-69 playlist resolution with the single-video fallback. */
  readonly resolvePlaylist: (url: string) => Promise<PlaylistInfo>;
  /** The shared single/TXT id sequence: 1, 2, 3… per host (pre-incremented). */
  readonly nextSharedSeq: () => number;
  /**
   * A2 (D-343): resolve the credential binding for ONE url, before the record
   * exists. Absent = this build has no auth service and every record is
   * enqueued exactly as before A2.
   */
  readonly resolveAuth?: (url: string) => Promise<AuthIntakeResolution>;
}

export async function createM4Host(options: M4HostOptions): Promise<M4Host> {
  const { ports } = options;
  const task = await createTaskHost({
    ports,
    engine: options.engine,
    verifier: options.verifier,
    jsRuntimePath: options.jsRuntimePath,
    ...(options.snapshotPath === undefined ? {} : { snapshotPath: options.snapshotPath }),
    ...(options.configPath === undefined ? {} : { configPath: options.configPath }),
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    ...(options.recycleSubtitleFiles === undefined
      ? {} : { recycleSubtitleFiles: options.recycleSubtitleFiles }),
    ...(options.authLease === undefined ? {} : { authLease: options.authLease }),
    ...(options.internalWorkDir === undefined ? {} : { internalWorkDir: options.internalWorkDir }),
    ...(options.expandPath === undefined ? {} : { expandPath: options.expandPath }),
  });

  const commandTemplates = new CommandTemplateStore({ ports });
  await commandTemplates.init();

  const notifications = new NotificationCenter({ ports });
  const unsubscribe = task.queue.onEvent((event) => {
    const notification = notifications.handle(event);
    if (notification !== null) options.notificationAdapter?.show(notification);
  });

  const taskDetail = new TaskDetailService({
    ports,
    queue: task.queue,
    ...(ports.shell === undefined ? {} : { shell: ports.shell }),
    ...(options.clipboard === undefined ? {} : { clipboard: options.clipboard }),
    buildReport: (record) => buildErrorReport({
      task: record,
      appVersion: options.appVersion,
      engineVersion: options.engineVersion,
      os: `${ports.env.platform()} ${ports.env.osRelease()}`,
      stderr: record.error?.detail ?? '',
    }, ports.clock.nowIso()),
    formatReport: formatErrorReport,
  });

  /** D-69: a single-video URL is not a playlist; probe it directly instead of failing. */
  const resolvePlaylist = async (url: string): Promise<PlaylistInfo> => {
    try {
      return await options.engine.probePlaylist(url, {
        jsRuntimePath: options.jsRuntimePath,
        noPlaylist: false,
        flatPlaylist: true,
      });
    } catch {
      const info = await options.engine.probe(url, {
        jsRuntimePath: options.jsRuntimePath,
        noPlaylist: true,
        flatPlaylist: false,
      });
      const videoUrl = info.webpage_url !== '' ? info.webpage_url : url;
      return {
        id: info.id,
        title: info.title,
        _type: 'playlist',
        extractor_key: info.extractor_key,
        webpage_url: videoUrl,
        entries: [{
          id: info.id, title: info.title, url: videoUrl,
          duration: info.duration, _type: 'url',
        }],
      };
    }
  };

  /**
   * P6B (D-303, 业主任务书): the ONE read-only intake context shared by the
   * three intake flows (single / playlist / TXT). The intakes never touch
   * config / ports / clock on their own:
   *   - `readDefaults` is the SINGLE config reader — every submission calls
   *     it FRESH, so a settings change between submissions takes effect
   *     exactly as before the split;
   *   - `nextSharedSeq` exposes the per-host single/TXT id sequence (the
   *     pre-existing closure counter) behind one accessor;
   *   - `resolvePlaylist` is the D-69 single-video fallback above, consumed
   *     only by the playlist intake.
   */
  let singleSeq = 0;
  const intake: M4IntakeContext = {
    queue: task.queue,
    readDefaults: () => readDefaults(task.config, options.bundledAria2cPath, options.expandPath),
    nowIso: () => ports.clock.nowIso(),
    ...(options.expandPath === undefined ? {} : { expandPath: options.expandPath }),
    ...(options.internalWorkDir === undefined ? {} : { internalWorkDir: options.internalWorkDir }),
    resolvePlaylist,
    nextSharedSeq: () => { singleSeq += 1; return singleSeq; },
    ...(options.resolveAuth === undefined ? {} : { resolveAuth: options.resolveAuth }),
  };
  // P6B (D-303): the three intake flows are byte-identical moves into
  // m4-intake-{single,playlist,txt}.js over this context; the local names
  // below keep the gateway wiring and the M4Host return object untouched.
  const enqueueSingle = createSingleIntake(intake);
  const { enqueuePlaylistBatch, enqueuePlaylistBatchWithReport } = createPlaylistIntake(intake);
  const enqueueTxtBatch = createTxtIntake(intake);

  const gateway = createIpcGateway({
    readText: (path: string) => ports.fs.readText(path),
    ...(options.videoFixturePath === undefined ? {} : { videoFixturePath: options.videoFixturePath }),
    ...(options.playlistFixturePath === undefined ? {} : { playlistFixturePath: options.playlistFixturePath }),
    config: task.config,
    enqueuePlaylistBatch,
  });

  return {
    ports,
    task,
    notifications,
    taskDetail,
    commandTemplates,
    gateway,
    enqueuePlaylistBatch,
    enqueuePlaylistBatchWithReport,
    enqueueSingle,
    enqueueTxtBatch,
    restore: task.restore,
    dispose: unsubscribe,
  };
}
