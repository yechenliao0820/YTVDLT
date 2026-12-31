/**
 * startup/shutdown — the quit-time pipeline of electron-entry (P7 7B, D-305).
 *
 * Moved VERBATIM from `electron-entry.ts::startApplication`: the private-mode
 * history purge (`clearPrivateHistory`) and the `before-quit` hard-cleanup
 * body installed through `installShutdownQuitGate` (D-247 cancel budget,
 * D-255 per-task evidence, D-257 re-entry gate, D-252 cover settlement and
 * D-292 temp-dir recycling inside the bounded purge race).
 *
 * Nothing here is a module-level global: the mutable holders the pipeline
 * reads (`hostRef` / `thumbnailsRef` / `subtitlePreviewRef`) are created per
 * `startApplication` call in electron-entry and passed in via `refs`, and the
 * quit-gate `app` plus the cancel-report logging seam (`forwardLog`, Delivery
 * report 五-1) are injected by the composition root. The module stays free of
 * `electron` imports — the same B1/D-39 seam rationale as bootstrap.ts and
 * shutdown-quit-gate.ts.
 *
 * Exit ORDER, the 5 s cancel budget (`SHUTDOWN_CANCEL_BUDGET_MS`) and the 3 s
 * private-purge race are byte-for-byte the original ones — a pure move; no
 * latch, timer or await changed. electron-entry calls this installer at the
 * exact position where the inline `installShutdownQuitGate(app, …)` used to
 * run (after the holders exist, before createHost is handed to bootstrap).
 */
import { purgePrivateRecords } from '@ytvdlt/core';
import { createTempDirIo } from '../adapters/temp-dir-io.js';
import type { M5Host } from '../m5-host.js';
import type { SubtitlePreviewService } from '../subtitle-preview-service.js';
import {
  SHUTDOWN_CANCEL_BUDGET_MS, cancelRunningTasksForShutdown,
} from '../shutdown-cancel.js';
import { installShutdownQuitGate, type QuitGateApp } from '../shutdown-quit-gate.js';
import { discardTaskTempDir, tempDirOf } from '../task-temp-cleanup.js';
import type { ThumbnailCache } from '../thumbnail-cache.js';

/**
 * Logging seam for the cancel report: electron-entry's `forwardLog` (Delivery
 * report 五-1) forwards to the real Logger once createHost has built it, with
 * a console fallback before that (and in unit tests).
 */
export type ShutdownForwardLog = (
  level: 'error' | 'warn' | 'info',
  scope: string,
  message: string,
  fields?: Record<string, unknown>,
) => void;

/**
 * The mutable holders this pipeline reads. Created per startApplication call
 * in electron-entry (never module-level globals, per the P7 task book) and
 * filled by createHost once the host exists.
 */
export interface ShutdownRefs {
  hostRef: M5Host | null;
  thumbnailsRef: ThumbnailCache | null;
  subtitlePreviewRef: SubtitlePreviewService | null;
  formatPreviewRef: import('../format-preview-service.js').FormatPreviewService | null;
}

export function installShutdownPipeline(deps: {
  /** The real Electron `app` (or a unit-test fake) — handed to the D-257 gate. */
  readonly app: QuitGateApp;
  readonly refs: ShutdownRefs;
  readonly forwardLog: ShutdownForwardLog;
}): { clearPrivateHistory: () => Promise<void> } {
  const { app, forwardLog } = deps;
  const refs = deps.refs;

  /**
   * D-232 (audit P2): purge the records THIS user mark as private, and nothing
   * else. The old hook cleared every non-running row whenever the switch was on,
   * which destroyed ordinary downloads the user had kept for days — see
   * `core/src/task-queue/private-cleanup.ts` for the two rules (record flag,
   * never a running slot). The switch position is deliberately NOT consulted:
   * the flag was captured at enqueue time and is what the download actually did,
   * so flipping the toggle off before closing cannot leave a "private" row
   * behind. Files are never touched — only the queue row.
   *
   * D-240 (audit P1): the snapshot part of that sentence is obsolete. Private
   * rows are excluded from `tasks.json` at the write boundary and dropped by
   * `restore()`, so a crash / kill (which runs no close hook) cannot resurrect
   * them either. This purge is now the in-memory tidy-up: it keeps the list
   * clean for the rest of the session and stops settled rows from reappearing
   * when the window is reopened from the tray. A running download is still
   * skipped, never killed.
   *
   * D-242: `queue.remove()` now REJECTS when the snapshot write fails instead
   * of reporting a removal that never reached disk; the catch below still
   * swallows it because shutdown must not be blocked by a broken disk, but the
   * failure is no longer silent to the queue's own logging.
   *
   * D-252: the purge now also settles the COVER cache layer. `forget()` only
   * dropped the in-memory reference, so a private task's cover file and its
   * `index.json` entry waited for a prune pass — one gated by the
   * `autoCleanThumbnailCache` SPACE-hygiene switch and by future `ensure()`
   * traffic, which let the jpg sit in `<dataDir>/thumbs/` indefinitely. After
   * the rows are removed, `purgeCovers(report.removed)` recycles the covers
   * those ids own EXCLUSIVELY through the cache's regular guarded trash path
   * (isSafeCacheName + directory prefix + shell.trashItem — the same primitive
   * the settings-page button and every prune pass already use during a live
   * session; the cover cache is application-internal bytes, NOT the user media
   * D-232 protects). A close-to-tray keeps the app alive, so touching the cache
   * there is ordinary housekeeping; on the real-quit path the call already runs
   * inside the 3 s budget race below and `purgeCovers` never throws. Before any
   * byte is touched the entries are marked `purgePending` in `index.json` (a
   * boolean, no private data), so a trash failure or an exit mid-delete is
   * recovered by the NEXT boot's prune pass — switch-independent, never
   * indefinite. Shared covers (any other task id in the entry) and files of
   * tasks that are still running are left alone, exactly like `prune()`.
   */
  const clearPrivateHistory = async (): Promise<void> => {
    const host = refs.hostRef;
    if (host === null) return;
    try {
      const tempDirIo = createTempDirIo();
      const report = await purgePrivateRecords(
        {
          list: () => host.m4.task.queue.list(),
          remove: (taskId) => host.m4.task.queue.remove(taskId),
        },
        // D-103: drop the cover reference too. The FILE decision now happens
        // right below (D-252) — exclusivity-proven covers go to the recycle
        // bin, everything else waits for a prune pass as before.
        (taskId) => refs.thumbnailsRef?.forget(taskId),
        // D-292: the record is gone, so its per-task temp dir can never be
        // resumed — without this hook a cancelled private download left a
        // title-bearing `.part` under `<private>/work/<taskId>/` forever (the
        // boot sweep only removes EMPTY managed dirs). Same guarded path the
        // manual-delete wiring uses; best effort, a temp-dir hiccup must never
        // stop the remaining rows from being purged.
        // D-292 / D-378: the callback returns its promise so
        // `purgePrivateRecords` actually awaits the removal inside the 3 s
        // budget race — a fire-and-forget call could lose the race against
        // process exit and leave a title-bearing `.part` under <private>/work.
        (record) => discardTaskTempDir(tempDirIo, tempDirOf(record), record.id).then(() => undefined, () => undefined),
      );
      if (report.removed.length > 0) await refs.thumbnailsRef?.purgeCovers(report.removed);
    } catch {
      // Best effort: a failed snapshot write must never block shutdown.
    }
  };

  // Give the async snapshot write a chance to finish before the process
  // exits: the race below stays bounded by 3 s, and the first quit is
  // prevented exactly once while the cleanup runs.
  //
  // D-247: the first (real) quit now ALSO stops in-flight downloads. Until this
  // fix the quit path ended the process while `yt-dlp` children kept running —
  // orphans consuming bandwidth, writing `.part` files and desynchronising task
  // state across restarts. Cancellation goes through the queue's EXISTING
  // public API (`TaskQueue.cancel()` -> engine handle -> `killTree()` with a
  // bounded exit-evidence wait, D-142/D-156/坑 21/坑 27); the wait for the
  // slots to drain is bounded by SHUTDOWN_CANCEL_BUDGET_MS and a budget
  // expiry only degrades to a WARNING — a hung taskkill must not wedge the
  // quit. D-255: the same budget now also covers every cancel PROMISE (a
  // queued task settles via the D-242 snapshot write) and the report's
  // per-task outcomes are logged below — a silent write failure can no longer
  // read as a clean cancel. Cancelled tasks settle as `Canceled` and are
  // retried BY HAND after a restart (D-209: startup never auto-resumes).
  //
  // D-257 (external audit P2): the old `cleanupStarted` latch let EVERY second
  // `before-quit` pass unconditionally — correct only when that second quit is
  // the cleanup's own `app.quit()`, but a USER quit inside the cleanup window
  // takes the same path (menu 「退出」 sets `quitting = true` -> Alt+F4 / 点 X
  // closes the window, which the close→tray policy deliberately does not
  // intercept while quitting -> window destroyed -> `window-all-closed` ->
  // `app.quit()`), killing the process mid-cleanup and cutting the 5 s cancel
  // budget, D-255's snapshot-write wait and the 3 s private purge (purgeCovers
  // included) short. `installShutdownQuitGate` prevents and suspends every
  // re-entry while the cleanup promise below is in flight and resumes
  // `app.quit()` the moment it settles; the cleanup's own final quit passes
  // through the gate's `cleanupSettled` latch (set before it calls quit, so
  // no quit loop). The close→tray policy (D-60/D-197) and bootstrap's
  // `quitting` flag are untouched — hiding to the tray never reaches this
  // handler, and the window-close purge still runs via `onWindowClose`.
  installShutdownQuitGate(app, async () => {
    // D-324 FIRST, before any await: cancel a pending `shutdown /s` issued by
    // this process immediately on quit (abortOnQuit never throws).
    refs.hostRef?.powerOff?.abortOnQuit();
    try {
      const queue = refs.hostRef?.m4.task.queue ?? null;
      if (queue !== null) {
        // D-382 (audit P1-1): disarm pending automatic retries and stop intake
        // FIRST. A retry plan expiring inside the cancel/purge window would
        // otherwise re-queue its Error task and spawn a fresh yt-dlp child the
        // quit path no longer waits for (orphan process, same class as D-247).
        queue.disposeAutoRetry();
        queue.pauseIntake();
        const report = await cancelRunningTasksForShutdown(queue);
        // D-255: per-task cancel evidence. `persist-failed` (D-242: the record
        // was put back and is still on disk — it revives after a restart),
        // `kill-unconfirmed` (D-142) and `unsettled` (pending at budget
        // expiry) must no longer read as a clean cancel in this log.
        const failed = report.tasks.filter((task) => task.outcome !== 'confirmed');
        const failedNote = failed
          .map((task) => `${task.taskId}=${task.outcome}${task.reason === undefined ? '' : ` (${task.reason})`}`)
          .join(', ');
        if (!report.drained) {
          forwardLog('warn', 'shutdown', 'quit proceeded while downloads were still stopping', {
            requested: report.requested,
            stillActive: report.stillActive.join(', '),
            budgetMs: SHUTDOWN_CANCEL_BUDGET_MS,
            ...(failedNote === '' ? {} : { cancelFailures: failedNote }),
          });
        } else if (failedNote !== '') {
          forwardLog('warn', 'shutdown', 'quit proceeded with unconfirmed cancel results', {
            requested: report.requested,
            cancelFailures: failedNote,
          });
        } else if (report.requested > 0) {
          forwardLog('info', 'shutdown', 'in-flight downloads cancelled before quit', {
            requested: report.requested,
          });
        }
      }
      // Subtitle preview: tickets are main-process memory; drop on quit.
      refs.subtitlePreviewRef?.dispose();
      // Task 3: format tickets hold full MediaInfo; drop synchronously on quit.
      refs.formatPreviewRef?.dispose();
      // Playlist preview tickets hold full PlaylistInfo (entry URLs included);
      // they are main-process memory only and must not survive a quit.
      refs.hostRef?.playlistPreview.clear();
    } finally {
      // Give the async snapshot write a chance to finish before the process
      // exits. The 3 s race is the SAME bound as before D-257 (a hung purge
      // must not wedge the quit); the gate resumes the exit the moment this
      // settles, so the budget semantics are byte-for-byte unchanged.
      let purgeTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          clearPrivateHistory(),
          new Promise<void>((resolve) => {
            purgeTimer = setTimeout(resolve, 3000);
            // D-370: never hold the event loop open for the remaining budget
            // once the purge has already finished.
            purgeTimer.unref?.();
          }),
        ]);
      } finally {
        if (purgeTimer !== undefined) clearTimeout(purgeTimer);
      }
    }
  });

  return { clearPrivateHistory };
}
