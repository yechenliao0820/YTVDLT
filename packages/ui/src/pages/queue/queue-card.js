/**
 * queue-card.js — the queue page's card renderer (P3 拆分, D-298).
 *
 * Moved from queue.js (P3 业主任务书, 行为等价): card(), thumbNode(),
 * progressLine() / waitBar() / valueBar() / idleBar() / doneBar(),
 * actionsFor() and the card-only waitHint(). Loading this file touches zero
 * DOM and keeps zero state; the page's mutable view state (model / live /
 * choice / privateModePending) and every timer stay in queue.js, which
 * remains the single state owner.
 *
 * Contract (D-298, 业主裁定):
 *   global.YTVDLTQueueFeatures.actionsFor(task, liveActive)
 *     The button matrix — ONE copy, exported for queue.js::openContextMenu
 *     (the folder item's visibility is decided here too). The live flag is
 *     injected by the caller; this file never reads it on its own.
 *   global.YTVDLTQueueFeatures.card = function createQueueCard(ctx) { … }
 *     ctx: { doc, t, toFileUrl, onAction, onDelete, isSelected, onSelect,
 *            onContextMenu, isLive, cardText }
 *     returns { renderCard: function (task) { … } }.
 *
 * The card never touches the page's mutable view state: selection goes
 * through ctx.isSelected / ctx.onSelect, the context menu through
 * ctx.onContextMenu, the delete button through ctx.onDelete and every other
 * action through ctx.onAction. Progress copy comes from ctx.cardText — the
 * single source shared with queue.js::patchProgress, so first paint and
 * in-place patches can never drift apart (no duplicated formatting helpers:
 * the P2 formatBytes panel precedent is deliberately NOT repeated here per
 * the owner ruling). What this file DOES read is the shared pure display
 * model (`YTVDLT.queueModel`) and the shell formatters (`YTVDLT.shell`) —
 * the same globals queue.js reads.
 *
 * Loaded as a static classic <script> by queue/index.html BETWEEN
 * queue-model.js and queue.js — one of the four load-chain sync points
 * (manual §3.0); queue.js asserts this file at boot (D-298, fail loud).
 */
(function (global) {
  'use strict';

  global.YTVDLTQueueFeatures = global.YTVDLTQueueFeatures || {};

  // The pure display model is a shared library (loaded before this file by
  // index.html and every test harness), NOT the page's mutable view state.
  // Same delegate shape as queue.js so the moved call sites stay verbatim.
  var MODEL = global.YTVDLT.queueModel;
  function tabOf(state) { return MODEL.tabOf(state); }
  function isStage(value) { return MODEL.isStage(value); }
  function isFailureKind(value) { return MODEL.isFailureKind(value); }
  function fileStateKey(task) { return MODEL.fileStateKey(task); }
  function failureKeyOf(task) { return MODEL.failureKeyOf(task); }
  function progressMode(state, hasValue, stage) { return MODEL.progressMode(state, hasValue, stage); }
  function hasPercent(task) { return MODEL.hasPercent(task); }
  function waitPhase(id) { return MODEL.waitPhase(id); }
  function shell() { return global.YTVDLT && global.YTVDLT.shell ? global.YTVDLT.shell : null; }

  /** D-76 / D-162 / D-164 / D-209 button matrix — moved from queue.js with one
   *  registered adaptation (D-298): the caller injects `liveActive` (queue.js
   *  passes it for the context menu, renderCard passes `ctx.isLive()`). */
  function actionsFor(task, liveActive) {
    var running = task.state === 'Running' || task.state === 'FetchingInfo';
    var retryable = task.state === 'Error' || task.state === 'Canceled';
    if (liveActive) {
      // D-76 / D-162 / D-164 / D-209: match what the queue can actually do.
      //  - `Running` — the transfer has a kill handle;
      //  - `FetchingInfo` — the probe now carries an AbortSignal, so cancelling
      //    during "解析中" really kills the child (before D-162 it refused);
      //  - `ReadyWithInfo` — D-200 gave this state a real cancellable path: with
      //    no handle the queue records the request and transitions to
      //    `Canceled` itself, and the run consumes it before spawning. Leaving
      //    the button out (D-146 rule, written before D-200) was a UI/backend
      //    contract drift, not a capability gap (D-209);
      //  - `pending` — parked in the FIFO, `TaskQueue.cancel()` drops it.
      // D-209: a task restored from a snapshot keeps `Idle` / `ReadyWithInfo`
      // but is parked in NO queue — `restore()` deliberately does not re-fill
      // the FIFO (a boot must never start downloads by itself). Without a retry
      // entry such a card could only be deleted; `restart()` handles both
      // states since D-199, so offer it for exactly "not pending, not started".
      var restored = task.pending !== true
        && (task.state === 'Idle' || task.state === 'ReadyWithInfo');
      var paused = task.state === 'Paused';
      // D-383: pause is offered ONLY in the real transfer stage. Once the
      // engine announced merging / postprocess (or the queue set verifying)
      // the action is refused by the queue, so the button is not shown there.
      var pausableStage = task.stage !== 'merging' && task.stage !== 'postprocess'
        && task.stage !== 'verifying';
      return {
        cancel: task.state === 'Running' || task.state === 'FetchingInfo'
          || task.state === 'ReadyWithInfo' || task.pending === true || paused,
        pause: task.state === 'Running' && pausableStage,
        resume: paused,
        // D-383: a paused task is resumed via resume, never via retry.
        retry: retryable || restored,
        // D-120: live builds expose "open file" on the card so the freshness
        // check is reachable where the user sees the finished task. Injected
        // ONLY in live mode -> file:// screenshot baselines keep their DOM.
        file: task.state === 'Completed',
        folder: task.state === 'Completed',
        remove: !running,
        detail: true
      };
    }
    return {
      cancel: running || task.state === 'ReadyWithInfo',
      retry: retryable,
      folder: task.state === 'Completed',
      remove: !running,
      detail: true
    };
  }

  // P3 (D-298): ONE copy of the matrix, exported for queue.js::openContextMenu.
  global.YTVDLTQueueFeatures.actionsFor = actionsFor;

  global.YTVDLTQueueFeatures.card = function createQueueCard(ctx) {
    // ctx: { doc, t, toFileUrl, onAction, onDelete, isSelected, onSelect,
    //        onContextMenu, isLive, cardText } — D-298 (业主裁定): the task
    // book's five keys plus the three page-state couplings card() really
    // has, the live flag getter (never a load-time snapshot) and the shared
    // progress-copy source.
    var doc = ctx.doc;
    var t = ctx.t;
    var toFileUrl = ctx.toFileUrl;

    /** Element builder. Mirror of queue.js's helper (kept there for render());
     *  a 5-line generic utility, not the shared-copy kind the owner excluded. */
    function el(tag, className, text) {
      var node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    // ---- 0.2.1 (D-96): 封面图 -------------------------------------------------
    function thumbNode(task) {
      var node = el('div', 'thumb');
      var letter = String(task.title || '?').slice(0, 1).toUpperCase();
      var path = task.thumbPath;
      if (typeof path !== 'string' || path === '') {
        node.setAttribute('data-thumb', 'letter');
        node.textContent = letter;
        return node;
      }
      var image = doc.createElement('img');
      image.className = 'thumb-img';
      image.alt = '';
      image.setAttribute('draggable', 'false');
      image.setAttribute('loading', 'lazy');
      image.src = toFileUrl(path);
      node.setAttribute('data-thumb', 'image');
      // A deleted cache file or an unsupported codec must degrade to the badge,
      // not leave a broken-image glyph in the middle of the card.
      image.addEventListener('error', function () {
        if (image.parentNode === node) node.removeChild(image);
        node.setAttribute('data-thumb', 'letter');
        node.textContent = letter;
      });
      node.appendChild(image);
      return node;
    }

    // ---- 0.2.2 (D-102): 等待态的线性不确定进度指示器 -----------------------
    /** 轨道与进行中卡片共用 `.bar`，只把填充条换成 CSS 动画短条。
     *  故意不写 `aria-valuenow` / 百分比：这些状态还没有可报的数值进度。
     *  D-115: `tone` tints the sweep. The preparing/waiting states keep the
     *  accent colour; `work` (merging / post-processing / verifying) is yellow —
     *  the bytes are done but the task is not, and yellow says "still working"
     *  without pretending a number exists. */
    function waitBar(task, tone) {
      var bar = el('div', 'bar');
      bar.setAttribute('data-mode', 'indeterminate');
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-label', t(tone === 'work' ? 'queue.stage.working' : 'queue.card.waiting'));
      if (tone) bar.setAttribute('data-tone', tone);
      var segment = el('i');
      segment.style.animationDelay = '-' + waitPhase(String(task.id)) + 'ms';
      bar.appendChild(segment);
      return bar;
    }

    /** Numeric progress track, only for a real number (`0` included). D-339: a
     *  terminal task keeps its real progress but must stop reading as "still
     *  downloading" — Canceled gray, Error red; Running keeps the accent. */
    function valueBar(task) {
      var pct = hasPercent(task) ? Math.max(0, Math.min(100, task.percent)) : 0;
      var bar = el('div', 'bar');
      var fill = el('i');
      fill.style.width = pct + '%';
      bar.appendChild(fill);
      bar.setAttribute('data-percent', String(task.percent));
      if (task.state === 'Canceled') bar.setAttribute('data-tone', 'canceled');
      else if (task.state === 'Error') bar.setAttribute('data-tone', 'failed');
      else if (task.state === 'Paused') bar.setAttribute('data-tone', 'paused');
      return bar;
    }

    /** A terminal task that never reported a number: inert track, no animation. */
    function idleBar() {
      var bar = el('div', 'bar');
      bar.setAttribute('data-mode', 'idle');
      bar.setAttribute('aria-hidden', 'true');
      bar.appendChild(el('i'));
      return bar;
    }

    /** D-115: the finished track — green and full. Only ever painted for a
     *  `Completed` record, i.e. after verification AND history succeeded. */
    function doneBar() {
      var bar = el('div', 'bar');
      bar.setAttribute('data-mode', 'done');
      bar.setAttribute('data-tone', 'done');
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', '100');
      bar.setAttribute('aria-valuenow', '100');
      var fill = el('i');
      fill.style.width = '100%';
      bar.appendChild(fill);
      return bar;
    }

    function progressLine(task, mode, text) {
      var node = el('div', 'card-meta card-progress');
      node.setAttribute('data-progress', mode === 'value' ? String(task.percent) : mode);
      node.textContent = text;
      // D-376: hover tooltip carries the full text even if a narrow viewport
      // wraps it; the line itself wraps so size / speed / ETA are always visible.
      node.setAttribute('title', text);
      return node;
    }

    /** Stage copy under the wait animation — one honest label per real phase. */
    function waitHint(state) {
      if (state === 'FetchingInfo') return t('queue.card.parsing');
      if (state === 'ReadyWithInfo') return t('queue.card.ready');
      return t('queue.card.queued');
    }

    function card(task) {
      var node = el('article', 'card');
      node.setAttribute('data-task-id', task.id);
      node.setAttribute('data-state', task.state);
      node.setAttribute('data-tab', tabOf(task.state));
      node.setAttribute('data-selected', ctx.isSelected(task.id) ? 'true' : 'false');
      var mode = progressMode(task.state, hasPercent(task), task.stage);
      node.setAttribute('data-progress-mode', mode);
      if (mode === 'working' && isStage(task.stage)) node.setAttribute('data-stage', task.stage);

      // D-87: per-task checkbox for multi-select.
      var check = doc.createElement('input');
      check.type = 'checkbox';
      check.className = 'card-check';
      check.checked = ctx.isSelected(task.id);
      check.setAttribute('aria-label', task.title);
      check.addEventListener('change', function () {
        // D-298: ctx.onSelect owns the selection mutation AND the toolbar
        // refresh (both page state); the attribute here mirrors it locally.
        ctx.onSelect(task.id, check.checked);
        node.setAttribute('data-selected', check.checked ? 'true' : 'false');
      });
      node.appendChild(check);

      node.appendChild(thumbNode(task));

      var main = el('div', 'card-main');
      var title = el('div', 'card-title', task.title);
      title.setAttribute('title', task.title);
      main.appendChild(title);

      var meta = el('div', 'card-meta');
      var badge = el('span', 'badge', shell() ? shell().stateLabel(task.state) : task.state);
      badge.setAttribute('data-state', task.state);
      meta.appendChild(badge);
      meta.appendChild(doc.createTextNode(' '));
      var suffix = task.uploader + ' · ' + (shell() ? shell().formatDuration(task.duration) : String(task.duration));
      if (task.errorCode) suffix += ' · ' + task.errorCode;
      meta.appendChild(doc.createTextNode(suffix));
      // D-109: one plain-language reason for ordinary users, immediately RIGHT of
      // the existing red failure info (the Error badge + error code) and ABOVE the
      // progress bar. The code, the badge, retry and the detail entry are all
      // untouched — this is an addition, never a replacement.
      var failureKey = failureKeyOf(task);
      if (failureKey !== null) {
        meta.appendChild(doc.createTextNode(' · '));
        var failure = el('span', 'card-failure', t(failureKey));
        failure.setAttribute('data-failure-kind', isFailureKind(task.failureKind) ? task.failureKind : 'unknown');
        meta.appendChild(failure);
      }
      // D-381 / D-382: runtime auto-retry status (waiting countdown / re-queuing
      // / exhausted). Copy comes from the ONE formatter (ctx.autoRetryText); the
      // real error stays visible and the task is never shown as downloading.
      var autoRetry = task.autoRetry;
      if (autoRetry) {
        meta.appendChild(doc.createTextNode(' · '));
        var retryNote = el('span', 'card-auto-retry', ctx.autoRetryText(task));
        retryNote.setAttribute('data-auto-retry', autoRetry.phase);
        retryNote.setAttribute('role', 'status');
        meta.appendChild(retryNote);
      }
      // D-120: one small hint in the SAME meta row. It never hides the card,
      // replaces the "已完成" badge, touches the cover/title/progress bar or
      // deletes history. Static previews have no `fileStatus` -> no DOM change.
      var fileKey = fileStateKey(task);
      if (fileKey !== null) {
        meta.appendChild(doc.createTextNode(' · '));
        var fileState = el('span', 'card-file-state', t(fileKey));
        fileState.setAttribute('data-file-status', task.fileStatus);
        meta.appendChild(fileState);
      }
      if (task.subtitleOutcome === 'missing' || task.subtitleOutcome === 'partial') {
        meta.appendChild(doc.createTextNode(' · '));
        var subtitleWarning = el('span', 'card-failure', t('subtitle.outcome.' + task.subtitleOutcome));
        subtitleWarning.setAttribute('data-subtitle-outcome', task.subtitleOutcome);
        subtitleWarning.setAttribute('role', 'status');
        meta.appendChild(subtitleWarning);
      }
      main.appendChild(meta);

      if (mode === 'value') {
        main.appendChild(valueBar(task));
        main.appendChild(progressLine(task, 'value', ctx.cardText(task, 'value')));
      } else if (mode === 'working') {
        // D-115: the transfer is over, the task is not. Percent is deliberately
        // hidden — a video+audio pair reaches 100% twice and neither means done.
        main.appendChild(waitBar(task, 'work'));
        main.appendChild(progressLine(task, 'working', ctx.cardText(task, 'working')));
      } else if (mode === 'complete') {
        // D-115: green bar + the final transfer numbers. Reached only after
        // verification passed and the history row was written (CD-12 order).
        main.appendChild(doneBar());
        var done = el('div', 'card-meta card-progress');
        done.setAttribute('data-progress', '100');
        done.textContent = ctx.cardText(task, 'complete');
        done.setAttribute('title', done.textContent);
        main.appendChild(done);
      } else if (mode === 'unknown') {
        // D-107: the D-102 animation keeps running after the state turns
        // `Running` — a percent only appears once THIS run reported one.
        main.appendChild(waitBar(task));
        main.appendChild(progressLine(task, 'unknown', ctx.cardText(task, 'unknown')));
      } else if (mode === 'none') {
        // Canceled / Error before the first progress line: the terminal state must
        // win, and "0.0%" would be an invented number.
        main.appendChild(idleBar());
        main.appendChild(progressLine(task, 'none', t('queue.card.noProgress')));
      } else if (mode === 'paused') {
        // D-383: paused before any progress number arrived — static track + a
        // plain paused sentence; never a fake percent.
        main.appendChild(idleBar());
        main.appendChild(progressLine(task, 'paused', t('queue.card.paused')));
      } else {
        // 0.2.2 (D-102): 下载尚未开始（Idle / FetchingInfo / ReadyWithInfo）。
        // 复用下载进度条的轨道，换成循环短条：大文件解析较久时也有可见反馈，
        // 不会被当成卡死；状态文案保留，但不编造百分比。
        main.appendChild(waitBar(task));
        main.appendChild(el('div', 'card-meta', waitHint(task.state)));
      }

      // D-345: per-stream rows ("视频流 · 已完成 / 音频流 · 48.0%"). Only when
      // the run really has more than one stream — a single-stream card keeps
      // its old shape, and the copy comes from the page's ONE formatter.
      var rowTexts = typeof ctx.streamRows === 'function' ? ctx.streamRows(task) : [];
      if (rowTexts.length > 0) {
        var streamBox = el('div', 'card-meta card-streams');
      for (var s = 0; s < rowTexts.length; s += 1) {
        if (s > 0) streamBox.appendChild(doc.createTextNode(' · '));
        var streamRow = el('span', 'card-stream');
        // D-359: the pending audio row has no observed stream entry yet.
        var rowStream = task.streams[s];
        streamRow.setAttribute('data-stream-kind', rowStream ? rowStream.kind : 'audio');
        streamRow.setAttribute('data-stream-status', rowStream ? rowStream.status : 'pending');
        streamRow.textContent = rowTexts[s];
        streamBox.appendChild(streamRow);
      }
        main.appendChild(streamBox);
      }

      var foot = el('div', 'card-foot');
      var allowed = actionsFor(task, ctx.isLive());
      var addButton = function (action, key) {
        if (allowed[action] !== true) return;
        var button = el('button', null, t(key));
        button.setAttribute('type', 'button');
        button.setAttribute('data-action', action);
        button.setAttribute('aria-disabled', 'false');
        if (action === 'remove') {
          button.className = 'remove-btn';
          button.addEventListener('click', function () { ctx.onDelete([task.id]); });
        } else {
          button.addEventListener('click', function () { ctx.onAction(action, task); });
        }
        foot.appendChild(button);
      };
      addButton('cancel', 'queue.action.cancel');
      addButton('pause', 'queue.action.pause');
      addButton('resume', 'queue.action.resume');
      addButton('retry', 'queue.action.retry');
      addButton('file', 'detail.openFile');
      addButton('folder', 'queue.action.open-folder');
      addButton('remove', 'queue.action.remove');
      foot.appendChild(el('span', 'spacer'));
      addButton('detail', 'queue.action.detail');
      main.appendChild(foot);

      node.appendChild(main);

      // D-87: right-click menu, wired once per card. The menu itself is page
      // state (D-298): ctx.onContextMenu delegates to queue.js's owner.
      node.addEventListener('contextmenu', function (event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        var x = event && typeof event.clientX === 'number' ? event.clientX : 0;
        var y = event && typeof event.clientY === 'number' ? event.clientY : 0;
        ctx.onContextMenu(task, x, y);
      });
      return node;
    }

    return { renderCard: card };
  };
})(typeof window === 'undefined' ? this : window);
