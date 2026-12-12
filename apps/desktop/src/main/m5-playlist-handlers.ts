/**
 * Playlist preview / batch handlers (D-314, move-only extraction from
 * `m5-download-handlers.ts`): the D-130 PLAYLIST_PREVIEW /
 * PLAYLIST_PREVIEW_CANCEL / PLAYLIST_BATCH_ENQUEUE trio, including the T5
 * cancellable per-entry pre-check and its honest tallies.
 */
import { IPC_CHANNELS, MAX_PLAYLIST_ITEMS } from '@ytvdlt/shared';
import type {
  PlaylistBatchEnqueueDto, PlaylistInfo, PlaylistPrecheckReport,
  PlaylistPreviewCancelDto, PlaylistPreviewCode, PlaylistPreviewDto,
} from '@ytvdlt/shared';
import { validateM5Payload } from './m5-contracts.js';
import type { M5HandlerContext, M5HandlerMap } from './m5-channels.js';
import type { AudioFormatChoice, AudioQualityChoice, VideoQualityChoice } from './m5-channels.js';
import { failedPlaylistPreview, isPlaylistEntryAvailable } from './playlist-preview-service.js';
import { blockedEntriesByUrl, precheckBatch } from './site-precheck-gate.js';
import {
  AUDIO_FORMAT_VALUES,
  AUDIO_QUALITY_VALUES,
  PLAYLIST_PREVIEW_ID_RE,
  VIDEO_QUALITY_VALUES,
} from './m5-download-shared.js';

export function registerPlaylistHandlers(handlers: M5HandlerMap, ctx: M5HandlerContext): void {
  const deps = ctx.deps;
  const { readOperationId, registerPrecheck, finishPrecheck, trackBatchProgress } = ctx.precheck;

  // ---- Playlist batch import (live probe + single-use ticket) -------------
  const playlistEnqueueUnavailable = (code: PlaylistPreviewCode): PlaylistBatchEnqueueDto => ({
    ok: false, code, requested: 0, enqueued: 0, failed: 0, taskIds: [], failures: [],
  });

  /**
   * T5: the reply for a batch the user cancelled mid-pre-check. `code` +
   * `cancelled` let the dialog say "cancelled, nothing was queued" instead of
   * counting the run as a gate refusal (a CANCELLED verdict never blocks — the
   * user simply said stop). `failed` counts only REAL pre-check refusals that
   * happened before the cancel; the rest were never examined.
   */
  const cancelledPlaylistEnqueue = (
    requested: number,
    extra: {
      readonly failures?: readonly { readonly id: string; readonly reason: string }[];
      readonly precheck?: PlaylistPrecheckReport;
    } = {},
  ): PlaylistBatchEnqueueDto => ({
    ok: false,
    code: 'PRECHECK_CANCELLED',
    cancelled: true,
    requested,
    enqueued: 0,
    failed: extra.failures?.length ?? 0,
    taskIds: [],
    failures: extra.failures === undefined ? [] : [...extra.failures],
    ...(extra.precheck === undefined ? {} : { precheck: extra.precheck }),
  });

  handlers.set(IPC_CHANNELS.PLAYLIST_PREVIEW, async (payload): Promise<PlaylistPreviewDto> => {
    const record = validateM5Payload(IPC_CHANNELS.PLAYLIST_PREVIEW, payload);
    const previous = record['previousPreviewId'];
    if (previous !== undefined && typeof previous !== 'string') {
      throw new Error('[m5-ipc] previousPreviewId must be a string');
    }
    if (typeof previous === 'string' && previous !== '' && !PLAYLIST_PREVIEW_ID_RE.test(previous)) {
      throw new Error('[m5-ipc] invalid previousPreviewId');
    }
    if (deps.playlistPreview === undefined) return failedPlaylistPreview('PREVIEW_UNAVAILABLE');
    return deps.playlistPreview.preview(
      record['url'], typeof previous === 'string' ? previous : undefined,
    );
  });

  handlers.set(IPC_CHANNELS.PLAYLIST_PREVIEW_CANCEL, async (payload): Promise<PlaylistPreviewCancelDto> => {
    const record = validateM5Payload(IPC_CHANNELS.PLAYLIST_PREVIEW_CANCEL, payload);
    const previewId = record['previewId'];
    if (typeof previewId !== 'string' || !PLAYLIST_PREVIEW_ID_RE.test(previewId)) {
      throw new Error('[m5-ipc] invalid previewId');
    }
    if (deps.playlistPreview === undefined) return { ok: false };
    return { ok: await deps.playlistPreview.cancel(previewId) };
  });

  handlers.set(IPC_CHANNELS.PLAYLIST_BATCH_ENQUEUE, async (payload): Promise<PlaylistBatchEnqueueDto> => {
    const record = validateM5Payload(IPC_CHANNELS.PLAYLIST_BATCH_ENQUEUE, payload);
    const operationId = readOperationId(record);
    const previewId = record['previewId'];
    if (typeof previewId !== 'string' || !PLAYLIST_PREVIEW_ID_RE.test(previewId)) {
      throw new Error('[m5-ipc] invalid previewId');
    }
    const url = record['url'];
    if (typeof url !== 'string' || url.length > 2000 || !/^https?:\/\//i.test(url)) {
      throw new Error('[m5-ipc] invalid playlist url');
    }
    const rawIds = record['selectedIds'];
    if (rawIds !== undefined) {
      if (!Array.isArray(rawIds)) throw new Error('[m5-ipc] selectedIds must be an array');
      if (rawIds.length > MAX_PLAYLIST_ITEMS) {
        throw new Error(`[m5-ipc] selectedIds exceeds ${MAX_PLAYLIST_ITEMS} items`);
      }
      for (const id of rawIds) {
        if (typeof id !== 'string' || id.length === 0 || id.length > 200) {
          throw new Error('[m5-ipc] invalid selectedIds entry');
        }
      }
    }
    // D-190 / §5 rule 1: same strict `kind` enum guard as DOWNLOAD_START and
    // TXT_IMPORT_ENQUEUE; an invalid value must not silently become `video`.
    const rawKind = record['kind'];
    if (rawKind !== undefined && rawKind !== 'video' && rawKind !== 'audio') {
      throw new Error('[m5-ipc] invalid kind');
    }
    const rawQuality = record['quality'];
    const rawAudioQuality = record['audioQuality'];
    const rawAudioFormat = record['audioFormat'];
    if (rawQuality !== undefined && !VIDEO_QUALITY_VALUES.includes(String(rawQuality))) {
      throw new Error('[m5-ipc] invalid quality');
    }
    if (rawAudioQuality !== undefined && !AUDIO_QUALITY_VALUES.includes(String(rawAudioQuality))) {
      throw new Error('[m5-ipc] invalid audioQuality');
    }
    if (rawAudioFormat !== undefined && !AUDIO_FORMAT_VALUES.includes(String(rawAudioFormat))) {
      throw new Error('[m5-ipc] invalid audioFormat');
    }
    if (deps.playlistPreview === undefined || deps.playlistBatch === undefined) {
      return playlistEnqueueUnavailable('PREVIEW_UNAVAILABLE');
    }
    // T5: the batch pre-check below is cancellable; every exit from here on
    // unregisters the controller. Read through a lambda: the flag flips while
    // the pre-check awaits, and a fresh call per check avoids stale narrowing.
    const precheckController = registerPrecheck(operationId);
    const precheckCancelled = (): boolean => precheckController.signal.aborted;
    try {
    // An explicit empty selection is refused BEFORE spending the ticket.
    if (Array.isArray(rawIds) && rawIds.length === 0) {
      return playlistEnqueueUnavailable('EMPTY_SELECTION');
    }
    // T5: a cancel that arrived before the ticket was spent means "stop" — the
    // ticket is NOT consumed, so the user can confirm the same preview again.
    // `requested` counts only what the request named explicitly (the "download
    // all" default is resolved from the ticket below, which this path never
    // touched) — the `cancelled` flag is what the dialog actually reports.
    if (precheckCancelled()) {
      return cancelledPlaylistEnqueue(Array.isArray(rawIds) ? rawIds.length : 0);
    }
    const consumed = deps.playlistPreview.consume(previewId, url);
    if (!consumed.ok || consumed.playlist === undefined) {
      return playlistEnqueueUnavailable(consumed.code === '' ? 'PREVIEW_UNKNOWN' : consumed.code);
    }
    const playlist: PlaylistInfo = consumed.playlist;
    // No ids = "download all", resolved in the MAIN process from the cached
    // probe. The renderer can never submit a PlaylistInfo of its own.
    const selected: readonly string[] = rawIds === undefined
      ? playlist.entries.filter(isPlaylistEntryAvailable).map((entry) => entry.id).slice(0, MAX_PLAYLIST_ITEMS)
      : rawIds as readonly string[];
    if (selected.length === 0) return playlistEnqueueUnavailable('EMPTY_SELECTION');

    // ---- D-134 §3.4: pre-check the SELECTED entries -------------------------
    // Per ENTRY, not per playlist: §3.1's rule is that one dead item must never
    // condemn the whole collection. Entry URLs exist only in this
    // main-process-private `PlaylistInfo`, which is why this runs here rather
    // than in the page. Only a settled UNSUPPORTED removes an entry, and it is
    // reported as an ordinary per-item failure so the batch still runs for the
    // rest — with the counts staying honest.
    const entryUrlOf = new Map<string, string>();
    for (const entry of playlist.entries) {
      if (typeof entry.url === 'string' && entry.url !== '') entryUrlOf.set(entry.id, entry.url);
    }
    let enqueueIds: readonly string[] = selected;
    const precheckFailures: { id: string; reason: string }[] = [];
    // R1-03: the tally the dialog reports back. Undefined when this build has no
    // pre-check port, so an absent tally can never be read as "all supported".
    let playlistPrecheck: PlaylistPrecheckReport | undefined;
    if (deps.siteSupport !== undefined && deps.siteSupport.available) {
      const withUrl = selected.filter((id) => entryUrlOf.has(id));
      const outcome = await precheckBatch(
        withUrl.map((id) => entryUrlOf.get(id) as string),
        deps.siteSupport,
        // T5: the batch is cancellable and reports line-wise progress to the
        // STATUS probe the dialogs poll.
        { signal: precheckController.signal, onProgress: trackBatchProgress(operationId, precheckController) },
      );
      // T5: the user cancelled the pre-check — nothing may be enqueued. The
      // preview ticket has already been consumed above (the pre-check needs the
      // entry URLs only the cached PlaylistInfo holds), so a retry needs a
      // fresh preview; the `cancelled` flag makes the dialog say so instead of
      // counting this as a gate refusal.
      if (precheckCancelled()) {
        return cancelledPlaylistEnqueue(selected.length, {
          failures: precheckFailures,
          ...(playlistPrecheck === undefined ? {} : { precheck: playlistPrecheck }),
        });
      }
      const stillAllowed = new Set(outcome.allowed);
      // D-137: ONE url can appear on SEVERAL entries. The old `find()` reported
      // a single id while the filter below removes EVERY id with that url, so
      // the batch silently lost entries and under-reported `failed`.
      for (const item of blockedEntriesByUrl(
        withUrl, (id) => entryUrlOf.get(id), outcome.blocked,
      )) {
        precheckFailures.push({ id: item.entry, reason: item.code });
      }
      // Ids, never URLs: the DTO is display-safe by contract (playlist-preview.ts).
      const idsForUrls = (urls: readonly string[]): string[] =>
        withUrl.filter((id) => urls.includes(entryUrlOf.get(id) as string));
      const summary = outcome.summary;
      playlistPrecheck = {
        examined: summary.examined,
        supported: summary.supported,
        unsupported: summary.unsupported,
        noMedia: summary.noMedia,
        indeterminate: summary.indeterminate,
        // Entries with no URL of their own are not checkable at all, so they are
        // reported as NOT CHECKED next to the budget-skipped ones: folding them
        // into any other bucket would inflate a number the user is reconciling
        // against `requested`.
        skipped: summary.skipped + (selected.length - withUrl.length),
        unsupportedIds: idsForUrls(summary.unsupportedUrls),
        noMediaIds: idsForUrls(summary.noMediaUrls),
        indeterminateIds: idsForUrls(summary.indeterminateUrls),
      };
      enqueueIds = selected.filter((id) => {
        const url = entryUrlOf.get(id);
        // An entry with no URL of its own is already handled downstream as
        // unavailable; it is not this gate's business.
        return url === undefined ? true : stillAllowed.has(url);
      });
    }
    if (enqueueIds.length === 0) {
      // Every selected entry was refused by the pre-check. Reported as a real
      // batch outcome WITH the per-entry reasons — collapsing this into
      // `EMPTY_SELECTION` would tell the user they picked nothing, which is the
      // opposite of what happened.
      return {
        ok: false,
        code: 'ENQUEUE_FAILED',
        requested: precheckFailures.length,
        enqueued: 0,
        failed: precheckFailures.length,
        taskIds: [],
        failures: precheckFailures,
        ...(playlistPrecheck === undefined ? {} : { precheck: playlistPrecheck }),
      };
    }

    const report = await deps.playlistBatch({
      selectedIds: enqueueIds,
      playlistUrl: url,
      kind: rawKind === 'audio' ? 'audio' : 'video',
      playlist,
      // D-349: the account this listing was probed under. The batch refuses when
      // the tasks are about to bind to a different one instead of quietly
      // downloading account A's selection with account B's credentials.
      previewProfileId: consumed.profileId ?? null,
      ...(rawQuality === undefined ? {} : { quality: rawQuality as VideoQualityChoice }),
      ...(rawAudioQuality === undefined ? {} : { audioQuality: rawAudioQuality as AudioQualityChoice }),
      ...(rawAudioFormat === undefined ? {} : { audioFormat: rawAudioFormat as AudioFormatChoice }),
    });
    const failures = [...precheckFailures, ...report.failures];
    return {
      ok: failures.length === 0 && report.enqueued > 0,
      code: failures.length === 0 ? '' : (report.enqueued > 0 ? 'PARTIAL_SUCCESS' : 'ENQUEUE_FAILED'),
      requested: report.requested + precheckFailures.length,
      enqueued: report.enqueued,
      failed: report.failed + precheckFailures.length,
      taskIds: report.taskIds,
      failures,
      ...(playlistPrecheck === undefined ? {} : { precheck: playlistPrecheck }),
    };
    } finally {
      // T5: the controller is unregistered on EVERY exit, including the cancel
      // returns above, so the cancel set never holds a finished check.
      finishPrecheck(operationId, precheckController);
    }
  });
}
