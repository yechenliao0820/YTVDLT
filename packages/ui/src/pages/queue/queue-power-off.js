/**
 * queue-power-off.js — D-324 · "全部完成后关机" control on the queue page.
 *
 * Independent top-level factory (`YTVDLTQueuePowerOff`), same shape as the
 * P3–P6 controllers: it owns its own DOM, its own poll timer and its own
 * rendering, and the page only hands it `{doc, t, call, isLive, notify}`.
 *
 * Two deliberate choices:
 *   1. **Live-only, created at runtime** (D-139 / handbook pit 30). The
 *      control is appended to `#queue-tools` only when a preload bridge exists,
 *      so the frozen static screenshot baselines (and their pixel counts) are
 *      untouched — no `--update-baselines`, no HTML edit.
 *   2. **Polling, not a push channel** (same rule as APP_UPDATE_STATUS /
 *      COMPONENT_STATUS, handbook §5.6). The main process owns the countdown;
 *      this page only reads `POWER_OFF_STATUS`. A push channel would add a
 *      listener that can leak without a teardown — a poll cannot.
 *
 * The renderer never chooses the command: it sends `{armed, seconds}` where
 * `seconds` must be one of the four allowlisted lengths.
 */
(function (global) {
  'use strict';

  function later(fn, ms) {
    // Real renderer: window.setTimeout. Import-based unit harness: the fake
    // window has no timers, so fall back to the Node global (vitest fake
    // timers patch it either way).
    if (typeof global.setTimeout === 'function') return global.setTimeout(fn, ms);
    return setTimeout(fn, ms);
  }

  function cancelLater(handle) {
    if (typeof global.clearTimeout === 'function') global.clearTimeout(handle);
    else clearTimeout(handle);
  }

  global.YTVDLTQueuePowerOff = function createQueuePowerOff(ctx) {
    var doc = ctx.doc;
    var t = ctx.t;
    var invokeBridge = ctx.call;
    var CHANNELS = {
      status: 'ytvdlt:powerOff:status',
      arm: 'ytvdlt:powerOff:arm'
    };
    var SECONDS = [30, 60, 120, 300];
    var DEFAULT_SECONDS = 60;

    // Mirrors the main process status DTO; `supported:false` until the first
    // reply so a dead build never paints a live-looking checkbox.
    var state = {
      supported: true, armed: false, phase: 'idle', secondsLeft: 0, reason: '', failedTasks: 0
    };
    var nodes = { label: null, box: null, seconds: null, status: null, cancel: null };
    var timer = null;
    var lastNotice = '';
    var installed = false;

    function schedule() {
      if (timer !== null) { cancelLater(timer); timer = null; }
      var delay = state.phase === 'counting' ? 1000 : (state.armed ? 2000 : 5000);
      timer = later(function () { timer = null; refresh(); }, delay);
    }

    function noteOnce(text) {
      if (text === '' || text === lastNotice) return;
      lastNotice = text;
      if (typeof ctx.notify === 'function') ctx.notify(text);
    }

    /** Countdown / terminal copy. Returns '' when the row stays silent. */
    function statusText() {
      if (state.phase === 'counting') {
        return t('queue.powerOff.counting', { n: Math.max(0, state.secondsLeft) });
      }
      if (state.phase === 'done') return t('queue.powerOff.done');
      if (state.phase === 'canceled') {
        if (state.reason === 'failed') return t('queue.powerOff.failed', { n: state.failedTasks });
        if (state.reason === 'new-task') return t('queue.powerOff.newTask');
        if (state.reason === 'quit') return '';
        if (state.reason === 'unavailable') return t('queue.powerOff.unavailable');
        return t('queue.powerOff.canceled');
      }
      return '';
    }

    function render() {
      if (!installed) return;
      nodes.box.checked = state.armed === true;
      nodes.box.disabled = state.supported !== true || state.phase === 'counting';
      nodes.seconds.disabled = nodes.box.disabled;
      var counting = state.phase === 'counting';
      nodes.cancel.hidden = !counting;
      var text = state.supported === true
        ? statusText()
        : t('queue.powerOff.unsupported');
      nodes.status.textContent = text;
      nodes.status.hidden = text === '';
      if (state.phase === 'canceled' || state.phase === 'done') noteOnce(text);
    }

    function apply(result) {
      if (!result || typeof result !== 'object' || result.ok === false) {
        state.supported = false;
        render();
        schedule();
        return;
      }
      state.supported = result.supported === true;
      state.armed = result.armed === true;
      state.phase = typeof result.phase === 'string' ? result.phase : 'idle';
      state.secondsLeft = typeof result.secondsLeft === 'number' ? result.secondsLeft : 0;
      state.reason = typeof result.reason === 'string' ? result.reason : '';
      state.failedTasks = typeof result.failedTasks === 'number' ? result.failedTasks : 0;
      // A fresh countdown (or a fresh arm) may follow a notice the user has
      // already seen; clearing the dedupe key keeps the NEXT one visible.
      if (state.phase === 'idle') lastNotice = '';
      render();
      schedule();
    }

    function refresh() {
      var pending = invokeBridge(CHANNELS.status, {});
      if (pending === null) { state.supported = false; render(); return; }
      Promise.resolve(pending).then(apply, function () {
        // D-335: 传输失败 ≠「系统不支持」。保守地先关掉控件，但**必须重排轮询**——
        // 旧实现在这里停表，一次瞬时 IPC 抖动会让控件一直停在「不支持」直到重开页面。
        state.supported = false;
        render();
        schedule();
      });
    }

    function send(armed) {
      var payload = { armed: armed };
      if (armed) payload.seconds = Number(nodes.seconds.value) || DEFAULT_SECONDS;
      var pending = invokeBridge(CHANNELS.arm, payload);
      if (pending === null) return;
      Promise.resolve(pending).then(apply, function () {
        state.supported = false;
        render();
        schedule();
      });
    }

    function build() {
      var host = doc.getElementById('queue-tools');
      if (host === null) return false;

      var label = doc.createElement('label');
      var box = doc.createElement('input');
      box.type = 'checkbox';
      box.id = 'queue-power-off';
      var caption = doc.createElement('span');
      caption.textContent = t('queue.powerOff.label');
      label.appendChild(box);
      label.appendChild(caption);

      var seconds = doc.createElement('select');
      seconds.id = 'queue-power-off-seconds';
      seconds.setAttribute('aria-label', t('queue.powerOff.secondsLabel'));
      SECONDS.forEach(function (value) {
        var option = doc.createElement('option');
        option.value = String(value);
        option.textContent = t('queue.powerOff.seconds', { n: value });
        if (value === DEFAULT_SECONDS) option.selected = true;
        seconds.appendChild(option);
      });

      var status = doc.createElement('span');
      status.className = 'tools-hint';
      status.id = 'queue-power-off-status';
      status.hidden = true;

      var cancel = doc.createElement('button');
      cancel.type = 'button';
      cancel.id = 'queue-power-off-cancel';
      cancel.textContent = t('queue.powerOff.cancelButton');
      cancel.hidden = true;

      box.addEventListener('change', function () {
        // While counting the box is disabled; the guard covers a programmatic
        // tick so a stray change event can never re-arm silently.
        if (state.phase === 'counting') { render(); return; }
        send(box.checked === true);
      });
      cancel.addEventListener('click', function () { send(false); });

      host.appendChild(label);
      host.appendChild(seconds);
      host.appendChild(status);
      host.appendChild(cancel);
      nodes = { label: label, box: box, seconds: seconds, status: status, cancel: cancel };
      return true;
    }

    function install() {
      // Static screenshot previews have no bridge and must stay byte-identical:
      // no bridge, no control, no DOM change, no timer.
      if (typeof ctx.isLive === 'function' && ctx.isLive() !== true) return false;
      if (installed) return true;
      if (!build()) return false;
      installed = true;
      render();
      refresh();
      return true;
    }

    function dispose() {
      if (timer !== null) { cancelLater(timer); timer = null; }
      installed = false;
    }

    return {
      install: install,
      refresh: refresh,
      state: function () {
        return {
          supported: state.supported,
          armed: state.armed,
          phase: state.phase,
          secondsLeft: state.secondsLeft,
          reason: state.reason,
          failedTasks: state.failedTasks
        };
      },
      dispose: dispose
    };
  };
})(typeof window === 'undefined' ? this : window);
