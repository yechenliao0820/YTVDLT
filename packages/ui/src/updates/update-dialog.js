/**
 * update-dialog.js — "发现新版本" 弹窗（0.2.1, D-93）。
 *
 * Loaded by BOTH the queue page and the settings page (like `about.js`), because
 * the startup check can finish while either page is on screen. No bundler, no
 * imports, no `innerHTML` for remote text: the release notes come from a JSON
 * document and are therefore rendered with `textContent` only.
 *
 * State comes from the main process (`ytvdlt:appUpdate:status`), which is a
 * pure in-memory read — polling it costs nothing and keeps this file free of
 * any "download progress" bookkeeping of its own.
 */
(function (global) {
  'use strict';
  var doc = global.document;
  var CH_STATUS = 'ytvdlt:appUpdate:status';
  var CH_ACTION = 'ytvdlt:appUpdate:action';
  var DISMISS_KEY = 'ytvdlt.update.dismissed';
  var POLL_MS = 4000;
  /** D-141: while bytes are moving, 4 s looks like "nothing is happening". */
  var POLL_DOWNLOAD_MS = 800;

  var state = null;
  var nodes = null;
  var busy = false;
  var downloadPending = false;
  var cancelling = false;
  var actionVersion = 0;
  /** D-371: last action failure text; kept until the next action or close. */
  var actionError = '';

  function t(key, params) {
    return global.YTVDLT && global.YTVDLT.i18n ? global.YTVDLT.i18n.t(key, params) : key;
  }

  function bridge() {
    var candidate = global.ytvdltBridge;
    return candidate && typeof candidate.invoke === 'function' ? candidate : null;
  }

  function readSession(key) {
    try { return global.sessionStorage ? global.sessionStorage.getItem(key) : null; } catch (error) { return null; }
  }
  function writeSession(key, value) {
    try { if (global.sessionStorage) global.sessionStorage.setItem(key, value); } catch (error) { /* file:// */ }
  }

  function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) return '—';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var value = bytes;
    var index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
    var digits = value >= 100 || index === 0 ? 0 : 1;
    return value.toFixed(digits) + ' ' + units[index];
  }

  function el(tag, style, text) {
    var node = doc.createElement(tag);
    if (style) node.style.cssText = style;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  /** `2026-11-10T08:08:07Z` → `2026-11-10`; anything else → '' (no empty label). */
  function isoDay(value) {
    var text = typeof value === 'string' ? value.slice(0, 10) : '';
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
  }

  /** D-190: `=== null` missed a missing (`undefined`) or malformed `latest`.
   * `apply({})` then reached `latest.version` and threw inside a polled
   * promise, leaving the dialog frozen with no visible error. */
  function hasLatest(value) {
    return value !== null && value !== undefined && typeof value === 'object';
  }

  var LOGO = '<svg viewBox="0 0 40 40" width="38" height="38" aria-hidden="true" focusable="false">'
    + '<defs><linearGradient id="updGrad" x1="0" y1="0" x2="1" y2="1">'
    + '<stop offset="0" stop-color="#3b8cf0"/><stop offset="1" stop-color="#174ea6"/>'
    + '</linearGradient></defs>'
    + '<rect x="0" y="0" width="40" height="40" rx="11" fill="url(#updGrad)"/>'
    + '<path d="M15.5 11.5 L27.5 19 L15.5 26.5 Z" fill="#ffffff"/>'
    + '<path d="M20 28.5 L20 34 M16.5 31.2 L20 34.7 L23.5 31.2" stroke="#ffffff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'
    + '</svg>';

  function build() {
    var backdrop = el('div', [
      'position:fixed', 'inset:0', 'z-index:95', 'display:flex',
      'align-items:center', 'justify-content:center',
      'background:rgba(12,22,34,.52)', 'padding:20px'
    ].join(';'));
    backdrop.id = 'ytvdlt-update';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('hidden', 'true');

    var box = el('div', [
      'width:min(520px,100%)', 'max-height:min(84vh,680px)', 'display:flex', 'flex-direction:column',
      'padding:18px 20px', 'border-radius:14px',
      'background:var(--panel,#fff)', 'color:var(--ink,#1b2430)',
      'border:1px solid var(--line,#d5dde5)',
      'box-shadow:0 24px 70px rgba(10,20,32,.34)', 'font-family:inherit'
    ].join(';'));

    var head = el('div', 'display:flex;align-items:center;gap:11px;margin-bottom:12px;');
    var mark = el('span', 'display:flex;flex:0 0 auto;');
    mark.innerHTML = LOGO;
    head.appendChild(mark);
    var names = el('div', 'display:flex;flex-direction:column;gap:2px;line-height:1.3;min-width:0;');
    var title = el('strong', 'font-size:16px;letter-spacing:.02em;', t('update.title'));
    title.id = 'ytvdlt-update-title';
    var sub = el('span', 'font-size:12px;color:var(--muted,#5c6b7a);', '');
    sub.id = 'ytvdlt-update-sub';
    names.appendChild(title);
    names.appendChild(sub);
    head.appendChild(names);
    box.appendChild(head);

    var notesTitle = el('div', 'font-size:11px;font-weight:700;letter-spacing:.08em;color:var(--muted,#5c6b7a);margin:0 0 5px;', t('update.notes'));
    notesTitle.id = 'ytvdlt-update-notes-title';
    box.appendChild(notesTitle);
    // D-140: a container, not a <pre>. A version jump prints one block per
    // release; a single release prints exactly one block with no heading.
    var notes = el('div', [
      'margin:0 0 12px', 'padding:10px 12px', 'border-radius:8px',
      'background:var(--accent-soft,#eef3fa)', 'color:var(--ink,#1b2430)',
      'font-family:inherit', 'font-size:12.5px', 'line-height:1.7',
      'display:flex', 'flex-direction:column', 'gap:12px',
      'max-height:min(380px,48vh)', 'overflow-y:auto', 'overflow-x:hidden', 'flex:0 1 auto'
    ].join(';'), '');
    notes.id = 'ytvdlt-update-notes';
    box.appendChild(notes);

    var progress = el('div', 'display:flex;flex-direction:column;gap:4px;margin:0 0 10px;');
    progress.id = 'ytvdlt-update-progress';
    progress.setAttribute('hidden', 'true');
    var track = el('div', 'height:6px;border-radius:3px;background:var(--line,#d5dde5);overflow:hidden;');
    var fill = el('i', 'display:block;height:6px;width:0;background:var(--accent,#1d63b8);transition:width .2s;');
    fill.id = 'ytvdlt-update-bar';
    track.appendChild(fill);
    var progressText = el('span', 'font-size:11px;color:var(--muted,#5c6b7a);font-variant-numeric:tabular-nums;', '');
    progressText.id = 'ytvdlt-update-progress-text';
    progress.appendChild(track);
    progress.appendChild(progressText);
    box.appendChild(progress);

    var hint = el('p', 'margin:0 0 12px;font-size:12px;line-height:1.6;color:var(--muted,#5c6b7a);', '');
    hint.id = 'ytvdlt-update-hint';
    box.appendChild(hint);

    var actions = el('div', 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:auto;');
    var buttonStyle = [
      'height:32px', 'padding:0 13px', 'font-size:12px', 'font-family:inherit',
      'border-radius:6px', 'cursor:pointer', 'white-space:nowrap',
      'border:1px solid var(--line,#d5dde5)', 'background:var(--panel,#fff)', 'color:var(--ink,#1b2430)'
    ].join(';');
    var primaryStyle = buttonStyle
      + ';background:var(--accent,#1d63b8);border-color:var(--accent,#1d63b8);color:#ffffff;font-weight:700';

    // "Don't remind me about this version" is a preference, not an action: a
    // checkbox keeps the button row to three items (English labels otherwise
    // wrap the primary action onto a second line).
    var skipLabel = el('label', [
      'display:inline-flex', 'align-items:center', 'gap:6px', 'flex:0 0 auto',
      'font-size:12px', 'color:var(--muted,#5c6b7a)', 'cursor:pointer', 'margin:0 0 8px'
    ].join(';'));
    var skipBox = doc.createElement('input');
    skipBox.type = 'checkbox';
    skipBox.id = 'ytvdlt-update-skip';
    skipBox.style.cssText = 'accent-color:var(--accent,#1d63b8);margin:0;';
    skipLabel.appendChild(skipBox);
    skipLabel.appendChild(el('span', null, t('update.skip')));
    box.appendChild(skipLabel);

    var spacer = el('span', 'flex:1 1 auto;');

    var page = el('button', buttonStyle, t('update.page'));
    page.type = 'button';
    page.id = 'ytvdlt-update-page';
    page.addEventListener('click', function () { act('open-page', false); });

    var later = el('button', buttonStyle, t('update.later'));
    later.type = 'button';
    later.id = 'ytvdlt-update-later';
    later.addEventListener('click', function () {
      // A checked box means "never again for THIS version"; otherwise the
      // suppression only lasts until the next launch (sessionStorage).
      if (skipBox.checked) { act('skip-version', true); return; }
      rememberSessionDismiss();
      hide();
    });

    // D-383: pause button (downloading only) and a secondary cancel button
    // (paused only). The primary button keeps its existing cancel role while
    // downloading (D-187 contract), becomes 继续下载 when paused.
    var pause = el('button', buttonStyle, t('update.pauseDownload'));
    pause.type = 'button';
    pause.id = 'ytvdlt-update-pause';
    pause.style.display = 'none';
    pause.addEventListener('click', function () {
      if (state !== null && state.phase === 'downloading') act('pause-download', false);
    });

    var cancelSecondary = el('button', buttonStyle, t('update.cancelDownload'));
    cancelSecondary.type = 'button';
    cancelSecondary.id = 'ytvdlt-update-cancel';
    cancelSecondary.style.display = 'none';
    cancelSecondary.addEventListener('click', function () {
      if (state !== null && state.phase === 'paused') act('cancel-download', false);
    });

    var primary = el('button', primaryStyle, t('update.download'));
    primary.type = 'button';
    primary.id = 'ytvdlt-update-primary';
    primary.addEventListener('click', function () {
      if (downloadPending || (state !== null && state.phase === 'downloading')) { act('cancel-download', false); return; }
      if (state !== null && state.phase === 'paused') { act('resume-download', false); return; }
      if (state !== null && state.phase === 'ready') { act('install', false); return; }
      act('download', false);
    });

    actions.appendChild(spacer);
    actions.appendChild(page);
    actions.appendChild(later);
    actions.appendChild(pause);
    actions.appendChild(cancelSecondary);
    actions.appendChild(primary);
    box.appendChild(actions);

    backdrop.appendChild(box);
    backdrop.addEventListener('click', function (event) {
      if (event && event.target === backdrop) {
        if (skipBox.checked) { act('skip-version', true); return; }
        rememberSessionDismiss();
        hide();
      }
    });
    doc.body.appendChild(backdrop);

    return {
      backdrop: backdrop, sub: sub, notes: notes, notesTitle: notesTitle,
      progress: progress,
      bar: fill, progressText: progressText, hint: hint,
      primary: primary, page: page, skip: skipBox,
      pause: pause, cancelSecondary: cancelSecondary
    };
  }

  function rememberSessionDismiss() {
    if (state !== null && hasLatest(state.latest)) {
      writeSession(DISMISS_KEY, String(state.latest.version));
    }
  }

  function hide() {
    if (nodes === null) return;
    actionError = '';
    // Inline `display` as well as the attribute: the dialog also runs on pages
    // whose stylesheet has no `[hidden="true"]` rule, and an inline
    // `display:flex` would otherwise beat the UA `[hidden]` style.
    nodes.backdrop.style.display = 'none';
    nodes.backdrop.setAttribute('hidden', 'true');
  }

  function show() {
    if (nodes === null) nodes = build();
    nodes.backdrop.style.display = 'flex';
    nodes.backdrop.setAttribute('hidden', 'false');
  }

  /**
   * D-140: which release blocks the dialog prints.
   *
   * `state.releaseNotes` is authoritative: one entry per version, oldest first,
   * covering `(current, latest]`. A main process that predates it sends no such
   * field, in which case the single newest body is still shown.
   */
  function noteBlocks(latest) {
    var list = state !== null && Array.isArray(state.releaseNotes) ? state.releaseNotes : [];
    var usable = [];
    for (var index = 0; index < list.length; index += 1) {
      var block = list[index];
      if (block && typeof block.version === 'string' && block.version !== '') usable.push(block);
    }
    if (usable.length > 0) return usable;
    return [{
      version: String(latest.version || ''),
      publishedAt: latest.publishedAt,
      notes: typeof latest.notes === 'string' ? latest.notes : ''
    }];
  }

  function noteBody(text) {
    return el('pre', [
      'margin:0', 'font-family:inherit', 'font-size:12.5px', 'line-height:1.7',
      'white-space:pre-wrap', 'word-break:break-word'
    ].join(';'), text);
  }

  function noteHeading(block) {
    var head = el('div', [
      'display:flex', 'align-items:baseline', 'gap:8px', 'flex-wrap:wrap',
      'font-size:12px', 'font-weight:700', 'letter-spacing:.05em',
      'color:var(--accent,#1d63b8)'
    ].join(';'));
    head.appendChild(el('span', null, 'v' + String(block.version)));
    var day = isoDay(block.publishedAt);
    if (day !== '') {
      head.appendChild(el('span',
        'font-weight:400;letter-spacing:0;color:var(--muted,#5c6b7a);', day));
    }
    return head;
  }

  var notesKey = '';

  function paintNotes(blocks, omitted) {
    var key = blocks.map(function (block) {
      return String(block.version) + '\u0001' + String(block.notes);
    }).join('\u0002') + '\u0003' + String(omitted);
    // The dialog is polled every 4 s. Repainting identical content would reset
    // the scroll position of a long changelog mid-read, so only touch the DOM
    // when something actually changed.
    if (key === notesKey) return;
    notesKey = key;

    var multi = blocks.length > 1;
    nodes.notesTitle.textContent = multi
      ? t('update.notes.range', {
        from: String(blocks[0].version),
        to: String(blocks[blocks.length - 1].version),
        count: blocks.length
      })
      : t('update.notes');
    nodes.notes.textContent = '';
    for (var index = 0; index < blocks.length; index += 1) {
      var block = blocks[index];
      var wrap = el('div', 'display:flex;flex-direction:column;gap:4px;');
      if (multi) wrap.appendChild(noteHeading(block));
      wrap.appendChild(noteBody(block.notes !== '' ? block.notes : t('update.notes.empty')));
      nodes.notes.appendChild(wrap);
    }
    if (omitted > 0) {
      nodes.notes.appendChild(el('div',
        'font-size:11px;line-height:1.6;color:var(--muted,#5c6b7a);padding-top:2px;',
        t('update.notes.omitted', { count: omitted })));
    }
  }

  function paint() {
    if (nodes === null || state === null) return;
    var latest = state.latest;
    if (!hasLatest(latest)) { hide(); return; }

    var blocks = noteBlocks(latest);
    var omitted = typeof state.omittedReleaseNotes === 'number' && state.omittedReleaseNotes > 0
      ? state.omittedReleaseNotes
      : 0;
    var skipped = blocks.length - 1 + omitted;

    nodes.sub.textContent = skipped > 0
      ? t('update.subtitle.jump', {
        version: latest.version,
        current: state.currentVersion,
        skipped: skipped
      })
      : t('update.subtitle', {
        version: latest.version,
        current: state.currentVersion
      });
    paintNotes(blocks, omitted);

    var downloading = state.phase === 'downloading' || downloadPending;
    var paused = state.phase === 'paused' && !downloadPending;
    var ready = state.phase === 'ready';
    var showProgress = downloading || ready || paused;
    nodes.progress.style.display = showProgress ? 'flex' : 'none';
    nodes.progress.setAttribute('hidden', showProgress ? 'false' : 'true');
    if (showProgress) {
      var totalBytes = state.totalBytes;
      var downloaded = state.downloadedBytes;
      var percent = totalBytes !== null && totalBytes > 0
        ? Math.max(0, Math.min(100, (downloaded / totalBytes) * 100))
        : 0;
      nodes.bar.style.width = percent.toFixed(1) + '%';
      nodes.progressText.textContent = (paused ? t('update.paused', {
        done: formatBytes(downloaded),
        total: totalBytes === null ? '—' : formatBytes(totalBytes)
      }) : t('update.downloading', {
        done: formatBytes(downloaded),
        total: totalBytes === null ? '—' : formatBytes(totalBytes)
      })) + ' · ' + percent.toFixed(1) + '%';
    }

    if (actionError !== '') {
      // D-371: an action that failed (e.g. skip-version could not be saved)
      // must stay visible: closing the dialog and discarding the message made
      // the user believe "don't remind me again" had taken effect.
      nodes.hint.textContent = actionError;
      nodes.hint.style.color = 'var(--danger,#b4232f)';
    } else if (state.phase === 'error') {
      nodes.hint.textContent = t('update.error', { reason: state.message || '—' });
      nodes.hint.style.color = 'var(--danger,#b4232f)';
    } else if (ready) {
      nodes.hint.textContent = t('update.ready');
      nodes.hint.style.color = 'var(--muted,#5c6b7a)';
    } else if (!state.canAutoInstall) {
      nodes.hint.textContent = t('update.manual');
      nodes.hint.style.color = 'var(--muted,#5c6b7a)';
    } else {
      nodes.hint.textContent = '';
    }

    nodes.primary.textContent = downloading ? t(cancelling ? 'update.cancelling' : 'update.cancelDownload')
      : paused ? t('update.resumeDownload')
        : (ready ? t('update.install') : t('update.download'));
    nodes.primary.disabled = downloading ? cancelling : (busy || (!state.canAutoInstall && !ready && !paused));
    nodes.page.disabled = busy;
    nodes.skip.disabled = busy;
    if (nodes.pause) {
      nodes.pause.style.display = downloading ? '' : 'none';
      nodes.pause.disabled = busy || cancelling;
    }
    if (nodes.cancelSecondary) {
      nodes.cancelSecondary.style.display = paused ? '' : 'none';
      nodes.cancelSecondary.disabled = busy;
    }
  }

  function apply(next) {
    if (next === null || typeof next !== 'object') return;
    var previous = state;
    state = next;
    var latest = next.latest;
    if (!hasLatest(latest)) { hide(); return; }

    var dismissed = readSession(DISMISS_KEY);
    var skipped = typeof next.skippedVersion === 'string' ? next.skippedVersion : '';
    var suppressed = (dismissed !== null && dismissed === latest.version) || skipped === latest.version;

    // `checking` keeps an open dialog open (e.g. a manual re-check); it must not
    // pop a NEW dialog, and it must not close one the user is reading.
    var visible = nodes !== null && nodes.backdrop.getAttribute('hidden') === 'false';
    if ((next.phase === 'available' || next.phase === 'paused') && !suppressed && !visible) {
      show();
      paint();
      return;
    }
    if (next.phase === 'available' || next.phase === 'downloading' || next.phase === 'paused'
      || next.phase === 'ready' || next.phase === 'error') {
      if (visible) paint();
      return;
    }
    // idle / checking with no dialog open: nothing to do.
    if (visible && (next.phase === 'idle' || next.phase === 'checking')) {
      if (previous !== null && previous.phase === 'available') hide();
    }
  }

  function act(action, closeAfter) {
    var api = bridge();
    if (api === null) return;
    if (action === 'cancel-download' && cancelling) return;
    if (action === 'pause-download' && state !== null && state.phase === 'paused') return;
    var version = ++actionVersion;
    if (action === 'download' || action === 'resume-download') downloadPending = true;
    if (action === 'cancel-download') cancelling = true;
    actionError = '';
    busy = true;
    paint();
    var pending;
    try {
      pending = api.invoke(CH_ACTION, { action: action });
    } catch (error) {
      if (version !== actionVersion) return;
      downloadPending = false;
      cancelling = false;
      busy = false;
      paint();
      return;
    }
    Promise.resolve(pending).then(function (result) {
      if (version !== actionVersion) return;
      if (action === 'cancel-download' || action === 'pause-download') actionVersion += 1;
      downloadPending = false;
      cancelling = false;
      busy = false;
      if (result && result.ok === false && (closeAfter || action === 'pause-download')) {
        // D-371 / D-385: show the main-process failure for close-after actions
        // and pause-download; do NOT close — stay retryable.
        actionError = typeof result.message === 'string' && result.message !== ''
          ? result.message
          : t('update.error', { reason: '—' });
        if (result.state) apply(result.state); else paint();
        if (nodes !== null && nodes.backdrop.getAttribute('hidden') === 'false') paint();
        return;
      }
      if (result && result.state) apply(result.state);
      else paint();
      if (closeAfter) hide();
    }).catch(function () {
      if (version !== actionVersion) return;
      downloadPending = false;
      cancelling = false;
      busy = false;
      paint();
    });
  }

  function poll() {
    var api = bridge();
    if (api === null) return;
    var pending;
    try { pending = api.invoke(CH_STATUS, {}); } catch (error) { return; }
    var version = actionVersion;
    Promise.resolve(pending).then(function (next) { if (version === actionVersion && !cancelling) apply(next); }).catch(function () { /* offline */ });
  }

  /**
   * D-141: how long to wait before asking the main process again.
   *
   * `downloadPending` matters: the `download` action answers only when the
   * transfer is over, so the in-memory phase is still `available` for the first
   * moments after the click. Polling that window at 4 s made the bar appear to
   * be frozen at 0 %.
   */
  function pollDelay() {
    var downloading = downloadPending
      || (state !== null && state.phase === 'downloading');
    return downloading ? POLL_DOWNLOAD_MS : POLL_MS;
  }

  function attach() {
    if (bridge() === null) return;
    // Give the startup check a head start, then poll at a human pace.
    setTimeout(function () {
      var tick = function () {
        if (doc.visibilityState !== 'hidden') poll();
        global.setTimeout(tick, pollDelay());
      };
      tick();
    }, 1500);
    doc.addEventListener('visibilitychange', function () {
      if (doc.visibilityState === 'visible') poll();
    });
  }

  global.YTVDLTUpdateDialog = {
    attach: attach,
    /** For tests / screenshots: force a state without a main process. */
    __apply: apply
  };

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', attach);
  } else {
    attach();
  }
})(typeof window === 'undefined' ? this : window);
