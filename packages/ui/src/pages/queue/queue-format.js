/**
 * queue-format.js — the queue page's progress-copy formatters (P6 拆分, D-314).
 *
 * Moved VERBATIM from queue.js (move-only): fmtBytes / fmtSpeed / fmtEta /
 * stageText / transferParts / progressText / unknownProgressText / cardText.
 * Pure formatting — no DOM, no state, no timers. Loading this file touches
 * nothing; instantiating it only closes over `t` and the two globals the page
 * already reads (`YTVDLT.shell` formatters and `YTVDLT.queueModel.percentLabel`),
 * exactly like queue-card.js does for the same two globals.
 *
 * Contract (D-314):
 *   global.YTVDLTQueueFormat = function createQueueFormat(ctx) { … }
 *     ctx: { t }
 *     returns the eight formatters above.
 *   queue.js keeps ONE instance and exposes each formatter as a page-level
 *   delegate, so every call site stays byte-identical. cardText stays the ONE
 *   progress-copy source shared with queue-card.js (D-298 ruling) — the card
 *   still receives it through ctx.cardText from the page.
 *
 * Loaded as a static classic <script> by queue/index.html BETWEEN
 * queue-model.js and queue-card.js (manual §3.0 load-chain sync points);
 * queue.js asserts this global at boot (fail loud).
 */
(function (global) {
  'use strict';

  global.YTVDLTQueueFormat = function createQueueFormat(ctx) {
    var t = ctx.t;
    var MODEL = global.YTVDLT.queueModel;

    function shell() {
      return global.YTVDLT && global.YTVDLT.shell ? global.YTVDLT.shell : null;
    }

    function percentLabel(value) { return MODEL.percentLabel(value); }

    // ---- 0.2.1 (D-95): 进度行的构成 ---------------------------------------
    // Parts drop out independently: size unknown, speed unknown and ETA unknown
    // are three different states, and a single template cannot express all eight
    // combinations without turning into a wall of `{placeholder}`s.
    function fmtBytes(value) {
      var s = shell();
      return s !== null && typeof s.formatBytes === 'function' ? s.formatBytes(value) : String(value);
    }
    function fmtSpeed(value) {
      var s = shell();
      return s !== null && typeof s.formatSpeed === 'function' ? s.formatSpeed(value) : String(value) + ' B/s';
    }
    function fmtEta(value) {
      var s = shell();
      return s !== null && typeof s.formatEta === 'function' ? s.formatEta(value) : String(value);
    }

    /**
     * D-115: the honest label for a task past the transfer.
     *
     * "merging" is only reachable from yt-dlp's own `[Merger]` line, so this is
     * the single place allowed to say it. Everything else falls back to the
     * generic "finalizing" — including verification, whose outcome is still open.
     */
    function stageText(stage) {
      if (stage === 'merging') return t('queue.stage.merging');
      return t('queue.stage.finalizing');
    }

    /** Size / speed / ETA — only what the engine actually reported. */
    function transferParts(task) {
      var parts = [];
      var done = task.downloadedBytes;
      var total = task.totalBytes;
      if (typeof done === 'number' && isFinite(done) && done > 0) {
        if (typeof total === 'number' && isFinite(total) && total > 0) {
          parts.push(t('queue.card.size', { done: fmtBytes(done), total: fmtBytes(total) }));
        } else {
          parts.push(t('queue.card.downloaded', { done: fmtBytes(done) }));
        }
      }
      if (task.state === 'Running' && typeof task.speed === 'number' && task.speed > 0) {
        parts.push(fmtSpeed(task.speed));
        if (typeof task.eta === 'number' && task.eta >= 0) {
          parts.push(t('queue.card.eta', { eta: fmtEta(task.eta) }));
        }
      }
      return parts;
    }

    function progressText(task) {
      return [percentLabel(task.percent)].concat(transferParts(task)).join(' · ');
    }

    /**
     * D-107: the line under the wait animation while Running.
     *
     * Real bytes are shown when the engine reported them (never a made-up total
     * or percent); otherwise the honest stage is "connecting" — D-112: the card
     * already says 下载中 in its badge, so "preparing" was contradicting itself.
     */
    function unknownProgressText(task) {
      var parts = transferParts(task);
      parts.push(t(parts.length > 0 ? 'queue.card.measuring' : 'queue.card.connecting'));
      return parts.join(' · ');
    }

    // ---- 0.2.1 (D-96): 封面图 与 0.2.2 (D-102) 进度条系 ---- P3 (D-298) 起搬到
    // queue-card.js（thumbNode / waitBar / valueBar / idleBar / doneBar /
    // progressLine / waitHint / card 连同各自注释逐字迁出，经 10 键 ctx 接线）。
    // 下面只留下两条渲染路径共用的进度文案来源。
    /**
     * P3 (D-298, 业主裁定): the ONE progress-copy source for both render paths —
     * the full card paint (queue-card.js reads it as `ctx.cardText`) and the
     * in-place patch (`patchProgress` above). queue-card holds no formatting
     * helpers of its own, so first paint and patched refresh cannot drift.
     * `complete` rebuilds the exact synthetic record the moved card() used.
     */
    function cardText(task, mode) {
      if (mode === 'working') return stageText(task.stage);
      if (mode === 'unknown') return unknownProgressText(task);
      if (mode === 'complete') {
        return progressText({
          percent: 100, downloadedBytes: task.downloadedBytes,
          totalBytes: task.totalBytes, state: 'Completed', speed: 0, eta: null
        });
      }
      return progressText(task);
    }

    return {
      fmtBytes: fmtBytes,
      fmtSpeed: fmtSpeed,
      fmtEta: fmtEta,
      stageText: stageText,
      transferParts: transferParts,
      progressText: progressText,
      unknownProgressText: unknownProgressText,
      cardText: cardText
    };
  };
})(typeof window === 'undefined' ? this : window);
