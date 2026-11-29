/**
 * queue-star-prompt.js — the queue page's "Star on GitHub" prompt controller
 * (P4 拆分, D-299).
 *
 * Moved from queue.js (P4 业主任务书 4A, 行为等价): scheduleStarPrompt(),
 * maybeCheckStarPrompt(), starPromptBusy(), starPromptEl(), closeStarPrompt(),
 * answerStarPrompt(), showStarPrompt() and the state they own
 * (starPromptTimer / starPromptChecked / starPromptShown / starPromptDialog)
 * plus the two frequency constants. Loading this file touches zero DOM, arms
 * zero timers and reads zero page state; queue.js remains the single state
 * owner for the queue view itself.
 *
 * Contract (D-299, 业主裁定):
 *   global.YTVDLTQueueStarPrompt = function createStarPrompt(ctx) { … }
 *     ctx: { doc, t, call, isLive, getTasks }
 *       - getTasks() returns the RAW live task list (`live.tasks`), `null`
 *         while the queue is unknown — NOT the page's tasks(), which borrows
 *         the screenshot fixture outside live mode. The busy check must
 *         reason about real data only.
 *       - the task book's `hasActiveTask` is deliberately NOT wired: it
 *         answers "should the poll run fast" (non-live/unknown -> false,
 *         queued / Idle / ReadyWithInfo all count as active), the OPPOSITE of
 *         the D-148 busy red line below. Recorded in D-299.
 *       - the task book's `notify` has no call site in the moved code and is
 *         not wired (D-299).
 *     returns { schedule, maybeCheck, show, close, state, dispose } — the
 *     owner-mandated dispose() releases the timer and closes the dialog (the
 *     controller owns a timer; the button listeners live on the dynamically
 *     created dialog and die with it).
 *
 * Live-only, dynamic-DOM (D-139 pattern): built with createElement, appended
 * to <body>, removed on close — index.html and the frozen screenshot
 * baselines never gain a single node. Frequency is owned by the MAIN process
 * (third launch of a version, max 2 asks per version, 7-day retry gap after
 * "later", permanent silence after "star"/"never"); the renderer adds two
 * guards of its own:
 *   - the timer is armed by the FIRST real TASK_LIST reply (D-141: never on
 *     fake/unknown data) and fires STAR_PROMPT_DELAY_MS later;
 *   - at fire time the queue must have NO Running/FetchingInfo task — a task
 *     in flight is never interrupted; the check waits for an idle moment.
 * Exactly ONE CHECK happens per session, so the dialog can appear at most
 * once per page load; across sessions the main-process config state decides.
 *
 * Loaded as a static classic <script> by queue/index.html between
 * queue-card.js and queue.js — one of the four load-chain sync points
 * (manual §3.0); queue.js asserts this file at boot (D-299, fail loud).
 */
(function (global) {
  'use strict';

  var STAR_PROMPT_DELAY_MS = 45 * 1000;
  var STAR_PROMPT_BUSY_RETRY_MS = 60 * 1000;

  global.YTVDLTQueueStarPrompt = function createStarPrompt(ctx) {
    // ctx: { doc, t, call, isLive, getTasks } — D-299 (业主裁定): the task
    // book's six keys with `isLive` + the raw-list `getTasks` replacing
    // `hasActiveTask` (poll cadence semantics, not the D-148 busy red line)
    // and without `notify` (no call site in the moved code).
    var doc = ctx.doc;
    var t = ctx.t;
    var call = ctx.call;

    var starPromptTimer = null;
    var starPromptChecked = false;
    var starPromptShown = false;
    var starPromptDialog = null;

    /** True while a download is actually in flight (not queued, not settled). */
    function starPromptBusy() {
      if (!ctx.isLive()) return true;
      var tasks = ctx.getTasks();
      if (!Array.isArray(tasks)) return true;
      return tasks.some(function (task) {
        return task.state === 'Running' || task.state === 'FetchingInfo';
      });
    }

    function scheduleStarPrompt(delay) {
      if (!ctx.isLive() || starPromptChecked || starPromptShown) return;
      if (starPromptTimer !== null) return;
      // D-299: the constants moved with the controller; the boot-path caller
      // (first TASK_LIST reply) now relies on the 45 s default, while the
      // busy-retry below keeps its explicit 60 s.
      starPromptTimer = global.setTimeout(function () {
        starPromptTimer = null;
        maybeCheckStarPrompt();
      }, typeof delay === 'number' ? delay : STAR_PROMPT_DELAY_MS);
    }

    function maybeCheckStarPrompt() {
      if (!ctx.isLive() || starPromptChecked || starPromptShown) return;
      // Red line (D-148): never even ASK while a task is running. One CHECK per
      // session, so the spend is bounded whether or not the queue is idle.
      if (starPromptBusy()) { scheduleStarPrompt(STAR_PROMPT_BUSY_RETRY_MS); return; }
      starPromptChecked = true;
      call('STAR_PROMPT_CHECK', {}).then(function (result) {
        if (starPromptShown) return;
        if (result && result.show === true) showStarPrompt();
      }).catch(function () { /* call() already normalizes IPC failures */ });
    }

    function starPromptEl(tag, style, text) {
      var node = doc.createElement(tag);
      if (style) node.style.cssText = style;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    function closeStarPrompt() {
      if (starPromptDialog === null) return;
      var parent = starPromptDialog.parentNode;
      // `parent` may be `undefined` (test sandbox without real DOM linkage);
      // the dialog is then simply dropped, never thrown over.
      if (parent !== null && parent !== undefined && typeof parent.removeChild === 'function') {
        parent.removeChild(starPromptDialog);
      }
      starPromptDialog = null;
    }

    function answerStarPrompt(action, controls) {
      // The user has spoken: whatever the IPC answer says, the dialog closes.
      if (controls && controls.length > 0) {
        for (var index = 0; index < controls.length; index += 1) controls[index].disabled = true;
      }
      call('STAR_PROMPT_ACTION', { action: action }).then(closeStarPrompt).catch(closeStarPrompt);
    }

    function showStarPrompt() {
      if (starPromptShown || starPromptDialog !== null) return;
      // A page without a real <body> (test sandbox) cannot host the dialog.
      if (!doc.body || typeof doc.body.appendChild !== 'function') return;
      starPromptShown = true;

      var backdrop = starPromptEl('div', [
        'position:fixed', 'inset:0', 'z-index:96', 'display:flex',
        'align-items:center', 'justify-content:center',
        'background:rgba(12,22,34,.52)', 'padding:20px'
      ].join(';'));
      backdrop.id = 'ytvdlt-star-prompt';
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');

      var box = starPromptEl('div', [
        'width:min(420px,100%)', 'padding:18px 20px', 'border-radius:14px',
        'background:var(--panel,#fff)', 'color:var(--ink,#1b2430)',
        'border:1px solid var(--line,#d5dde5)',
        'box-shadow:0 24px 70px rgba(10,20,32,.34)', 'font-family:inherit'
      ].join(';'));
      var title = starPromptEl('strong',
        'display:block;font-size:16px;letter-spacing:.02em;margin-bottom:8px;',
        t('starPrompt.title'));
      title.id = 'ytvdlt-star-prompt-title';
      backdrop.setAttribute('aria-labelledby', title.id);
      box.appendChild(title);
      box.appendChild(starPromptEl('p',
        'margin:0 0 14px;font-size:12.5px;line-height:1.7;color:var(--ink,#1b2430);',
        t('starPrompt.body')));

      var actions = starPromptEl('div', 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;');
      var buttonStyle = [
        'height:32px', 'padding:0 13px', 'font-size:12px', 'font-family:inherit',
        'border-radius:6px', 'cursor:pointer', 'white-space:nowrap',
        'border:1px solid var(--line,#d5dde5)', 'background:var(--panel,#fff)', 'color:var(--ink,#1b2430)'
      ].join(';');
      var primaryStyle = buttonStyle
        + ';background:var(--accent,#1d63b8);border-color:var(--accent,#1d63b8);color:#ffffff;font-weight:700';

      var star = starPromptEl('button', primaryStyle, t('starPrompt.star'));
      star.type = 'button';
      var later = starPromptEl('button', buttonStyle, t('starPrompt.later'));
      later.type = 'button';
      var never = starPromptEl('button', buttonStyle, t('starPrompt.never'));
      never.type = 'button';
      var controls = [star, later, never];
      star.addEventListener('click', function () { answerStarPrompt('star', controls); });
      later.addEventListener('click', function () { answerStarPrompt('later', controls); });
      never.addEventListener('click', function () { answerStarPrompt('never', controls); });
      // Clicking the dimmed background counts as "later": every showing must be
      // answered for the main-process per-version budget to stay honest.
      backdrop.addEventListener('click', function (event) {
        if (event && event.target === backdrop) answerStarPrompt('later', controls);
      });
      actions.appendChild(star);
      actions.appendChild(later);
      actions.appendChild(never);
      box.appendChild(actions);
      backdrop.appendChild(box);
      doc.body.appendChild(backdrop);
      starPromptDialog = backdrop;
    }

    /** D-299: the state snapshot — the exact shape queue.js's `YTVDLTQueue
     *  .starPrompt()` surface has always returned (D-148 smoke contract). */
    function starPromptState() {
      return {
        shown: starPromptShown,
        checked: starPromptChecked,
        dialogOpen: starPromptDialog !== null,
        scheduled: starPromptTimer !== null
      };
    }

    /** D-299 (业主任务书规则 2): the controller owns a timer — release it. */
    function disposeStarPrompt() {
      if (starPromptTimer !== null) {
        global.clearTimeout(starPromptTimer);
        starPromptTimer = null;
      }
      closeStarPrompt();
    }

    return {
      schedule: scheduleStarPrompt,
      maybeCheck: maybeCheckStarPrompt,
      show: showStarPrompt,
      close: closeStarPrompt,
      state: starPromptState,
      dispose: disposeStarPrompt
    };
  };
})(typeof window === 'undefined' ? this : window);
