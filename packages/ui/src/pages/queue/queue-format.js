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
      var multi = MODEL.isMultiStream(task);
      // D-353: a FINISHED task reports the size of what it produced. Streams are
      // downloaded separately and then merged, so the per-stream numbers are
      // transfer figures — showing the last one made a 245 MB video claim its
      // 50 MB audio track. `artifactBytes` is the engine-measured sum of the
      // verified artifacts, i.e. exactly what the user finds in the folder.
      var produced = typeof task.artifactBytes === 'number' && isFinite(task.artifactBytes)
        && task.artifactBytes > 0 ? task.artifactBytes : null;
      if (task.state === 'Completed' && produced !== null) {
        parts.push(t('queue.card.totalSize', { size: fmtBytes(produced) }));
        return parts;
      }
      // D-345: in `exact` mode the numbers are the TASK's (byte-weighted over
      // the expected streams); otherwise they stay the current stream's, which
      // is what the label then says.
      var exact = multi && task.streamMode === 'exact';
      var done = exact ? task.overallDownloadedBytes : task.downloadedBytes;
      var total = exact ? task.overallTotalBytes : task.totalBytes;
      if (typeof done === 'number' && isFinite(done) && done > 0) {
        if (typeof total === 'number' && isFinite(total) && total > 0) {
          parts.push(t('queue.card.size', { done: fmtBytes(done), total: fmtBytes(total) }));
        } else {
          parts.push(t('queue.card.downloaded', { done: fmtBytes(done) }));
        }
      }
      var speed = multi ? task.streamSpeed : task.speed;
      var eta = multi ? task.streamEta : task.eta;
      if (task.state === 'Running' && typeof speed === 'number' && speed > 0) {
        // D-345: a stream's throughput is NOT the task's. Say which one it is.
        parts.push(multi
          ? t('queue.card.currentSpeed', { speed: fmtSpeed(speed) })
          : fmtSpeed(speed));
        if (typeof eta === 'number' && eta >= 0) {
          parts.push(t(multi ? 'queue.card.currentEta' : 'queue.card.eta', { eta: fmtEta(eta) }));
        }
      }
      return parts;
    }

    /**
     * D-345: the percent that opens the progress line.
     * Single stream: exactly the old "67.0%". Multi stream: `总体 67.0%` only
     * when the denominator is exact, `当前流 48.0%` when it is not — a stream
     * number never poses as the task total.
     */
    function percentPart(task) {
      if (task.state === 'Completed') return percentLabel(task.percent);
      if (!MODEL.isMultiStream(task)) return percentLabel(task.percent);
      if (task.streamMode === 'exact') {
        return t('queue.card.overall', { percent: percentLabel(task.percent) });
      }
      return t('queue.card.currentStream', { percent: percentLabel(task.streamPercent) });
    }

    function progressText(task) {
      return [percentPart(task)].concat(transferParts(task)).join(' · ');
    }

    /**
     * D-345: one short row per stream ("视频流 · 已完成" / "音频流 · 48.0%").
     * Empty for a single stream without a pending companion.
     * D-359: while only the video-only stream has been observed and the task
     * still awaits its separate audio stream, add the honest placeholder row
     * 「音频流 · 尚未开始」 — otherwise the user sees the video downloading
     * and has no hint that a second transfer is coming.
     */
    function streamRows(task) {
      if (!MODEL.isMultiStream(task)) return [];
      var rows = [];
      for (var i = 0; i < task.streams.length; i += 1) {
        var stream = task.streams[i];
        var label = t('queue.stream.' + stream.kind);
        var state = stream.status === 'complete'
          ? t('queue.stream.complete')
          : t('queue.stream.downloading', { percent: percentLabel(stream.percent) });
        rows.push(label + ' · ' + state);
      }
      if (rows.length === 1 && task.awaitsAudioStream === true && task.streams.length === 1
          && task.streams[0].kind === 'video') {
        rows.push(t('queue.stream.audio') + ' · ' + t('queue.stream.pending'));
      }
      return rows;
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
        // D-345: carry the multi-stream numbers through — otherwise a merged
        // 1 GB task ended on the SECOND stream's 31 MB as its "final size".
        // D-353: `artifactBytes` wins when present, since it is the measured
        // size of the merged output rather than any transfer's total.
        return progressText({
          percent: 100, downloadedBytes: task.downloadedBytes,
          totalBytes: task.totalBytes, state: 'Completed', speed: 0, eta: null,
          overallPercent: 100,
          overallDownloadedBytes: task.overallDownloadedBytes,
          overallTotalBytes: task.overallTotalBytes,
          artifactBytes: task.artifactBytes,
          streamMode: task.streamMode, streamPercent: task.streamPercent,
          streams: task.streams
        });
      }
      return progressText(task);
    }

    /**
     * D-381 / D-382: the ONE auto-retry copy source — used by the card's first
     * paint (queue-card.js) and the in-place countdown patch (queue.js
     * patchProgress), same single-source rule as cardText (D-298). `null` when
     * the task carries no runtime auto-retry view (static fixtures unchanged).
     */
    function autoRetryText(task) {
      var r = task.autoRetry;
      if (!r) return null;
      if (r.phase === 'requeueing') return t('queue.autoRetry.requeueing');
      if (r.phase === 'exhausted') return t('queue.autoRetry.exhausted');
      return t('queue.autoRetry.waiting', {
        attempt: r.attempt, max: r.maxAttempts,
        seconds: Math.max(0, Math.ceil((r.remainingMs || 0) / 1000))
      });
    }

    return {
      fmtBytes: fmtBytes,
      fmtSpeed: fmtSpeed,
      fmtEta: fmtEta,
      stageText: stageText,
      transferParts: transferParts,
      progressText: progressText,
      unknownProgressText: unknownProgressText,
      cardText: cardText,
      streamRows: streamRows,
      autoRetryText: autoRetryText
    };
  };
})(typeof window === 'undefined' ? this : window);
