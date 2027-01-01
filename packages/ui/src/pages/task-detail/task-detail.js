/**
 * task-detail.js — M4-6 任务详情页（零依赖静态页）。
 *
 * 七个操作按钮与 `TaskDetailAction` 一一对应：
 *   open-file / open-folder / copy-url / copy-error-report / cancel / remove / retry
 *
 * 页面只产出动作 JSON，真正的执行在主进程（`TaskDetailService`）——这样
 * UI 永远不直接碰 `node:fs` / `child_process` / `electron`。
 */
(function (global) {
  'use strict';
  var doc = global.document;

  var SAMPLE = {
    id: 't1',
    state: 'Error',
    percent: 42,
    errorCode: 'HTTP_403',
    artifacts: ['C:/V/fixture.mp4'],
    url: 'https://example.org/v?token=***'
  };

  // D-383: pause / resume are live-only actions; the static file:// fixture
  // keeps its frozen seven-button DOM (the two buttons are injected below only
  // when a real bridge is present).
  var ACTIONS = ['open-file', 'open-folder', 'copy-url', 'copy-error-report', 'cancel',
    'pause', 'resume', 'remove', 'retry'];

  function param(name, fallback) {
    var match = new RegExp('[?&]' + name + '=([^&]*)').exec(global.location ? global.location.search : '');
    return match === null ? fallback : decodeURIComponent(match[1]);
  }

  function task() {
    var injected = global.__YTVDLT_TASK__;
    if (injected && typeof injected.id === 'string') return injected;
    return SAMPLE;
  }

  /**
   * Which buttons are usable for a given task (mirrors the service rules).
   * Two branches, exactly like queue.js `actionsFor` (D-76): live mode must
   * offer only what the backend can actually do. D-146: `TaskQueue.cancel()`
   * has a cancellable handle for the download stage alone (registered by
   * `executeDownload()`), so during FetchingInfo / ReadyWithInfo a cancel has
   * nothing to kill and returns false — arming the button there would only
   * produce a refusal. Live mode therefore keeps cancel for Running / Queued
   * (the queue page's rule). The static fixture branch keeps the legacy rule
   * verbatim: the frozen file:// screenshot baseline must stay byte-identical.
   */
  function availability(model, liveMode) {
    var running = model.state === 'Running' || model.state === 'FetchingInfo';
    var retryable = model.state === 'Error' || model.state === 'Canceled';
    if (liveMode === true) {
      // D-76 / D-146 / D-162 / D-164 / D-209: same branch shape and cancel rule
      // as queue.js — Running (transfer handle), FetchingInfo (probe handle
      // since D-162), ReadyWithInfo (D-200 records a handle-less cancel and the
      // run consumes it before spawning) and a FIFO-parked task (`pending`).
      // D-209: a snapshot-restored `Idle` / `ReadyWithInfo` record is parked in
      // no queue at all; `restart()` accepts both states (D-199), so this page
      // offers retry for "not pending, not started" exactly like the queue card.
      var restored = model.pending !== true
        && (model.state === 'Idle' || model.state === 'ReadyWithInfo');
      var pausableStage = model.stage !== 'merging' && model.stage !== 'postprocess'
        && model.stage !== 'verifying';
      return {
        'open-file': Array.isArray(model.artifacts) && model.artifacts.length > 0,
        'open-folder': Array.isArray(model.artifacts) && model.artifacts.length > 0,
        'copy-url': true,
        'copy-error-report': typeof model.errorCode === 'string' && model.errorCode.length > 0,
        cancel: model.state === 'Running' || model.state === 'FetchingInfo'
          || model.state === 'ReadyWithInfo' || model.pending === true || model.state === 'Paused',
        // D-383: pause only in the real transfer stage; resume only while Paused.
        pause: model.state === 'Running' && pausableStage,
        resume: model.state === 'Paused',
        remove: !running,
        retry: retryable || restored
      };
    }
    return {
      'open-file': Array.isArray(model.artifacts) && model.artifacts.length > 0,
      'open-folder': Array.isArray(model.artifacts) && model.artifacts.length > 0,
      'copy-url': true,
      'copy-error-report': typeof model.errorCode === 'string' && model.errorCode.length > 0,
      cancel: running || model.state === 'ReadyWithInfo',
      remove: !running,
      retry: retryable
    };
  }

  function emit(action, model) {
    doc.getElementById('ytvdlt-output').textContent = JSON.stringify({
      action: action,
      taskId: model.id,
      accepted: availability(model, live)[action] === true
    }, null, 2);
  }

  // D-76: real mode. The page used to render a fixture record and only write
  // `{action, taskId}` into a <pre>; with the preload bridge present it now
  // loads `TASK_DETAIL` for ?taskId= and executes the seven actions through
  // `TASK_ACTION`. The file:// screenshot path keeps the fixture rendering.
  var bridge = global.ytvdltBridge && typeof global.ytvdltBridge.invoke === 'function'
    ? global.ytvdltBridge : null;
  var wanted = param('taskId', '');
  var live = bridge !== null && wanted !== '';
  // D-77: the preload whitelists wire strings, not the symbolic names.
  var CABLE = { TASK_DETAIL: 'ytvdlt:task:detail', TASK_ACTION: 'ytvdlt:task:action' };

  function invoke(channel, payload) {
    // D-190: `bridge` is frozen at import time and `invoke()` is only reachable
    // from the live paths, where it is non-null. The dead null branch is gone;
    // the surrounding try/catch still normalises a throwing bridge.
    try {
      return Promise.resolve(bridge.invoke(CABLE[channel] || channel, payload || {})).catch(function (error) {
        return { ok: false, message: String(error && error.message ? error.message : error) };
      });
    } catch (error) {
      return Promise.resolve({ ok: false, message: String(error) });
    }
  }

  var current = { model: live ? null : task(), enabled: {} };

  function paint(model) {
    current.model = model;
    current.enabled = availability(model, live);
    doc.getElementById('detail-id').textContent = model.id;
    doc.getElementById('detail-state').textContent = model.state;
    doc.getElementById('detail-progress').textContent = typeof model.percent === 'number' ? model.percent + '%' : '—';
    doc.getElementById('detail-code').textContent = model.errorCode || '—';
    doc.getElementById('detail-artifacts').textContent = (model.artifacts || []).join('\n') || '—';
    doc.getElementById('detail-url').textContent = model.url;
    doc.getElementById('ytvdlt-task-detail').setAttribute('data-state', String(model.state).toLowerCase());
    var retryLabel = doc.getElementById('detail-auto-retry-label');
    var retryValue = doc.getElementById('detail-auto-retry');
    var retryText = autoRetryText(model);
    if (retryValue !== null) {
      retryValue.textContent = retryText || '';
      retryValue.setAttribute('hidden', retryText === null ? 'true' : 'false');
      if (retryText === null) retryValue.removeAttribute('data-auto-retry');
      else retryValue.setAttribute('data-auto-retry', model.autoRetry.phase);
      if (retryLabel !== null) retryLabel.setAttribute('hidden', retryText === null ? 'true' : 'false');
    }
    scheduleAutoRetryRefresh(model);
    ACTIONS.forEach(function (action) {
      var node = doc.querySelector('[data-action="' + action + '"]');
      if (node === null) return;
      node.setAttribute('aria-disabled', availability(model, live)[action] ? 'false' : 'true');
    });
  }

  function showMissing(show) {
    var rootNode = doc.getElementById('ytvdlt-task-detail');
    var body = doc.getElementById('detail-body');
    var actionsBox = doc.getElementById('detail-actions');
    var emptyBox = doc.getElementById('detail-empty');
    if (show) {
      if (autoRetryTimer !== null) { global.clearTimeout(autoRetryTimer); autoRetryTimer = null; }
      if (rootNode) rootNode.setAttribute('data-state', 'empty');
      if (body) body.setAttribute('hidden', 'true');
      if (actionsBox) actionsBox.setAttribute('hidden', 'true');
      if (emptyBox) emptyBox.setAttribute('hidden', 'false');
      return;
    }
    if (body) body.setAttribute('hidden', 'false');
    if (actionsBox) actionsBox.setAttribute('hidden', 'false');
    if (emptyBox) emptyBox.setAttribute('hidden', 'true');
    if (rootNode) rootNode.setAttribute('data-state', String(current.model.state).toLowerCase());
  }

  function load(taskId) {
    invoke('TASK_DETAIL', { taskId: taskId }).then(function (result) {
      if (!result || result.found !== true || !result.task) { showMissing(true); return; }
      // Paint BEFORE revealing the body: `showMissing(false)` reads the current
      // model to restore `data-state`, and in live mode it is null until now.
      paint(result.task);
      showMissing(false);
    });
  }

  /**
   * D-251: 动作反馈不再住在一个永远空着的黑框里。`index.html` 的
   * `<pre id="ytvdlt-output">{}</pre>` 是 file:// 截图基线的调试占位，live 模式
   * 启动即隐藏；反馈到达时才以主题化状态条显现：成功走 `--ok` 左边条 + 软底，
   * 失败走 `--danger`，正文语义与旧版逐字一致。样式经 setAttribute('style')
   * 注入（display:block 同时压过 UA 对 [hidden="false"] 的原生隐藏），fixture
   * 分支在此提前返回——静态基线的 DOM 与外观逐字节不变。
   */
  function presentOutput(text, ok) {
    var output = doc.getElementById('ytvdlt-output');
    if (output === null) return;
    output.textContent = text;
    if (!live) return;
    output.setAttribute('hidden', 'false');
    output.setAttribute('style', [
      'margin:12px 0 0', 'padding:10px 12px', 'border-radius:8px',
      'border:1px solid var(--line,#d5dde5)',
      ok
        ? 'border-left:3px solid var(--ok,#1c7a48);background:color-mix(in srgb, var(--ok,#1c7a48) 12%, var(--panel,#fff))'
        : 'border-left:3px solid var(--danger,#b1283a);background:color-mix(in srgb, var(--danger,#b1283a) 10%, var(--panel,#fff))',
      'display:block', 'font-size:12px', 'line-height:1.6',
      'color:var(--ink,#111827)', 'white-space:pre-wrap',
      'max-height:220px', 'overflow:auto',
    ].join(';'));
  }

  function runAction(action, withFiles) {
    var payload = { taskId: current.model.id, action: action };
    // D-87: `withFiles` is interpreted by the main process, which moves the
    // task's artifacts to the OS Recycle Bin before dropping the record.
    if (withFiles === true) payload.withFiles = true;
    invoke('TASK_ACTION', payload).then(function (result) {
      var ok = result && result.ok === true;
      presentOutput(
        ok
          ? '已执行：' + action + (result && result.clipboardText ? '（已复制到剪贴板）' : '')
          : '「' + action + '」未执行：' + ((result && (result.message || result.code)) || '未知原因'),
        ok
      );
      if (!ok) return;
      if (action === 'remove') { global.location.href = queueUrl(); return; }
      load(current.model.id);
    });
  }

  /** D-114: leave through the nav helper so `lang` / `v` survive the hop. */
  function queueUrl() {
    var nav = global.YTVDLTNav;
    if (nav && typeof nav.pageUrl === 'function') return nav.pageUrl('queue');
    return '../queue/index.html';
  }

  /**
   * D-80: the detail page had no way back — opening it from the queue made the
   * window un-navigable (no menu, no history control). The link is injected in
   * live mode only, so the file:// screenshot baselines keep their exact DOM.
   */
  function installBackLink() {
    var host = doc.getElementById('ytvdlt-task-detail');
    if (host === null || doc.getElementById('detail-back') !== null) return;
    var back = doc.createElement('button');
    back.id = 'detail-back';
    back.type = 'button';
    back.setAttribute('data-action', 'back');
    back.textContent = '← 返回队列';
    back.style.cssText = [
      'margin:0 0 12px', 'padding:6px 12px', 'font-size:13px', 'cursor:pointer',
      'border:1px solid #d1d5db', 'border-radius:6px', 'background:#ffffff', 'color:#111827',
    ].join(';');
    back.addEventListener('click', function () {
      if (global.history && global.history.length > 1) { global.history.back(); return; }
      global.location.href = queueUrl();
    });
    host.insertBefore(back, host.firstChild);
  }

  /**
   * D-87: the old "删除" button removed the record without saying whether the
   * downloaded file stays. The confirmation is injected in live mode ONLY, so
   * the file:// screenshot baselines keep their exact DOM (same technique as
   * installBackLink, D-80).
   */
  function tt(key, params) {
    return global.YTVDLT && global.YTVDLT.i18n ? global.YTVDLT.i18n.t(key, params) : key;
  }

  /** D-381: auto-retry copy — same keys as the queue card; null = paint nothing. */
  function autoRetryText(model) {
    var info = model && model.autoRetry;
    if (!info) return null;
    if (info.phase === 'requeueing') return tt('queue.autoRetry.requeueing');
    if (info.phase === 'exhausted') return tt('queue.autoRetry.exhausted');
    if (info.phase !== 'waiting') return null;
    return tt('queue.autoRetry.waiting', {
      attempt: info.attempt, max: info.maxAttempts,
      seconds: Math.max(0, Math.ceil((info.remainingMs || 0) / 1000))
    });
  }

  /** D-381: live-only row — the file:// fixture baseline keeps its exact nodes. */
  function installAutoRetryRow() {
    if (doc.getElementById('detail-auto-retry') !== null) return;
    var host = doc.getElementById('detail-body');
    if (host === null || typeof host.appendChild !== 'function') return;
    var label = doc.createElement('dt');
    label.id = 'detail-auto-retry-label';
    label.textContent = tt('detail.autoRetry.label');
    var value = doc.createElement('dd');
    value.id = 'detail-auto-retry';
    value.setAttribute('hidden', 'true');
    host.appendChild(label);
    host.appendChild(value);
  }

  /** D-383: live-only pause / resume buttons — injected before the binding
   *  loop runs, so the shared ACTIONS wiring below picks them up. The static
   *  file:// fixture never gains these nodes (frozen baseline). */
  function installPauseResumeButtons() {
    if (doc.querySelector('[data-action="pause"]') !== null) return;
    var box = doc.getElementById('detail-actions');
    if (box === null || typeof doc.createElement !== 'function') return;
    var anchor = doc.querySelector('[data-action="cancel"]');
    ['pause', 'resume'].forEach(function (action) {
      var button = doc.createElement('button');
      button.setAttribute('type', 'button');
      button.setAttribute('data-action', action);
      button.textContent = tt('detail.' + action);
      var inserted = false;
      if (anchor !== null && anchor.parentNode === box && typeof box.insertBefore === 'function') {
        box.insertBefore(button, anchor);
        inserted = true;
      }
      if (!inserted && typeof box.appendChild === 'function') box.appendChild(button);
    });
  }

  var autoRetryTimer = null;
  function scheduleAutoRetryRefresh(model) {
    if (autoRetryTimer !== null) { global.clearTimeout(autoRetryTimer); autoRetryTimer = null; }
    if (!live || !model || !model.autoRetry || model.autoRetry.phase !== 'waiting') return;
    var wait = typeof model.autoRetry.remainingMs === 'number' ? model.autoRetry.remainingMs : 1000;
    autoRetryTimer = global.setTimeout(function () {
      autoRetryTimer = null;
      load(current.model.id);
    }, Math.max(250, Math.min(1000, wait + 50)));
  }

  function setModalHidden(node, hidden) {
    if (node !== null) node.setAttribute('hidden', hidden ? 'true' : 'false');
  }

  function buildRemoveDialog() {
    var wrap = doc.createElement('div');
    wrap.id = 'detail-remove-modal';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:80', 'display:flex',
      'align-items:center', 'justify-content:center',
      'background:rgba(12,22,34,.48)', 'padding:20px'
    ].join(';');
    var box = doc.createElement('div');
    box.style.cssText = [
      'width:min(440px,100%)', 'padding:20px 22px', 'border-radius:12px',
      'background:var(--panel,#fff)', 'color:var(--ink,#111827)',
      'border:1px solid var(--line,#d5dde5)', 'box-shadow:0 20px 60px rgba(10,20,32,.32)'
    ].join(';');
    var heading = doc.createElement('h2');
    heading.style.cssText = 'margin:0 0 8px;font-size:17px;';
    heading.textContent = tt('queue.delete.title');
    var message = doc.createElement('p');
    message.style.cssText = 'margin:0 0 10px;font-size:13px;line-height:1.6;color:var(--muted,#5c6b7a);';
    message.textContent = tt('queue.delete.message');
    var note = doc.createElement('p');
    note.style.cssText = 'margin:0 0 16px;padding:8px 10px;font-size:11px;border-radius:6px;background:var(--accent-soft,#e5f0ff);';
    note.textContent = tt('queue.delete.filesHint');
    var actions = doc.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;';
    var make = function (label, style, handler) {
      var button = doc.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.style.cssText = 'height:32px;padding:0 14px;font-size:12px;border-radius:6px;cursor:pointer;' + style;
      button.addEventListener('click', handler);
      actions.appendChild(button);
      return button;
    };
    var base = 'border:1px solid var(--line,#d5dde5);background:var(--panel,#fff);color:var(--ink,#111827);';
    make(tt('queue.delete.cancel'), base, function () { setModalHidden(wrap, true); });
    make(tt('queue.delete.onlyHistory'),
      'border:1px solid var(--accent,#1d63b8);background:var(--accent,#1d63b8);color:#ffffff;font-weight:700;',
      function () { setModalHidden(wrap, true); runAction('remove'); });
    make(tt('queue.delete.withFiles'),
      'border:1px solid var(--danger,#b1283a);background:var(--danger,#b1283a);color:#ffffff;font-weight:700;',
      function () { setModalHidden(wrap, true); runAction('remove', true); });
    box.appendChild(heading);
    box.appendChild(message);
    box.appendChild(note);
    box.appendChild(actions);
    wrap.appendChild(box);
    setModalHidden(wrap, true);
    wrap.addEventListener('click', function (event) {
      if (event && event.target === wrap) setModalHidden(wrap, true);
    });
    doc.body.appendChild(wrap);
    return wrap;
  }

  function openRemoveDialog() {
    var modal = doc.getElementById('detail-remove-modal');
    if (modal === null) modal = buildRemoveDialog();
    setModalHidden(modal, false);
  }

  if (!live) paint(current.model);

  // D-141: in live mode the fixture is never shown. `index.html` ships the
  // fixture values because the screenshot baseline depends on them, so a live
  // load blanks them until `TASK_DETAIL` answers — a fake "t1 / Error / 42%"
  // must not flash on every navigation (language switches reload the page).
  function blankFixture() {
    ['detail-id', 'detail-state', 'detail-progress', 'detail-code', 'detail-artifacts', 'detail-url']
      .forEach(function (id) {
        var node = doc.getElementById(id);
        if (node !== null) node.textContent = '—';
      });
    var host0 = doc.getElementById('ytvdlt-task-detail');
    if (host0 !== null) host0.setAttribute('data-state', 'loading');
    ACTIONS.forEach(function (action) {
      var node = doc.querySelector('[data-action="' + action + '"]');
      if (node !== null) node.setAttribute('aria-disabled', 'true');
    });
  }
  if (live) installAutoRetryRow();
  if (live) installPauseResumeButtons();
  if (live) blankFixture();

  // D-251: live 模式把静态 `{}` 调试框（file:// 截图基线占位）收起来——平时不再
  // 迎面一个突兀的空黑框；按钮反馈到达时才由 presentOutput 以主题化状态条显现。
  // fixture 分支（无桥）不进这里，静态基线的 DOM 逐字节不变。
  if (live) {
    var outputBox = doc.getElementById('ytvdlt-output');
    if (outputBox !== null) outputBox.setAttribute('hidden', 'true');
  }

  ACTIONS.forEach(function (action) {
    var button = doc.querySelector('[data-action="' + action + '"]');
    if (button === null) return;
    button.addEventListener('click', function () {
      if (!current.enabled[action]) return;
      if (live) {
        if (action === 'remove') { openRemoveDialog(); return; }
        runAction(action);
        return;
      }
      emit(action, current.model);
    });
  });

  // Applied last: the missing-task state must win over the record's own state.
  var missing = param('empty', '0') === '1';
  if (missing) showMissing(true);
  else if (live) load(wanted);
  if (live) installBackLink();

  global.YTVDLTDetail = { availability: availability, actions: ACTIONS, live: live, current: current };
})(typeof window === 'undefined' ? this : window);
