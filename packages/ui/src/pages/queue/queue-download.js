/**
 * queue-download.js — the queue page's download submission / pre-check
 * controller (P5 拆分, D-301).
 *
 * Moved from queue.js (P5 业主任务书, 行为等价): the single-URL submission
 * path — downloadPayload(), enqueueFailureText(), precheckNote(), the
 * cancellable pre-check bar (showPrecheckCancelBar / removePrecheckCancelBar
 * / the per-submission cancelled flag and operation id / newOperationId),
 * the non-blocking confirm dialog (needsPrecheckConfirm /
 * precheckConfirmReason / showPrecheckConfirm / closePrecheckConfirm /
 * precheckConfirm), the enqueue flow (startDownload / enqueueSingleDownload /
 * startRealDownload) and the enqueueing flag. Loading this file touches zero
 * DOM and reads zero page state; queue.js remains the single state owner for
 * the page.
 *
 * Contract (D-301):
 *   global.YTVDLTQueueDownload = function createQueueDownload(ctx) { … }
 *     ctx: { doc, t, call, notify, refresh, isLive, getChoice,
 *            getSubtitlePicker, getPlaylistImport }
 *       - call is the PAGE's gated call: the D-239 private-mode wait lives
 *         inside it (a pending settings write delays the enqueue channels,
 *         never the check channels) — the wait logic stays in queue.js,
 *         byte-identical, with zero copies of the sensitive-channel list.
 *         The task book's `awaitPrivateMode` has no call site under this
 *         wiring and is not passed (D-301; same ruling shape as D-299's
 *         `notify`).
 *       - getChoice() returns the page's live choice object (kind / quality /
 *         audio format) — read per submission, never a load-time snapshot.
 *       - the subtitle picker and the playlist selector are page-owned
 *         components: the three picker touchpoints (selection on build; the
 *         one-shot ticket spend and URL invalidation on reply) and the two
 *         selector touchpoints (playlist-like probe; open) go through
 *         ctx.getSubtitlePicker() / ctx.getPlaylistImport(). The task book's
 *         `getUrl` has no call site in the moved code (every URL arrives as a
 *         parameter; the #queue-url field is only ever CLEARED here, through
 *         doc) and is not passed (D-301).
 *       - isLive() replaces the moved `taskBridge() === null` static-preview
 *         check — same predicate, injected (no bridge read inside the module).
 *     returns { downloadPayload, enqueueSingleDownload, startRealDownload,
 *               state, dispose }.
 *
 * Nothing about the wire changes (业主任务书红线): same IPC channels, same
 * payload fields (including the D-160 operationId binding), same six-state
 * pre-check semantics, same error codes and user copy, same private-mode
 * wait. dispose() (业主任务书规则 2) only dismisses the two transient
 * overlays (confirm dialog, cancel bar) — the controller owns no
 * page-lifetime timer or listener; the dialogs' listeners die with their
 * dynamically created nodes.
 *
 * Loaded as a static classic <script> by queue/index.html between
 * queue-task-actions.js and queue.js — one of the four load-chain sync
 * points (manual §3.0); queue.js asserts this file at boot (D-301, fail
 * loud).
 */
(function (global) {
  'use strict';

  // The pure display model is a shared library (loaded before this file by
  // index.html and every test harness), NOT the page's mutable view state.
  var MODEL = global.YTVDLT.queueModel;

  global.YTVDLTQueueDownload = function createQueueDownload(ctx) {
    // ctx: { doc, t, call, notify, refresh, isLive, getChoice,
    //        getSubtitlePicker, getPlaylistImport } — D-301: the task book's
    // interaction list plus the four real couplings (doc / isLive / the two
    // component accessors) and minus the two zero-call-site keys
    // (getUrl / awaitPrivateMode — see the header for both rulings).
    var doc = ctx.doc;
    var t = ctx.t;
    var call = ctx.call;
    var notify = ctx.notify;
    var refresh = ctx.refresh;

    var enqueueing = false;
    var precheckConfirm = null;
    var precheckCancelBar = null;
    var singlePrecheckCancelled = false;
    var currentPrecheckOperationId = '';

    /** D-83：把界面上选好的类型/清晰度一起交给主进程。 */
    function downloadPayload(url) {
      // D-301: the choices are page state — the live object, read per call.
      var choice = ctx.getChoice();
      var payload = { url: url, kind: choice.kind };
      if (choice.kind === 'audio') {
        payload.audioQuality = choice.audioQuality;
        payload.audioFormat = choice.audioFormat;
      } else {
        payload.quality = choice.videoQuality;
      }
      // Stage 5: only when the user confirmed a still-valid selection. With no
      // selection the payload is byte-for-byte the pre-stage-5 shape, so the old
      // download experience is preserved (and the main process skips the ticket).
      // D-301: the picker is page-owned — reached through the accessor.
      var picker = ctx.getSubtitlePicker();
      var selection = picker === null ? null : picker.getSelection();
      if (selection === false) return null;
      if (selection !== null) {
        payload.previewId = selection.previewId;
        payload.subtitleLanguages = selection.subtitleLanguages;
        payload.subtitleAutoCaptions = selection.subtitleAutoCaptions;
        payload.subtitleConvertTo = selection.subtitleConvertTo;
        payload.subtitleEmbed = selection.subtitleEmbed;
        payload.subtitleKeepFile = selection.subtitleKeepFile;
      }
      return payload;
    }

    /**
     * D-137 (F-07): the main process sends a stable CODE, never a sentence to
     * print. An English page used to receive a hard-coded Chinese `reason` and
     * show it verbatim; resolve the refusal in the active locale instead, and
     * keep the raw reason only as a fallback for other failure kinds.
     *
     * D-260: the code -> key mapping lives in the pure display model
     * (`MODEL.enqueueRefusalKey`, §3.0) — the page resolves the key through
     * `t()` and never matches raw codes inline. Unknown codes keep the generic
     * template with the raw `reason` as its honest fallback.
     */
    function enqueueFailureText(result) {
      var code = (result && result.code) ? String(result.code) : '';
      var refusalKey = MODEL.enqueueRefusalKey(code);
      if (refusalKey !== null) return t(refusalKey);
      return t('queue.notify.enqueueFailed', {
        reason: (result && (result.reason || result.message)) || t('queue.notify.ipc')
      });
    }

    /**
     * D-137 (F-06): a NON-blocking verdict is now explained in one line appended
     * to the success toast. Only live IPC carries `support`, so the frozen static
     * previews never see this text and the screenshot baselines stay untouched.
     */
    function precheckNote(support) {
      if (!support || support.blocks === true) return '';
      var key = support.state === 'NO_MEDIA' ? 'queue.precheck.noMediaNotice'
        : support.state === 'TIMEOUT' ? 'queue.precheck.timeoutNotice'
          : (support.state === 'INDETERMINATE' || support.state === 'CANCELLED')
            ? 'queue.precheck.indeterminateNotice' : '';
      return key === '' ? '' : t(key);
    }

    /**
     * D-139 (待改清单 #1/#2): the single-URL pre-check now has a visible
     * lifecycle and a real caller.
     *
     * `URL_SUPPORT_CHECK` existed with a handler and payload validation but no
     * production caller, so the six-state verdict only surfaced AFTER
     * `DOWNLOAD_START` had already enqueued the task. This path asks FIRST:
     *
     *   SUPPORTED / unavailable  -> enqueue exactly as before;
     *   UNSUPPORTED              -> refuse in the active locale, never enqueue;
     *   NO_MEDIA / INDETERMINATE / TIMEOUT / CANCELLED
     *                            -> ask the user before creating a task.
     *
     * `DOWNLOAD_START` keeps its own gate; this is advisory and fail-open. The
     * modal is built on the fly, not declared in `index.html`, so the frozen DOM
     * baselines of the static preview cases stay byte-identical.
     */

    /**
     * T5: the single-URL pre-check is cancellable. The bar is built on the fly
     * (D-139 pattern, never declared in `index.html`) and ONLY in the live
     * pre-check path, so the frozen static baselines never see it. The cancel
     * click fires `URL_SUPPORT_CHECK_CANCEL` with this submission's opaque
     * `operationId` (D-160); the main process aborts ONLY the controllers bound
     * to that id. The outcome comes back through the normal verdict / enqueue
     * reply as `PRECHECK_CANCELLED`, which renders as「已取消，未入队」.
     */
    /**
     * D-160: one opaque id per user submission. `URL_SUPPORT_CHECK` and the
     * `DOWNLOAD_START` gate re-check share it, so the cancel bar stops exactly
     * this submission and can never abort another live dialog's pre-check.
     */
    function newOperationId() {
      return 'pc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    }

    function removePrecheckCancelBar() {
      if (precheckCancelBar !== null) {
        // Same guard as the Star prompt (D-139): a test sandbox's nodes expose
        // `parent`, not `parentNode`, so `!== null` alone still dereferences
        // `undefined` and turns every enqueue reply into an unhandled rejection.
        var parent = precheckCancelBar.parentNode;
        if (parent !== null && parent !== undefined && typeof parent.removeChild === 'function') {
          parent.removeChild(precheckCancelBar);
        }
      }
      precheckCancelBar = null;
    }

    function showPrecheckCancelBar() {
      if (precheckCancelBar !== null) return;
      // A page without a real <body> (static preview / test sandbox) cannot
      // host the bar; the cancel capability simply stays invisible there.
      if (!doc.body || typeof doc.body.appendChild !== 'function') return;
      var bar = doc.createElement('div');
      bar.setAttribute('id', 'queue-precheck-bar');
      bar.setAttribute('role', 'status');
      bar.setAttribute('style', 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);'
        + 'display:flex;align-items:center;gap:12px;padding:10px 16px;border-radius:8px;'
        + 'background:var(--ytvdlt-surface, #fff);color:inherit;'
        + 'box-shadow:0 4px 16px rgba(0,0,0,0.18);z-index:60;');
      var text = doc.createElement('span');
      text.setAttribute('id', 'queue-precheck-bar-text');
      text.textContent = t('queue.precheck.checking');
      var stop = doc.createElement('button');
      stop.setAttribute('type', 'button');
      stop.setAttribute('id', 'queue-precheck-cancel');
      stop.textContent = t('queue.precheck.cancel');
      stop.addEventListener('click', function () {
        singlePrecheckCancelled = true;
        stop.setAttribute('disabled', 'disabled');
        text.textContent = t('queue.precheck.cancelling');
        call('URL_SUPPORT_CHECK_CANCEL', { operationId: currentPrecheckOperationId });
      });
      bar.appendChild(text);
      bar.appendChild(stop);
      doc.body.appendChild(bar);
      precheckCancelBar = bar;
    }

    function needsPrecheckConfirm(verdict) {
      if (!verdict || verdict.blocks === true) return false;
      // A build without the capability must behave exactly like the old path.
      if (verdict.code === 'PREVIEW_UNAVAILABLE') return false;
      var state = String(verdict.state || '');
      // T5: a cancelled check is the user saying "stop", not a site verdict to
      // reason about. It must NEVER offer "add it anyway" — that would enqueue
      // behind the user's back when the cancel came from another live view.
      if (verdict.code === 'PRECHECK_CANCELLED' || state === 'CANCELLED') return false;
      return state === 'NO_MEDIA' || state === 'INDETERMINATE' || state === 'TIMEOUT';
    }

    function precheckConfirmReason(verdict) {
      var state = String((verdict && verdict.state) || '');
      if (state === 'NO_MEDIA') return t('queue.precheck.confirm.noMedia');
      if (state === 'TIMEOUT') return t('queue.precheck.confirm.timeout');
      return t('queue.precheck.confirm.indeterminate');
    }

    function closePrecheckConfirm() {
      if (precheckConfirm !== null && precheckConfirm.parentNode !== null) {
        precheckConfirm.parentNode.removeChild(precheckConfirm);
      }
      precheckConfirm = null;
    }

    function showPrecheckConfirm(verdict, onContinue) {
      closePrecheckConfirm();
      var backdrop = doc.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');

      var modal = doc.createElement('div');
      modal.className = 'modal';

      var title = doc.createElement('h2');
      title.textContent = t('queue.precheck.confirm.title');

      var message = doc.createElement('p');
      message.textContent = precheckConfirmReason(verdict);

      var actions = doc.createElement('div');
      actions.className = 'modal-actions';

      var cancel = doc.createElement('button');
      cancel.type = 'button';
      cancel.textContent = t('queue.precheck.confirm.cancel');
      cancel.addEventListener('click', function () {
        closePrecheckConfirm();
        enqueueing = false;
      });

      var proceed = doc.createElement('button');
      proceed.type = 'button';
      proceed.className = 'primary';
      proceed.textContent = t('queue.precheck.confirm.continue');
      proceed.addEventListener('click', function () {
        closePrecheckConfirm();
        onContinue();
      });

      actions.appendChild(cancel);
      actions.appendChild(proceed);
      modal.appendChild(title);
      modal.appendChild(message);
      modal.appendChild(actions);
      backdrop.appendChild(modal);
      doc.body.appendChild(backdrop);
      precheckConfirm = backdrop;
      proceed.focus();
    }

    /** The actual enqueue, shared by the direct and the confirmed path. */
    function startDownload(payload) {
      call('DOWNLOAD_START', payload).then(function (result) {
        enqueueing = false;
        // T5: the enqueue reply ends the cancellable pre-check window; if a
        // cancel landed here it answers PRECHECK_CANCELLED below.
        removePrecheckCancelBar();
        // A one-shot ticket is spent on success; a dead ticket must be forgotten
        // so the next download does not silently repeat a stale subtitle choice.
        // D-301: the picker is page-owned — reached through the accessor.
        var picker = ctx.getSubtitlePicker();
        var subtitleMessage = picker === null ? null : picker.onEnqueueResult(result);
        if (subtitleMessage !== null) {
          notify(subtitleMessage);
          return;
        }
        if (!result || result.accepted !== true || result.enqueued !== true) {
          notify(enqueueFailureText(result));
          return;
        }
        var field = doc.getElementById('queue-url');
        if (field !== null) field.value = '';
        if (picker !== null) picker.onUrlChanged('');
        var note = precheckNote(result.support);
        notify(t('queue.notify.enqueued', { n: Array.isArray(result.taskIds) ? result.taskIds.length : 0 })
          + (note === '' ? '' : ' · ' + note));
        refresh();
      });
    }

    function enqueueSingleDownload(url) {
      if (enqueueing) return;
      if (!/^https?:\/\//i.test(url)) {
        notify(t('queue.notify.invalidUrl'));
        return;
      }
      var payload = downloadPayload(url);
      if (payload === null) return;
      // D-160: bind both pre-checks of this submission to ONE cancellation scope.
      currentPrecheckOperationId = newOperationId();
      payload.operationId = currentPrecheckOperationId;
      enqueueing = true;

      // No bridge = static preview; keep the byte-identical legacy path.
      // D-301: same predicate, injected (no bridge read inside the module).
      if (!ctx.isLive()) {
        notify(t('queue.notify.enqueuing'));
        startDownload(payload);
        return;
      }

      notify(t('queue.precheck.checking'));
      // T5: the check window shows the runtime cancel bar (live only).
      singlePrecheckCancelled = false;
      showPrecheckCancelBar();
      call('URL_SUPPORT_CHECK', {
        url: url, operationId: currentPrecheckOperationId,
      }).then(function (verdict) {
        if (singlePrecheckCancelled) {
          // The user pressed stop: the verdict (a CANCELLED state) is not a gate
          // judgement — nothing may be enqueued behind their back.
          enqueueing = false;
          removePrecheckCancelBar();
          notify(t('queue.precheck.cancelled'));
          return;
        }
        // D-160: a CANCELLED verdict still terminates here (no confirm modal, no
        // DOWNLOAD_START, no task). With per-submission scopes it can now only
        // come from THIS submission's own cancel, but keeping the verdict as the
        // authority preserves the fail-closed rule if a signal is aborted by any
        // other means (e.g. a process-level shutdown).
        if (verdict && (verdict.code === 'PRECHECK_CANCELLED' || verdict.state === 'CANCELLED')) {
          enqueueing = false;
          removePrecheckCancelBar();
          notify(t('queue.precheck.cancelled'));
          return;
        }
        if (verdict && verdict.blocks === true) {
          enqueueing = false;
          removePrecheckCancelBar();
          notify(enqueueFailureText(verdict));
          return;
        }
        if (needsPrecheckConfirm(verdict)) {
          // The modal takes over; the bar must not sit behind it.
          removePrecheckCancelBar();
          showPrecheckConfirm(verdict, function () { startDownload(payload); });
          return;
        }
        // The bar stays up through DOWNLOAD_START, whose own gate re-check is
        // cancellable too; startDownload() removes it when the reply arrives.
        startDownload(payload);
      }).catch(function () {
        // A pre-check that cannot answer must never block a download (fail-open).
        removePrecheckCancelBar();
        startDownload(payload);
      });
    }

    /**
     * Auto-detect a playlist URL on paste/submit. Everything else keeps the
     * byte-identical single-download path above; a failed probe can still fall
     * back to it from inside the selector.
     */
    function startRealDownload(url) {
      if (enqueueing) return;
      // D-301: the playlist selector is page-owned — reached through the
      // accessor.
      var playlist = ctx.getPlaylistImport();
      if (playlist !== null && typeof playlist.isPlaylistLike === 'function'
        && playlist.isPlaylistLike(url)) {
        playlist.open(url);
        return;
      }
      enqueueSingleDownload(url);
    }

    /** D-301: snapshot of the state this controller owns (it used to be page
     *  state) — for tests and the smoke driver. */
    function state() {
      return {
        enqueueing: enqueueing,
        cancelled: singlePrecheckCancelled,
        operationId: currentPrecheckOperationId,
        cancelBarOpen: precheckCancelBar !== null,
        confirmOpen: precheckConfirm !== null
      };
    }

    /** D-301 (业主任务书规则 2): dismiss the two transient overlays. The
     *  controller owns no page-lifetime timer or listener — the dialogs'
     *  listeners die with their dynamically created nodes. */
    function dispose() {
      closePrecheckConfirm();
      removePrecheckCancelBar();
    }

    return {
      downloadPayload: downloadPayload,
      enqueueSingleDownload: enqueueSingleDownload,
      startRealDownload: startRealDownload,
      state: state,
      dispose: dispose
    };
  };
})(typeof window === 'undefined' ? this : window);
