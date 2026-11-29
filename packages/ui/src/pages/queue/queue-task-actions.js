/**
 * queue-task-actions.js — the queue page's task-action controller
 * (P4 拆分, D-300).
 *
 * Moved from queue.js (P4 业主任务书 4B, 行为等价): the delete/clear domain —
 * the contextTask / pending state, the right-click menu (openContextMenu /
 * closeContextMenu / installContextMenu), the D-116 destructive dialog
 * (setModalText / openModal / closeModal / syncDeleteRisk) and the actions
 * (requestDelete / performRemoval / clearHistory), plus the action wiring
 * that used to sit in queue.js::installTaskManagement (delete-selected and
 * clear-history entry points, the modal controls, installContextMenu).
 * Loading this file touches zero DOM, registers zero listeners and reads
 * zero page state; queue.js remains the single state owner for the page.
 *
 * Contract (D-300, 业主裁定):
 *   global.YTVDLTQueueTaskActions = function createTaskActions(ctx) { … }
 *     ctx: { doc, t, call, notify, refresh, isLive, emit, getTasks,
 *            getSelectedIds, forgetSelection, onAction }
 *       - getTasks() is the PAGE view list (tasks(): the live reply, or the
 *         screenshot fixture outside live mode) — clearHistory counts the
 *         history states the user can SEE, exactly like the pre-split code.
 *         (The star-prompt controller's same-named ctx key is deliberately
 *         different: the RAW live list for its busy check.)
 *       - getSelectedIds() / forgetSelection(ids) are the page's selection:
 *         the controller never touches the selection map itself.
 *       - onAction is the page's act() (context-menu folder/detail hops);
 *         emit is the static-preview JSON writer; refresh is the page's
 *         re-fetch+repaint (performRemoval calls it with forceStatus=true).
 *     returns { install, openContextMenu, closeContextMenu, requestDelete,
 *               performRemoval, clearHistory, state, dispose }.
 *
 * What deliberately STAYED in queue.js (业主裁定 方案 A): the select-all and
 * sort wiring (they mutate the view state `model.*` and drive
 * render()/saveView()) and the private-mode switch (its in-flight write is
 * the D-239 enqueue gate consumed by the page's call() — queue-download
 * state, not task-action state). queue.js keeps thin requestDelete /
 * clearHistory delegates so the YTVDLTQueue surface and the card ctx keep
 * their single entry points.
 *
 * The folder-item visibility reuses the P3 exported matrix —
 * YTVDLTQueueFeatures.actionsFor(task, ctx.isLive()) — never a second copy.
 *
 * dispose() (业主任务书规则 2) removes the document-level listeners
 * installContextMenu registered; the element listeners ride on page-owned
 * elements and the controller owns no timer. Guards follow the D-139/D-156
 * sandbox pattern (a test doc may lack removeEventListener).
 *
 * Loaded as a static classic <script> by queue/index.html between
 * queue-star-prompt.js and queue.js — one of the four load-chain sync points
 * (manual §3.0); queue.js asserts this file at boot (D-300, fail loud).
 */
(function (global) {
  'use strict';

  // The pure display model is a shared library (loaded before this file by
  // index.html and every test harness), NOT the page's mutable view state.
  var MODEL = global.YTVDLT.queueModel;
  var HISTORY_STATES = MODEL.HISTORY_STATES;

  global.YTVDLTQueueTaskActions = function createTaskActions(ctx) {
    // ctx: { doc, t, call, notify, refresh, isLive, emit, getTasks,
    //        getSelectedIds, forgetSelection, onAction } — D-300 (业主裁定
    //    方案 A): the view-state and enqueue-gate wiring stays in queue.js;
    //    everything else crosses through getters and callbacks.
    var doc = ctx.doc;
    var t = ctx.t;
    var call = ctx.call;
    var notify = ctx.notify;

    /** The pages use `hidden="true"` (string) so CSS can target it
     *  deterministically. Mirror of queue.js's helper (kept there for the
     *  render paths); a 2-line generic utility, not the shared-copy kind. */
    function setHidden(node, hidden) {
      if (node !== null && node !== undefined) node.setAttribute('hidden', hidden ? 'true' : 'false');
    }

    // ---- D-87: right-click menu + delete / clear confirmation state -------
    var contextTask = null;
    var pending = { mode: 'delete', ids: [] };

    /** Document-level listeners from installContextMenu — named references
     *  (anonymous in the pre-split queue.js) so dispose() can remove them
     *  (D-300, 业主任务书规则 2). */
    var onDocClick = null;
    var onDocKeydown = null;

    function openContextMenu(task, x, y) {
      var menu = doc.getElementById('queue-context-menu');
      if (menu === null) return;
      contextTask = task;
      var folder = menu.querySelector('[data-ctx="folder"]');
      // P3 (D-298): the matrix is owned by queue-card.js (single copy,
      // exported); the live flag is injected here (ctx.isLive), never read
      // inside the module.
      if (folder !== null) setHidden(folder, !global.YTVDLTQueueFeatures.actionsFor(task, ctx.isLive()).folder);
      setHidden(menu, false);
      var width = menu.offsetWidth || 180;
      var height = menu.offsetHeight || 120;
      var maxX = Math.max(0, (global.innerWidth || 1280) - width - 8);
      var maxY = Math.max(0, (global.innerHeight || 800) - height - 8);
      menu.style.left = Math.min(x, maxX) + 'px';
      menu.style.top = Math.min(y, maxY) + 'px';
    }

    function closeContextMenu() {
      var menu = doc.getElementById('queue-context-menu');
      setHidden(menu, true);
    }

    function installContextMenu() {
      var menu = doc.getElementById('queue-context-menu');
      if (menu !== null) {
        menu.addEventListener('click', function (event) {
          var node = event && event.target;
          var target = node && typeof node.closest === 'function' ? node.closest('[data-ctx]') : null;
          if (target === null || contextTask === null) return;
          var action = target.getAttribute('data-ctx');
          closeContextMenu();
          if (action === 'delete') { requestDelete([contextTask.id]); return; }
          if (action === 'folder') { ctx.onAction('folder', contextTask); return; }
          ctx.onAction('detail', contextTask);
        });
      }
      // D-300: same registrations, same order — only the references are
      // named now so dispose() can remove them.
      onDocClick = function (event) {
        if (menu === null) return;
        if (event && event.target && menu.contains(event.target)) return;
        closeContextMenu();
      };
      doc.addEventListener('click', onDocClick);
      onDocKeydown = function (event) {
        if (event && event.key === 'Escape') { closeContextMenu(); closeModal(); }
      };
      doc.addEventListener('keydown', onDocKeydown);
    }

    function setModalText(id, text) {
      var node = doc.getElementById(id);
      if (node === null) return;
      node.removeAttribute('data-i18n');
      node.textContent = text;
    }

    /**
     * D-116: one destructive dialog for every entry point (single card, batch
     * selection, clear-history).
     *
     * The old dialog offered TWO primary buttons — "only the record" and "also
     * the files" — with the destructive one permanently red. That is a coin flip
     * next to the mouse, not a decision. Now the default action is always the
     * safe one and file deletion needs an explicit tick.
     */
    function openModal(mode, ids) {
      pending.mode = mode;
      pending.ids = ids.slice();
      var box = doc.getElementById('queue-modal-with-files');
      var note = doc.getElementById('queue-modal-note');
      if (mode === 'clear') {
        setModalText('queue-modal-title', t('queue.clear.title'));
        setModalText('queue-modal-message', t('queue.clear.message'));
        setModalText('queue-modal-count', t('queue.delete.count', { n: ids.length }));
        setModalText('queue-modal-note', t('queue.clear.filesHint'));
        setHidden(box, false);
        setHidden(note, false);
      } else {
        setModalText('queue-modal-title', t('queue.delete.title'));
        setModalText('queue-modal-message', t('queue.delete.message'));
        setModalText('queue-modal-count', t('queue.delete.count', { n: ids.length }));
        setModalText('queue-modal-note', t('queue.delete.filesHint'));
        setHidden(box, false);
        setHidden(note, false);
      }
      // D-116: EVERY open starts unticked — a remembered tick is how a user
      // deletes files they meant to keep on the second pass.
      if (box !== null) box.checked = false;
      syncDeleteRisk();
      setHidden(doc.getElementById('queue-modal'), false);
    }

    /**
     * D-116: reflect the tick in the confirm button. The button is the only
     * element that changes colour, so "blue = records only / red = records AND
     * files" stays unambiguous in both themes.
     */
    function syncDeleteRisk() {
      var box = doc.getElementById('queue-modal-with-files');
      var label = doc.getElementById('queue-modal-check');
      var confirm = doc.getElementById('queue-modal-confirm');
      var withFiles = box !== null && box.checked === true;
      if (label !== null) label.setAttribute('data-risk', withFiles ? 'true' : 'false');
      var risk = doc.getElementById('queue-modal-risk');
      if (risk !== null) setHidden(risk, !withFiles);
      if (confirm === null) return;
      confirm.className = withFiles ? 'danger' : 'primary';
      confirm.removeAttribute('data-i18n');
      if (pending.mode === 'clear') {
        confirm.textContent = t(withFiles ? 'queue.clear.confirmFiles' : 'queue.clear.confirm');
      } else {
        confirm.textContent = t(withFiles ? 'queue.delete.confirmFiles' : 'queue.delete.confirm');
      }
    }

    function closeModal() {
      setHidden(doc.getElementById('queue-modal'), true);
      pending.ids = [];
      // D-116: never carry the tick to the next dialog.
      var box = doc.getElementById('queue-modal-with-files');
      if (box !== null) box.checked = false;
    }

    function requestDelete(ids) {
      if (ids.length === 0) { notify(t('queue.notify.noSelection')); return; }
      if (!ctx.isLive()) { ctx.emit('remove', { id: ids[0] }); return; }
      openModal('delete', ids);
    }

    /** Iterate the existing `remove` action; `withFiles` is a main-process flag. */
    function performRemoval(ids, withFiles) {
      var done = 0;
      var failed = 0;
      var filesMissing = 0;
      var filesTrashed = 0;
      var sharedKept = 0;
      var failureReason = '';
      var chain = Promise.resolve();
      ids.forEach(function (id) {
        chain = chain.then(function () {
          var payload = { taskId: id, action: 'remove' };
          if (withFiles) payload.withFiles = true;
          return call('TASK_ACTION', payload).then(function (result) {
            if (result && result.ok !== false) {
              done += 1;
              if (typeof result.filesMissing === 'number') filesMissing += result.filesMissing;
              if (typeof result.filesTrashed === 'number') filesTrashed += result.filesTrashed;
              if (typeof result.sharedSkipped === 'number') sharedKept += result.sharedSkipped;
            } else {
              failed += 1;
              if (failureReason === '') {
                failureReason = (result && (result.reason || result.message || result.code)) || t('queue.notify.ipc');
              }
            }
          });
        });
      });
      chain.then(function () {
        // D-300: the selection is page state — cleared through the callback,
        // same ids, same moment in the sequence as the pre-split code.
        ctx.forgetSelection(pending.ids);
        closeModal();
        var count = failed + ' / ' + ids.length;
        if (failed > 0) {
          // D-120: a REAL filesystem failure says why and how to fall back to
          // "history only". A missing file is not a failure and never lands here.
          notify(withFiles
            ? t('queue.delete.filesFailed', { reason: failureReason || count })
            : t('queue.status.failed', { reason: failureReason || count }));
        } else if (sharedKept > 0) {
          notify(t('queue.delete.filesShared'));
        } else if (withFiles && filesMissing > 0 && filesTrashed === 0) {
          notify(t('queue.delete.filesAlreadyGone'));
        } else if (withFiles) notify(t('queue.status.filesRemoved', { n: done }));
        else if (pending.mode === 'clear') notify(t('queue.status.cleared'));
        else notify(t('queue.status.removed', { n: done }));
        pending.mode = 'delete';
        ctx.refresh(true);
      });
    }

    function clearHistory() {
      var ids = ctx.getTasks()
        .filter(function (task) { return HISTORY_STATES.indexOf(task.state) !== -1; })
        .map(function (task) { return task.id; });
      if (ids.length === 0) { notify(t('queue.clear.empty')); return; }
      if (!ctx.isLive()) { ctx.emit('clear-history', null); return; }
      openModal('clear', ids);
    }

    /** D-300: the action wiring from queue.js::installTaskManagement — the
     *  delete-selected / clear-history entry points, the D-116 modal controls
     *  and the context menu. queue.js keeps select-all / sort / private-mode
     *  (view state + enqueue gate) and calls this where the action wiring
     *  used to begin. */
    function install() {
      var remove = doc.getElementById('queue-delete-selected');
      if (remove !== null) {
        remove.addEventListener('click', function () {
          requestDelete(ctx.getSelectedIds());
        });
      }
      var clear = doc.getElementById('queue-clear-history');
      if (clear !== null) clear.addEventListener('click', clearHistory);

      var cancel = doc.getElementById('queue-modal-cancel');
      if (cancel !== null) cancel.addEventListener('click', closeModal);
      var backdrop = doc.getElementById('queue-modal');
      if (backdrop !== null) {
        backdrop.addEventListener('click', function (event) {
          if (event && event.target === backdrop) closeModal();
        });
      }
      // D-116: one confirm button; the checkbox decides whether the artifacts are
      // recycled too. No second destructive button exists any more.
      var confirm = doc.getElementById('queue-modal-confirm');
      if (confirm !== null) {
        confirm.addEventListener('click', function () {
          var box = doc.getElementById('queue-modal-with-files');
          performRemoval(pending.ids, box !== null && box.checked === true);
        });
      }
      var withFilesBox = doc.getElementById('queue-modal-with-files');
      if (withFilesBox !== null) withFilesBox.addEventListener('change', syncDeleteRisk);

      installContextMenu();
    }

    /** D-300: snapshot of the state this controller owns (it used to be page
     *  state) — for tests and the smoke driver. */
    function state() {
      return {
        contextTask: contextTask,
        pending: { mode: pending.mode, ids: pending.ids.slice() }
      };
    }

    /** D-300 (业主任务书规则 2): release the document-level listeners this
     *  controller registered. There is no timer here; the element listeners
     *  ride on page-owned elements and die with them. */
    function dispose() {
      if (typeof doc.removeEventListener === 'function') {
        if (onDocClick !== null) { doc.removeEventListener('click', onDocClick); onDocClick = null; }
        if (onDocKeydown !== null) { doc.removeEventListener('keydown', onDocKeydown); onDocKeydown = null; }
      }
    }

    return {
      install: install,
      openContextMenu: openContextMenu,
      closeContextMenu: closeContextMenu,
      requestDelete: requestDelete,
      performRemoval: performRemoval,
      clearHistory: clearHistory,
      state: state,
      dispose: dispose
    };
  };
})(typeof window === 'undefined' ? this : window);
