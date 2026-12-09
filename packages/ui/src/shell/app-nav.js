/**
 * app-nav.js — one navigation / fullscreen authority for every main-window page
 * (D-106). Zero imports: static `file://` pages have no bundler and no node:*.
 *
 * Why this file exists:
 *   1. navigation used to live ONLY in the native menu (`loadURL`), so the
 *      settings page had no visible way back and a page reload wiped the queue
 *      tab / search / sort / selection;
 *   2. fullscreen had TWO independent states — the queue button used the HTML
 *      Fullscreen API while 视图/全屏 used Electron's `setFullScreen()`. The
 *      button could therefore never exit a fullscreen entered from the menu.
 *
 * Contract:
 *   - the main process owns the window-level fullscreen state through the
 *     append-only channel `ytvdlt:window:fullscreen`; the renderer only asks.
 *     Without a preload bridge (static preview / e2e) we degrade to the HTML
 *     Fullscreen API so the button is still testable;
 *   - `window.YTVDLTShell.setFullscreenState(bool)` is the push endpoint the
 *     bootstrap calls on `enter-full-screen` / `leave-full-screen`;
 *   - view state lives in sessionStorage: same window, cleared on quit, and
 *     never shared between the independent e2e browser processes.
 */
(function (global) {
  'use strict';

  var doc = global.document;
  var FS_CHANNEL = 'ytvdlt:window:fullscreen';
  var VIEW_KEY = 'ytvdlt.queue.view';
  var HOST_IDS = ['queue-root', 'settings-root', 'ytvdlt-task-detail', 'ytvdlt-task-log', 'ytvdlt-batch'];

  var state = { fullscreen: false, buttons: [], leave: [], installed: false };

  function t(key, zh, en) {
    var i18n = global.YTVDLT && global.YTVDLT.i18n;
    var value = i18n && typeof i18n.t === 'function' ? i18n.t(key) : key;
    if (value === key || value === undefined || value === null) {
      var lang = doc && doc.documentElement ? String(doc.documentElement.getAttribute('lang') || '') : '';
      return lang.toLowerCase().indexOf('en') === 0 ? (en || key) : (zh || key);
    }
    return value;
  }

  function bridge() {
    var candidate = global.ytvdltBridge;
    return candidate && typeof candidate.invoke === 'function' ? candidate : null;
  }

  function viewStore() {
    try { if (global.sessionStorage) return global.sessionStorage; } catch (error) { /* unavailable */ }
    try { if (global.localStorage) return global.localStorage; } catch (error) { /* unavailable */ }
    return null;
  }

  function saveView(snapshot) {
    var store = viewStore();
    if (store === null || !snapshot || typeof snapshot !== 'object') return false;
    try { store.setItem(VIEW_KEY, JSON.stringify(snapshot)); return true; }
    catch (error) { return false; }
  }

  function restoreView() {
    var store = viewStore();
    if (store === null) return null;
    try {
      var raw = store.getItem(VIEW_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (error) { return null; }
  }

  function onLeave(fn) { if (typeof fn === 'function') state.leave.push(fn); }

  /** `.../pages/<name>/<file>.html` -> `.../pages/<target>/index.html`. */
  function pageUrl(target) {
    var href = String(global.location ? global.location.href : '');
    var base = href.split('#')[0].split('?')[0];
    var marker = base.lastIndexOf('/pages/');
    var file = marker === -1 ? base : base.slice(0, marker) + '/pages/' + target + '/index.html';
    var keep = [];
    try {
      var params = new global.URLSearchParams(String(global.location ? global.location.search : ''));
      ['lang', 'v'].forEach(function (key) {
        var value = params.get(key);
        if (value !== null && value !== '') keep.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
      });
      // D-114: a page reached without `?v=` (task detail, deep link) must not
      // stay stripped forever — the next hop re-attaches what the registry
      // knows, so the footer never falls back to a literal.
      if (params.get('v') === null) {
        var registry = global.YTVDLTAppVersion;
        var known = registry && typeof registry.query === 'function' ? registry.query() : '';
        if (known !== '') keep.push('v=' + known);
      }
    } catch (error) { /* no URLSearchParams: navigate without query */ }
    return keep.length > 0 ? file + '?' + keep.join('&') : file;
  }

  function go(target) {
    state.leave.forEach(function (fn) { try { fn(); } catch (error) { /* best effort */ } });
    var url = pageUrl(target);
    if (global.location && typeof global.location.assign === 'function') global.location.assign(url);
    else if (global.location) global.location.href = url;
  }

  // ---------------------------------------------------------------- fullscreen

  function paintFullscreen(active) {
    state.fullscreen = active === true;
    state.buttons.forEach(function (button) {
      if (button === null) return;
      var label = state.fullscreen ? 'queue.fullscreen.exit' : 'queue.fullscreen.enter';
      button.textContent = '⛶ ' + t(label, state.fullscreen ? '退出全屏' : '全屏',
        state.fullscreen ? 'Exit full screen' : 'Full screen');
      button.setAttribute('aria-pressed', state.fullscreen ? 'true' : 'false');
      button.setAttribute('data-fullscreen', state.fullscreen ? 'true' : 'false');
    });
  }

  // ---------- D-323: NO fullscreen transition cover (D-217 veil removed) -----
  // D-217's opaque `var(--bg)` cover became the blank page the owner reported:
  // every state push re-armed the SAME node (restarting its 240 ms hold) and the
  // main thread was blocked by the relayout, so it lasted 1-2 s, not 420 ms. The
  // thing it hid costs 26-110 ms layout / 132-164 ms total with 126 cards
  // (headless Chrome) — an order of magnitude less than the cover. Chrome, Edge,
  // VS Code and Slack all reflow with no cover: fullscreen stays the main
  // process's single truth (D-106) and the renderer just repaints.

  /** Main-process push endpoint (and the only source of truth while packaged). */
  function setFullscreenState(active) {
    paintFullscreen(active === true);
  }

  function requestFullscreen(flag) {
    var target = flag === true;
    var b = bridge();
    if (b !== null) {
      // The button label keeps painting from the authoritative reply only — a
      // rejected request must not leave the label lying about the window state.
      return Promise.resolve(b.invoke(FS_CHANNEL, { action: 'set', value: target }))
        .then(function (reply) {
          var value = reply && typeof reply === 'object' && typeof reply.fullscreen === 'boolean'
            ? reply.fullscreen : target;
          paintFullscreen(value);
        })
        .catch(function () { /* leave the last known state; the menu still works */ });
    }
    // Static preview: no main process, so use the browser API. Kept only for
    // headless / file:// — the packaged app never takes this branch.
    try {
      var active = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
      if (target && !active) {
        var root = doc.documentElement;
        if (root.requestFullscreen) root.requestFullscreen();
        else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
      } else if (!target && active) {
        if (doc.exitFullscreen) doc.exitFullscreen();
        else if (doc.webkitExitFullscreen) doc.webkitExitFullscreen();
      }
      paintFullscreen(target);
    } catch (error) { /* browser refused */ }
    return Promise.resolve();
  }

  function toggleFullscreen() { return requestFullscreen(!state.fullscreen); }

  function bindFullscreenButton(id) {
    var button = doc.getElementById(id);
    if (button === null || state.buttons.indexOf(button) !== -1) return button;
    state.buttons.push(button);
    button.addEventListener('click', function () { toggleFullscreen(); });
    paintFullscreen(state.fullscreen);
    return button;
  }

  // ---------- D-244 / D-338: language-switch transition veil (live-only) ----
  // Switching 中文/EN is a full page reload BY DESIGN (D-141: the reload is what
  // keeps fixture data from flowing back into the live page), and that reload
  // reads as a hard flash: old frame -> blank -> new frame in another language.
  // This wraps the SAME reload in the D-217 optics: the clicking page writes a
  // one-shot sessionStorage marker, fades a theme-coloured veil in (~150 ms),
  // and only then navigates; the booting page consumes the marker (deleting it
  // FIRST is what makes it one-shot), mounts the veil opaque from its first
  // frame, and fades it away once the page has painted underneath. The reload
  // semantics are untouched — only its optics change. Exemptions keep the
  // frozen e2e baselines and reduced-motion users exactly where they are:
  // `case=` fixture URLs never mount anything and reduced motion skips both the
  // hold and the cover (instant reload / instant display).
  //
  // D-338: the boot half no longer reveals on a fixed 80 ms timer — that fired
  // long before the queue's first real `TASK_LIST` reply, so the cover lifted
  // onto an empty `data-state="loading"` shell and the cards then popped in.
  // The page now calls `notifyReady()` when it has real content; a hard cap
  // keeps a page that never answers from holding a blank window.
  var LANG_VEIL_ID = 'ytvdlt-lang-veil';
  var LANG_VEIL_KEY = 'ytvdlt.locale.veil';
  var LANG_VEIL_FRAME_MS = 16;    // next-frame delay so the fade-in transition runs
  var LANG_VEIL_HOLD_MS = 150;    // fade-in window before the reload lands
  var LANG_VEIL_FADE_MS = 140;    // CSS fade duration (layout.css)
  var LANG_VEIL_READY_CAP_MS = 700; // boot cover never outlives this, ready or not
  var langVeilNode = null;

  function langVeilDetach(veil) {
    try {
      if (typeof global.clearTimeout === 'function') {
        if (veil.__inTimer !== null && veil.__inTimer !== undefined) global.clearTimeout(veil.__inTimer);
        if (veil.__goTimer !== null && veil.__goTimer !== undefined) global.clearTimeout(veil.__goTimer);
        if (veil.__cleanupTimer !== null && veil.__cleanupTimer !== undefined) global.clearTimeout(veil.__cleanupTimer);
        if (veil.__capTimer !== null && veil.__capTimer !== undefined) global.clearTimeout(veil.__capTimer);
        if (veil.__outTimer !== null && veil.__outTimer !== undefined) global.clearTimeout(veil.__outTimer);
      }
      // Detach via the mount point, not via parentNode: test-sandbox nodes may
      // not carry a parent link (坑 32), and a real node is always a body child
      // here. Removing twice throws in real DOM — caught below.
      if (doc && typeof doc.body.removeChild === 'function') doc.body.removeChild(veil);
    } catch (error) { /* best effort: already detached */ }
    if (langVeilNode === veil) langVeilNode = null;
  }

  function langVeilMark() {
    var store = viewStore();
    if (store === null) return false;
    try { store.setItem(LANG_VEIL_KEY, String(global.Date ? Date.now() : 1)); return true; }
    catch (error) { return false; }
  }

  function langVeilForget() {
    var store = viewStore();
    if (store === null) return;
    try { store.removeItem(LANG_VEIL_KEY); } catch (error) { /* best effort */ }
  }

  /** D-141 fixture capture (`case=` URLs) never animates: baselines stay frozen. */
  function isFixtureUrl() {
    try {
      var params = new global.URLSearchParams(String(global.location ? global.location.search : ''));
      return params.has('case');
    } catch (error) {
      // No URLSearchParams (never true in a real renderer): substring guard.
      return String(global.location ? global.location.search : '').indexOf('case=') !== -1;
    }
  }

  /**
   * theme.css kills transitions under `html[data-motion="reduced"]`; the hold
   * would still lag the click there, so reduced motion skips the veil outright
   * (the app attribute resolves `system` through the same media query).
   */
  function motionReduced() {
    var root = doc && doc.documentElement && typeof doc.documentElement.getAttribute === 'function'
      ? doc.documentElement : null;
    if (root !== null && root.getAttribute('data-motion') === 'reduced') return true;
    try {
      if (typeof global.matchMedia === 'function') {
        var query = global.matchMedia('(prefers-reduced-motion: reduce)');
        if (query && query.matches === true) return true;
      }
    } catch (error) { /* media queries unavailable: keep the animation */ }
    return false;
  }

  /**
   * D-244: shared reload path behind both pages' `switchLocale`. Returns true
   * when it took over the navigation (the caller must then NOT replace the
   * location itself); false means "do the plain reload" — the unchanged
   * behaviour for every decline: no bridge (static preview / e2e), fixture URL,
   * reduced motion, storage unavailable, or a degenerate DOM.
   */
  function localeReload(url) {
    var target = String(url || '');
    if (target === '') return false;
    if (bridge() === null) return false; // live-only, same gate as the fs veil
    if (isFixtureUrl()) return false;    // no marker either: the reload is already exempt
    if (motionReduced()) { langVeilForget(); return false; }
    if (langVeilMark() === false) return false; // no marker -> no asymmetric half-veil
    var veil = null;
    try {
      if (!doc || !doc.body || typeof doc.createElement !== 'function') return false;
      if (typeof doc.body.appendChild !== 'function' || typeof doc.body.removeChild !== 'function') return false;
      if (typeof global.setTimeout !== 'function') return false;
      if (langVeilNode !== null) langVeilDetach(langVeilNode); // re-arm: one veil, fresh phase
      veil = doc.createElement('div');
      veil.id = LANG_VEIL_ID;
      veil.className = 'ytv-lang-veil';
      doc.body.appendChild(veil); // inserted transparent; the timer below fades it in
      langVeilNode = veil;
      veil.__inTimer = global.setTimeout(function () {
        if (langVeilNode !== veil) return;
        veil.setAttribute('data-active', 'true'); // CSS fades opacity 0 -> 1
      }, LANG_VEIL_FRAME_MS);
      veil.__goTimer = global.setTimeout(function () {
        try {
          if (global.location && typeof global.location.replace === 'function') {
            global.location.replace(target);
          } else if (global.location) {
            global.location.href = target;
          }
        } catch (error) { /* navigation refused: the safety net below recovers */ }
      }, LANG_VEIL_HOLD_MS);
      // Safety net: a landed reload destroys this document, so a live veil past
      // the hold window means the navigation never happened (refused URL,
      // blocked navigation, test harness): fade the veil away and void the
      // marker so a later page hop cannot inherit it.
      veil.__cleanupTimer = global.setTimeout(function () {
        langVeilForget();
        if (langVeilNode !== veil) return;
        veil.setAttribute('data-active', 'false'); // CSS fades opacity 1 -> 0
        if (typeof global.setTimeout !== 'function') { langVeilDetach(veil); return; }
        veil.__outTimer = global.setTimeout(function () { langVeilDetach(veil); },
          LANG_VEIL_FADE_MS + 80);
      }, LANG_VEIL_HOLD_MS + LANG_VEIL_FADE_MS + 120);
      return true;
    } catch (error) {
      langVeilForget();
      if (veil !== null) langVeilDetach(veil);
      return false; // caller falls through to the plain replace
    }
  }

  /**
   * D-338: the booting page calls this ONCE it has real content (queue: first
   * rendered `TASK_LIST` reply; settings: persisted snapshot repainted), so the
   * cover lifts onto a finished page instead of an empty `data-state="loading"`
   * shell. Idempotent, and it only ever lifts a BOOT cover (`__boot`) — the
   * outgoing cover of a click must survive a poll reply that lands mid-hold.
   */
  function notifyReady() {
    var veil = langVeilNode;
    if (veil === null || veil.__boot !== true || veil.__revealed === true) return false;
    veil.__revealed = true;
    if (typeof global.clearTimeout === 'function' && veil.__capTimer !== null && veil.__capTimer !== undefined) {
      global.clearTimeout(veil.__capTimer);
    }
    veil.setAttribute('data-active', 'false'); // CSS fades the cover away
    if (typeof global.setTimeout !== 'function') { langVeilDetach(veil); return true; }
    veil.__outTimer = global.setTimeout(function () { langVeilDetach(veil); },
      LANG_VEIL_FADE_MS + 80);
    return true;
  }

  /**
   * D-244: boot-side half, run once at script evaluation (end of body, before
   * DOMContentLoaded) — as early as a classic script can get, so the opaque
   * cover beats the first paint. Consumes the one-shot marker left by the
   * previous page's switchLocale: delete FIRST, then decide.
   */
  function localeVeilConsume() {
    var store = viewStore();
    if (store === null) return;
    var raw = null;
    try { raw = store.getItem(LANG_VEIL_KEY); } catch (error) { return; }
    if (raw === null || raw === undefined || raw === '') return;
    langVeilForget(); // consume FIRST: one-shot, whatever happens below
    if (isFixtureUrl()) return;  // e2e fixture capture: baselines stay frozen
    if (motionReduced()) return; // reduced motion: instant display, no cover
    try {
      if (!doc || !doc.body || typeof doc.createElement !== 'function') return;
      if (typeof doc.body.appendChild !== 'function' || typeof doc.body.removeChild !== 'function') return;
      if (typeof global.setTimeout !== 'function') return;
      if (langVeilNode !== null) langVeilDetach(langVeilNode);
      var veil = doc.createElement('div');
      veil.id = LANG_VEIL_ID;
      veil.className = 'ytv-lang-veil';
      veil.setAttribute('data-active', 'true'); // opaque from the first frame (no fade-in)
      veil.__boot = true; // only a boot cover may be lifted by notifyReady()
      doc.body.appendChild(veil);
      langVeilNode = veil;
      // D-338: the page owns the reveal (`notifyReady`); the cap is the safety
      // net for a page that never answers, so a hung reply cannot hold a blank
      // window forever.
      veil.__capTimer = global.setTimeout(function () {
        if (langVeilNode === veil) notifyReady();
      }, LANG_VEIL_READY_CAP_MS);
    } catch (error) { /* best effort */ }
  }
  localeVeilConsume();

  // ---------- D-338: page-enter transition (live-only) -----------------------
  // A page hop (queue <-> settings, menu jump) used to be a hard cut. The host
  // root now grows in from its top-left corner (opacity + scale, compositor
  // only — no layout, unlike the D-217 cover D-323 removed) and the attribute
  // drops as soon as it settles. Same live-only gate as the veil: no bridge
  // (static preview / e2e), `case=` fixtures and reduced motion stay frozen.
  var PAGE_ENTER_ATTR = 'data-page-enter';
  var PAGE_ENTER_MS = 220; // layout.css keyframes

  function installPageEnter(host) {
    if (host === null || host === undefined || typeof host.setAttribute !== 'function') return false;
    if (bridge() === null || isFixtureUrl() || motionReduced()) return false;
    if (langVeilNode !== null) return false; // the language switch owns this transition
    try {
      host.setAttribute(PAGE_ENTER_ATTR, 'true');
      if (typeof global.setTimeout !== 'function') return true;
      global.setTimeout(function () {
        try { host.removeAttribute(PAGE_ENTER_ATTR); } catch (error) { /* best effort */ }
      }, PAGE_ENTER_MS + 80);
      return true;
    } catch (error) { return false; }
  }

  // ------------------------------------------------------------------- install

  function currentPage() {
    var path = String(global.location ? global.location.pathname : '');
    if (path.indexOf('/settings/') !== -1) return 'settings';
    if (/\/queue\/index\.html$/i.test(path)) return 'queue';
    return 'other';
  }

  function makeButton(kind, key, zh, en) {
    var button = doc.createElement('button');
    button.type = 'button';
    button.className = 'ytv-nav-btn';
    button.setAttribute('data-nav', kind);
    button.setAttribute('data-i18n', key);
    button.textContent = t(key, zh, en);
    button.addEventListener('click', function () { go(kind); });
    return button;
  }

  function install() {
    if (state.installed || doc === null || doc === undefined) return false;
    var host = null;
    for (var i = 0; i < HOST_IDS.length; i += 1) {
      host = doc.getElementById(HOST_IDS[i]);
      if (host !== null) break;
    }
    if (host === null) return false; // M3 dialogs are separate windows.
    state.installed = true;

    var page = currentPage();
    var nav = doc.createElement('nav');
    nav.className = 'ytv-nav';
    nav.id = 'ytvdlt-app-nav';
    nav.setAttribute('role', 'navigation');
    nav.setAttribute('aria-label', t('nav.label', '页面导航', 'Page navigation'));

    var back = makeButton('queue', 'nav.backToQueue', '← 返回下载队列', '← Back to queue');
    var settings = makeButton('settings', 'nav.settings', '设置', 'Settings');
    if (page === 'queue') back.setAttribute('hidden', 'true');
    if (page === 'settings') settings.setAttribute('hidden', 'true');
    nav.appendChild(back);
    nav.appendChild(settings);

    var current = doc.createElement('span');
    current.className = 'ytv-nav-current';
    var currentKey = page === 'settings' ? 'nav.settings' : (page === 'queue' ? 'nav.queue' : 'nav.other');
    current.textContent = t(currentKey, page === 'settings' ? '设置' : (page === 'queue' ? '下载队列' : '任务页面'),
      page === 'settings' ? 'Settings' : (page === 'queue' ? 'Download queue' : 'Task view'));
    var spacer = doc.createElement('span');
    spacer.className = 'ytv-nav-spacer';
    nav.appendChild(spacer);
    nav.appendChild(current);

    var fs = doc.createElement('button');
    fs.type = 'button';
    fs.className = 'ytv-nav-btn';
    fs.id = 'ytvdlt-nav-fullscreen';
    fs.setAttribute('data-fullscreen-action', 'toggle');
    nav.appendChild(fs);

    host.insertBefore(nav, host.firstChild);
    installPageEnter(host);
    bindFullscreenButton('ytvdlt-nav-fullscreen');
    // A page that still ships the legacy header button is kept in sync too.
    bindFullscreenButton('queue-fullscreen');

    doc.addEventListener('keydown', function (event) {
      if (event && event.key === 'Escape' && state.fullscreen) {
        event.preventDefault();
        toggleFullscreen();
      }
    });
    doc.addEventListener('fullscreenchange', function () {
      if (bridge() === null) paintFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));
    });
    doc.addEventListener('webkitfullscreenchange', function () {
      if (bridge() === null) paintFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));
    });
    return true;
  }

  global.YTVDLT = global.YTVDLT || {};
  global.YTVDLTNav = {
    install: install,
    go: go,
    pageUrl: pageUrl,
    saveView: saveView,
    restoreView: restoreView,
    onLeave: onLeave,
    bindFullscreenButton: bindFullscreenButton,
    toggleFullscreen: toggleFullscreen,
    setFullscreenState: setFullscreenState,
    // D-244: language-switch reload veil (both pages' switchLocale delegate).
    localeReload: localeReload,
    localeVeilConsume: localeVeilConsume,
    // D-338: the page lifts the boot-side cover once it has real content.
    notifyReady: notifyReady,
    state: state
  };
  // Short alias used by the main process's executeJavaScript push.
  global.YTVDLTShell = global.YTVDLTShell || {};
  global.YTVDLTShell.toggleFullscreen = toggleFullscreen;
  global.YTVDLTShell.setFullscreenState = setFullscreenState;

  if (doc && doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', install);
  else install();
})(typeof window === 'undefined' ? this : window);
