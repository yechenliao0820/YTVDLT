/**
 * M4 playlist-batch intake — moved out of `m4-host.ts` (P6 拆分, D-303).
 *
 * `runPlaylistBatch` is the ONE playlist batch implementation: both the frozen
 * M3 channel (`PLAYLIST_ENQUEUE`, ids only) and the new ticket-bound channel
 * (honest per-item report) end up here — there is no parallel batch engine.
 * It consumes the shared read-only `M4IntakeContext` (defined in m4-host.ts):
 * `readDefaults` is the ONE config reader (fresh per submission), nowIso /
 * expandPath / internalWorkDir the injected host bits, `resolvePlaylist` the
 * D-69 single-video fallback, and `queue` the shared FIFO (enqueueBatch + get
 * for the halfway-failure recovery).
 *
 * The flow is byte-identical to the pre-split code, including the batch
 * ordering, the per-item failure shape and the D-254/D-279 whole-batch
 * refusal rows (`<code>：<reason>`).
 */
import type { FormatDomain, PlaylistInfo, TaskRecord } from '@ytvdlt/shared';
import { buildDownloadRequest, buildPlaylistBatchRecordsByUrl } from '@ytvdlt/core';
import { dirUnresolvableCode, dirUnresolvableReason, type M4Defaults } from './m4-defaults.js';
import { applyFormatChoice } from './m4-format.js';
import { resolveTempDirFor } from './m4-paths.js';
import { authRefusalReason, resolveBindingFor } from './auth/auth-refusal.js';
import type { M4IntakeContext } from './m4-host.js';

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
  /**
   * D-349: the account the CONSUMED preview listing was produced under
   * (`null` = anonymous). Absent = the legacy M3 channel, which never had a
   * ticket and therefore has nothing to compare against.
   */
  readonly previewProfileId?: string | null;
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

/**
 * Process-global sequence for production playlist task ids. Module scope (not
 * per-host) so two hosts in one process can never mint the same id.
 */
let playlistSeq = 0;

export function createPlaylistIntake(ctx: M4IntakeContext): {
  enqueuePlaylistBatch: (input: PlaylistEnqueueInput) => Promise<readonly string[]>;
  enqueuePlaylistBatchWithReport: (input: PlaylistEnqueueInput) => Promise<PlaylistBatchReport>;
} {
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

    // D-349: the listing the user just looked at was produced under ONE account.
    // If this URL now resolves to a different one, the rows on screen are not the
    // rows these tasks would download: a members-only entry account A could see
    // becomes a guaranteed failure under B, and "preview and download use the
    // same account" (D-348) breaks in the most confusing direction. Refuse the
    // WHOLE batch instead of silently binding somebody else's list — the tickets
    // are cheap, a wrong batch is not.
    if (input.previewProfileId !== undefined) {
      let currentProfileId: string | null;
      try {
        const binding = await resolveBindingFor(ctx.resolveAuth, input.playlistUrl);
        currentProfileId = binding === null ? null : binding.profileId;
      } catch (error) {
        return {
          requested, enqueued: 0, failed: requested, taskIds: [],
          failures: input.selectedIds.map((id) => ({ id, reason: authRefusalReason(error) })),
        };
      }
      if (currentProfileId !== input.previewProfileId) {
        return {
          requested, enqueued: 0, failed: requested, taskIds: [],
          failures: input.selectedIds.map((id) => ({
            id,
            reason: 'PREVIEW_ACCOUNT_CHANGED：预览所用的账号已变更，请重新预览后再下载',
          })),
        };
      }
    }

    let playlist: PlaylistInfo;
    try {
      playlist = input.playlist ?? await ctx.resolvePlaylist(input.playlistUrl);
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
    let defaults: M4Defaults;
    try {
      defaults = ctx.readDefaults();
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
    const stamp = ctx.nowIso().replace(/[^0-9]/g, '');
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
      createdAt: ctx.nowIso(),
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
        // A2 (D-343): one credential resolution per entry URL — a playlist can
        // mix sites, and every member must carry its OWN binding.
        const binding = await resolveBindingFor(ctx.resolveAuth, record.url);
        records.push({
          ...record,
          request: {
            ...record.request,
            paths: {
              ...record.request.paths,
              tempDir: resolveTempDirFor(record.request, record.id, ctx.expandPath, ctx.internalWorkDir),
            },
          },
          ...(binding === null
            ? {}
            : { auth: { ...binding, boundAt: ctx.nowIso() } }),
        });
      } catch (error) {
        failures.push({
          id: record.id,
          reason: authRefusalReason(error),
        });
      }
    }

    let ids: readonly string[] = [];
    let batchReason = '';
    try {
      ids = await ctx.queue.enqueueBatch(records);
    } catch (error) {
      // `enqueueBatch` awaits `enqueue()` one record at a time; a throw halfway
      // through leaves earlier records live. Ask the queue what really landed.
      batchReason = error instanceof Error ? error.message : String(error);
      ids = records
        .filter((candidate) => ctx.queue.get(candidate.id) !== undefined)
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

  return { enqueuePlaylistBatch, enqueuePlaylistBatchWithReport };
}
