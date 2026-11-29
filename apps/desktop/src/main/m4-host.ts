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
  CorePorts, DownloadEngine, DownloadRequest, FormatDomain, SubtitleDomain,
  PlaylistInfo, TaskRecord,
} from '@ytvdlt/shared';
import {
  CommandTemplateStore, NotificationCenter, TaskDetailService,
  buildDownloadRequest, buildErrorReport, buildPlaylistBatchRecordsByUrl, formatErrorReport,
  type ClipboardPort, type IArtifactVerifier, type DesktopNotification,
} from '@ytvdlt/core';
import { createTaskHost, type TaskHost } from './task-host.js';
import { createIpcGateway, type IpcGateway } from './ipc-gateway.js';
import type { TxtBatchRequest, TxtBatchResult, TxtBatchFailure } from './txt-import-service.js';
// P6A (D-302): the defaults / format / path helpers moved to their
// single-purpose modules; the re-exports below keep every old public surface
// of this file byte-identical for its consumers.
import { applyFormatChoice, type SingleEnqueueInput } from './m4-format.js';
import { dirUnresolvableCode, dirUnresolvableReason, readDefaults } from './m4-defaults.js';
import { resolveTempDirFor } from './m4-paths.js';
export {
  PRIVATE_DIR_UNRESOLVABLE, DOWNLOAD_DIR_UNRESOLVABLE,
  isPrivateDirUnresolvableError, isDownloadDirUnresolvableError, dirUnresolvableCode,
} from './m4-defaults.js';
export { applyFormatChoice } from './m4-format.js';
export type { SingleEnqueueInput } from './m4-format.js';
export { resolveAria2cPath } from './m4-paths.js';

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
}

export interface PlaylistEnqueueInput {
  readonly selectedIds: readonly string[];
  readonly playlistUrl: string;
  readonly kind: 'video' | 'audio';
  /**
   * Playlist batch import: the CACHED probe result. When present the batch
   * skips the second network probe entirely; the legacy M3 channel omits it
   * and keeps its original `resolvePlaylist()` behaviour.
   */
  readonly playlist?: PlaylistInfo;
  /** Per-batch format choices, folded in exactly like `enqueueSingle()`. */
  readonly quality?: FormatDomain['quality'];
  readonly audioQuality?: FormatDomain['audioQuality'];
  readonly audioFormat?: 'auto' | 'mp3' | 'm4a';
}

/** Real outcome of one batch; never rounded up to "all succeeded". */
export interface PlaylistBatchFailure {
  readonly id: string;
  readonly reason: string;
}
export interface PlaylistBatchReport {
  readonly requested: number;
  readonly enqueued: number;
  readonly failed: number;
  readonly taskIds: readonly string[];
  readonly failures: readonly PlaylistBatchFailure[];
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
 * Process-global sequence for production playlist task ids. Module scope (not
 * per-host) so two hosts in one process can never mint the same id.
 */
let playlistSeq = 0;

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

  /** D-69: real single-video download entry (registered on DOWNLOAD_START). */
  let singleSeq = 0;
  const enqueueSingle = async (
    input: SingleEnqueueInput,
  ): Promise<readonly string[]> => {
    const defaults = readDefaults(task.config, options.bundledAria2cPath, options.expandPath);
    // Stage 3: the per-task subtitle choice is a PATCH over the config defaults.
    // It is applied here (not written back to ConfigStore) so two concurrent
    // downloads cannot see each other's language choice.
    const subtitle: Partial<SubtitleDomain> = input.subtitlePatch === undefined
      ? defaults.subtitle
      : { ...defaults.subtitle, ...input.subtitlePatch };
    const base = buildDownloadRequest({
      taskId: 'single-template',
      url: input.url,
      kind: input.kind,
      defaults: { ...defaults, format: applyFormatChoice(defaults.format, input), subtitle },
    });
    const now = ports.clock.nowIso();
    const taskId = `single-${now.replace(/[^0-9]/g, '')}-${++singleSeq}`;
    // D-118: one resolved temp dir per task, shared by `-P temp:`, the child's
    // cwd/TEMP and the artefact manifest.
    const request: DownloadRequest = {
      ...base,
      taskId,
      url: input.url,
      paths: {
        ...base.paths,
        tempDir: resolveTempDirFor({ ...base, taskId, url: input.url }, taskId, options.expandPath, options.internalWorkDir),
      },
    };
    const record: TaskRecord = {
      id: taskId,
      url: input.url,
      kind: input.kind,
      state: 'Idle',
      createdAt: now,
      updatedAt: now,
      // Stage 3: a consumed preview fills this and the queue skips its probe.
      mediaInfo: input.mediaInfo ?? null,
      request,
      artifacts: [],
      lastPercent: null,
      error: null,
      privateMode: base.paths.privateMode,
      postprocessed: false,
    };
    await task.queue.enqueue(record);
    return [taskId];
  };

  /**
   * The ONE playlist batch implementation. Both the frozen M3 channel and the
   * new ticket-bound channel end up here; there is no parallel batch engine.
   *
   * D-130 fixes two production defects without touching the frozen pure
   * planner (`core/src/playlist/batch.ts`):
   *   1. `defaultBatchTaskId()` returns `<playlistId>-<entryId>`, so enqueuing
   *      the same collection twice produced identical ids and the second run
   *      silently replaced the first record. The production `makeTaskId`
   *      below adds a timestamp + a process-global sequence + a random suffix.
   *   2. The old path re-probed the URL on enqueue. With a cached `playlist`
   *      we use the ALREADY validated result, so confirm cannot diverge from
   *      what the user previewed.
   */
  const runPlaylistBatch = async (input: PlaylistEnqueueInput): Promise<PlaylistBatchReport> => {
    const requested = input.selectedIds.length;
    const empty: PlaylistBatchReport = {
      requested, enqueued: 0, failed: 0, taskIds: [], failures: [],
    };
    if (requested === 0) return empty;

    let playlist: PlaylistInfo;
    try {
      playlist = input.playlist ?? await resolvePlaylist(input.playlistUrl);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return {
        requested, enqueued: 0, failed: requested, taskIds: [],
        failures: input.selectedIds.map((id) => ({ id, reason })),
      };
    }

    // D-254: the private-dir refusal is a WHOLE-BATCH refusal — every entry
    // would have received the same unresolvable root. Same honest shape as the
    // probe failure above: nothing enqueued, one per-id reason the dialog can
    // render, instead of a throw that the renderer only sees as a raw IPC error.
    let defaults: ReturnType<typeof readDefaults>;
    try {
      defaults = readDefaults(task.config, options.bundledAria2cPath, options.expandPath);
    } catch (error) {
      // D-279: the private root and the ordinary roots share this refusal
      // shape — both are "a configured root still carries an unresolved %VAR%".
      const code = dirUnresolvableCode(error);
      if (code === null) throw error;
      return {
        requested, enqueued: 0, failed: requested, taskIds: [],
        failures: input.selectedIds.map((id) => ({
          id, reason: dirUnresolvableReason(error as Error, code),
        })),
      };
    }
    const hasChoice = input.quality !== undefined
      || input.audioQuality !== undefined || input.audioFormat !== undefined;
    // Absent choices keep the legacy M3 behaviour byte-for-byte; present ones
    // are folded in by the SAME helper a normal single download uses.
    const format = hasChoice
      ? applyFormatChoice(defaults.format, {
        url: input.playlistUrl,
        kind: input.kind,
        ...(input.quality === undefined ? {} : { quality: input.quality }),
        ...(input.audioQuality === undefined ? {} : { audioQuality: input.audioQuality }),
        ...(input.audioFormat === undefined ? {} : { audioFormat: input.audioFormat }),
      })
      : undefined;
    const base = buildDownloadRequest({
      taskId: 'batch-template',
      url: input.playlistUrl,
      kind: input.kind,
      defaults: format === undefined ? defaults : { ...defaults, format },
    });
    const stamp = ports.clock.nowIso().replace(/[^0-9]/g, '');
    const uniqueTaskId = (_playlistId: string, entryId: string): string => {
      playlistSeq += 1;
      const safeEntry = String(entryId).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48);
      return `pl-${stamp}-${playlistSeq}-${Math.random().toString(36).slice(2, 8)}-${safeEntry}`;
    };
    const plan = buildPlaylistBatchRecordsByUrl({
      playlist,
      selectedIds: input.selectedIds,
      baseRequest: base,
      kind: input.kind,
      createdAt: ports.clock.nowIso(),
      privateMode: base.paths.privateMode,
      // ONLY the ticket-bound production path gets unique ids. The frozen M3
      // PLAYLIST_ENQUEUE channel keeps `defaultBatchTaskId()` exactly as its
      // existing unit/contract tests expect.
      ...(input.playlist === undefined ? {} : { makeTaskId: uniqueTaskId }),
    });

    const failures: PlaylistBatchFailure[] = plan.unknownIds
      .map((id) => ({ id, reason: 'UNKNOWN_ENTRY_ID' }));
    const records: TaskRecord[] = [];
    for (const record of plan.records) {
      try {
        if (record.request === null) { records.push(record); continue; }
        // D-118: one temp dir PER TASK → own `.part` / `.ytdl` AND own
        // artifact manifest. No two members can collide.
        records.push({
          ...record,
          request: {
            ...record.request,
            paths: {
              ...record.request.paths,
              tempDir: resolveTempDirFor(
                record.request, record.id, options.expandPath, options.internalWorkDir,
              ),
            },
          },
        });
      } catch (error) {
        failures.push({
          id: record.id,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    let ids: readonly string[] = [];
    let batchReason = '';
    try {
      ids = await task.queue.enqueueBatch(records);
    } catch (error) {
      // `enqueueBatch` awaits `enqueue()` one record at a time; a throw halfway
      // through leaves earlier records live. Ask the queue what really landed.
      batchReason = error instanceof Error ? error.message : String(error);
      ids = records
        .filter((candidate) => task.queue.get(candidate.id) !== undefined)
        .map((candidate) => candidate.id);
    }
    const idSet = new Set(ids);
    for (const candidate of records) {
      if (!idSet.has(candidate.id)) {
        failures.push({ id: candidate.id, reason: batchReason || 'ENQUEUE_FAILED' });
      }
    }
    return {
      requested,
      enqueued: ids.length,
      failed: Math.max(0, requested - ids.length),
      taskIds: ids,
      failures,
    };
  };

  /** Frozen M3 channel contract: only ids, no report. */
  const enqueuePlaylistBatch = async (input: PlaylistEnqueueInput): Promise<readonly string[]> =>
    (await runPlaylistBatch(input)).taskIds;
  /** New ticket-bound channel: honest per-item outcome. */
  const enqueuePlaylistBatchWithReport = async (input: PlaylistEnqueueInput): Promise<PlaylistBatchReport> =>
    runPlaylistBatch(input);

  /**
   * TXT batch import. Deliberately does NOT touch `enqueueSingle`: the single
   * download path stays byte-for-byte as it was, so this feature cannot regress
   * a normal download. Every batch member is built with the SAME ingredients
   * (`readDefaults` → `applyFormatChoice` → `buildDownloadRequest` →
   * `resolveTempDirFor`) and then handed to the existing
   * `TaskQueue.enqueueBatch()`, which parks them in the shared FIFO so the
   * concurrency limit, per-task progress, cancel, retry and persistence all
   * come from the queue itself.
   */
  const enqueueTxtBatch = async (input: TxtBatchRequest): Promise<TxtBatchResult> => {
    const failures: TxtBatchFailure[] = [];
    // D-254: same whole-batch refusal as the playlist path — the private root
    // is shared by every member, so all URLs get the tagged reason (code +
    // Chinese message) and nothing is enqueued.
    let defaults: ReturnType<typeof readDefaults>;
    try {
      defaults = readDefaults(task.config, options.bundledAria2cPath, options.expandPath);
    } catch (error) {
      // D-279: private root OR ordinary root — same whole-batch refusal.
      const code = dirUnresolvableCode(error);
      if (code === null) throw error;
      return {
        enqueued: 0, taskIds: [],
        failures: input.urls.map((url) => ({ url, reason: dirUnresolvableReason(error as Error, code) })),
      };
    }
    const choice: SingleEnqueueInput = {
      url: input.urls[0] ?? '',
      kind: input.kind,
      ...(input.quality === undefined ? {} : { quality: input.quality }),
      ...(input.audioQuality === undefined ? {} : { audioQuality: input.audioQuality }),
      ...(input.audioFormat === undefined ? {} : { audioFormat: input.audioFormat }),
    };
    // One resolved format/subtitle/paths/network/advanced set for the batch,
    // exactly the values a single download would have received.
    const format = applyFormatChoice(defaults.format, choice);
    const now = ports.clock.nowIso();
    const records: TaskRecord[] = [];
    for (const url of input.urls) {
      try {
        // Sharing `singleSeq` with the single path keeps ids globally unique.
        const taskId = `txt-${now.replace(/[^0-9]/g, '')}-${++singleSeq}`;
        const base = buildDownloadRequest({
          taskId: 'txt-template',
          url,
          kind: input.kind,
          defaults: { ...defaults, format },
        });
        // D-118: one temp dir PER TASK, or two downloads collide on `.part`.
        const request: DownloadRequest = {
          ...base,
          taskId,
          url,
          paths: {
            ...base.paths,
            tempDir: resolveTempDirFor(
              { ...base, taskId, url }, taskId, options.expandPath, options.internalWorkDir,
            ),
          },
        };
        records.push({
          id: taskId,
          url,
          kind: input.kind,
          state: 'Idle',
          createdAt: now,
          updatedAt: now,
          mediaInfo: null,
          request,
          artifacts: [],
          lastPercent: null,
          error: null,
          privateMode: base.paths.privateMode,
          postprocessed: false,
        });
      } catch (error) {
        failures.push({ url, reason: error instanceof Error ? error.message : String(error) });
      }
    }

    let ids: readonly string[] = [];
    let batchReason = '';
    try {
      ids = await task.queue.enqueueBatch(records);
    } catch (error) {
      // `enqueueBatch` awaits `enqueue()` one record at a time, so a throw
      // halfway through leaves the earlier records live. Ask the queue which
      // ids really exist instead of reporting either "0" or "all N".
      batchReason = error instanceof Error ? error.message : String(error);
      ids = records
        .filter((candidate) => task.queue.get(candidate.id) !== undefined)
        .map((candidate) => candidate.id);
    }
    const idSet = new Set(ids);
    for (const candidate of records) {
      if (!idSet.has(candidate.id)) {
        failures.push({ url: candidate.url, reason: batchReason || 'ENQUEUE_FAILED' });
      }
    }
    return { enqueued: ids.length, taskIds: ids, failures };
  };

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
