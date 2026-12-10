/**
 * settings.js — appearance / language / update settings page (M5-1, M5-2).
 *
 * Live behaviour required by the acceptance:
 *   - theme switch repaints the whole page instantly (attributes on <html>, no reload);
 *   - accent follows the OS by default, a preset overrides it;
 *   - language switch reloads with `?lang=` because the M3 dialogs are frozen
 *     phrase-table pages (a reload is the only way back to Chinese without
 *     keeping the whole original DOM in memory — documented in M5-2-REPORT);
 *   - D-106: theme / accent / motion are written by `theme.js` into the real
 *     `SETTINGS_SET` channel (config.json) plus a synchronous local cache, so
 *     they survive page jumps and restarts. The old `CONFIG_SET` emission was
 *     an M3 fixture that never persisted anything — it no longer pretends to.
 *
 * The page never writes config itself: `node:fs` is forbidden here.
 *
 * P2 (D-297): the six feature panels (app update / yt-dlp engine / paths /
 * cache / command templates / download control, D-327) moved verbatim into
 * `panels/*.js`. Each panel file only registers a factory on the shared
 * `YTVDLTSettingsPanels` namespace at
 * load time (zero DOM, zero bridge); this file checks the registry is complete
 * (fail loud — a missing panel file is a load-order bug, never a silent skip),
 * then installs the panels in a fixed order that preserves the page's bridge
 * call sequence. Panels receive `ctx = { doc, t, call, notify }` and never
 * touch THEME_STATE; `notify(handler)` fans the SETTINGS_GET snapshot out to
 * the panels (path rows + the three update switches, D-166/D-178/D-286).
 * What stays here on purpose: the theme core (`THEME_STATE` / initial /
 * paintTheme / switchLocale), the section nav (D-99) and the bundled release
 * notes toggle (D-287 — it reads THEME_STATE.locale for the en/zh selection,
 * i.e. it is theme-state coupled and was kept, not force-split).
 */
(function (global) {
  'use strict';
  var doc = global.document;
  var THEME_STATE = { theme: 'system', accent: 'system', motion: 'system', locale: 'zh-CN' };

  function param(name, fallback) {
    var match = new RegExp('[?&]' + name + '=([^&]*)').exec(global.location ? global.location.search : '');
    return match === null ? fallback : decodeURIComponent(match[1]);
  }

  function settingsInjected() {
    var injected = global.__YTVDLT_SETTINGS__;
    return injected !== null && typeof injected === 'object' ? injected : {};
  }

  function initial() {
    var injected = settingsInjected();
    // D-106: the shared appearance state (config.json + local cache) is the
    // single source of truth; `?theme=` still wins for deterministic renders.
    var appearance = global.YTVDLTTheme && typeof global.YTVDLTTheme.state === 'function'
      ? global.YTVDLTTheme.state() : {};
    var theme = param('theme', appearance.theme || injected.theme || 'system');
    var accent = param('accent', appearance.accent || injected.accent || 'system');
    var motion = param('motion', appearance.motion || injected.motion || 'system');
    var locale = param('lang', injected.locale || injected.language || 'zh-CN');
    return {
      theme: theme === 'light' || theme === 'dark' ? theme : 'system',
      accent: /^#?[0-9a-f]{6}$/i.test(accent) ? accent : (
        ['system', 'blue', 'teal', 'violet', 'amber', 'rose'].indexOf(accent) === -1 ? 'system' : accent
      ),
      motion: motion === 'reduced' || motion === 'full' ? motion : 'system',
      locale: String(locale).toLowerCase().indexOf('en') === 0 ? 'en' : 'zh-CN'
    };
  }

  function emit(action, value) {
    var output = doc.getElementById('ytvdlt-output');
    var payload = { action: action, value: value };
    if (output !== null) {
      output.setAttribute('hidden', 'false');
      output.textContent = JSON.stringify(payload, null, 2);
      output.setAttribute('data-last-action', action);
    }
    // D-106: `CONFIG_SET` is an M3 fixture channel and NEVER wrote config.json.
    // Appearance persistence is owned by theme.js -> SETTINGS_SET; the `<pre>`
    // above stays a debug surface for the screenshot suite only.
    return payload;
  }

  function paintTheme() {
    var appearance = global.YTVDLTTheme && typeof global.YTVDLTTheme.state === 'function'
      ? global.YTVDLTTheme.state() : null;
    if (appearance !== null) {
      THEME_STATE.theme = appearance.theme;
      THEME_STATE.accent = appearance.accent;
      THEME_STATE.motion = appearance.motion;
    }
    if (global.YTVDLTTheme) {
      global.YTVDLTTheme.apply({
        theme: THEME_STATE.theme,
        accent: THEME_STATE.accent,
        motion: THEME_STATE.motion,
        systemAccent: appearance === null
          ? (settingsInjected().systemAccent || null) : appearance.systemAccent
      });
    }
    var root = doc.getElementById('settings-root');
    if (root !== null) {
      root.setAttribute('data-theme-value', THEME_STATE.theme);
      root.setAttribute('data-accent-value', THEME_STATE.accent);
      root.setAttribute('data-motion-value', THEME_STATE.motion);
      root.setAttribute('data-locale-value', THEME_STATE.locale);
    }
    ['light', 'dark', 'system'].forEach(function (value) {
      var button = doc.querySelector('#settings-theme [data-theme="' + value + '"]');
      if (button !== null) button.setAttribute('aria-pressed', value === THEME_STATE.theme ? 'true' : 'false');
    });
    ['system', 'blue', 'teal', 'violet', 'amber', 'rose'].forEach(function (value) {
      var button = doc.querySelector('#settings-accent [data-accent="' + value + '"]');
      if (button !== null) button.setAttribute('aria-pressed', value === THEME_STATE.accent ? 'true' : 'false');
    });
    ['zh-CN', 'en'].forEach(function (value) {
      var button = doc.querySelector('#settings-language [data-locale="' + value + '"]');
      if (button !== null) button.setAttribute('aria-pressed', value === THEME_STATE.locale ? 'true' : 'false');
    });
  }

  /** D-106: one write fans out to the local cache, this DOM and config.json. */
  function persistAppearance(patch, action, value) {
    if (global.YTVDLTTheme && typeof global.YTVDLTTheme.set === 'function') {
      global.YTVDLTTheme.set(patch);
    } else if (patch.theme !== undefined) THEME_STATE.theme = patch.theme;
    else if (patch.accent !== undefined) THEME_STATE.accent = patch.accent;
    else if (patch.motion !== undefined) THEME_STATE.motion = patch.motion;
    emit(action, value);
    paintTheme();
  }

  function persistTheme(theme) { persistAppearance({ theme: theme }, 'theme', theme); }
  function persistAccent(accent) { persistAppearance({ accent: accent }, 'accent', accent); }
  function persistMotion(motion) { persistAppearance({ motion: motion }, 'motion', motion); }

  /** Language needs a reload: `i18n.js` only translates forward (zh -> en). */
  function switchLocale(locale) {
    THEME_STATE.locale = locale;
    // D-215: rebuild the query with URLSearchParams instead of regex-stripping
    // `lang`. The old `[?&]lang=[^&]*` pattern ate the leading `?` when `lang`
    // was the FIRST parameter (the shape `app-nav.pageUrl()` saves on a page
    // hop, `?lang=en&v=…`), leaving `…index.html&v=…` — a file name that does
    // not exist, so the main-process navigation guard refused the reload and
    // the language buttons went dead after one round trip through the queue.
    var base = String(global.location.href).split('#')[0].split('?')[0];
    var next = base;
    try {
      var params = new global.URLSearchParams(String(global.location.search || ''));
      // D-114: keep the version hint across the reload. A reload does not lose
      // the query by itself, but a page that arrived without `?v=` would stay
      // without it — and then only the async APP_INFO call keeps the footer right.
      if (!params.has('v')) {
        var registry = global.YTVDLTAppVersion;
        var known = registry && typeof registry.query === 'function' ? registry.query() : '';
        if (known !== '') params.set('v', known);
      }
      if (locale !== 'zh-CN') params.set('lang', locale); else params.delete('lang');
      var query = params.toString();
      if (query !== '') next = base + '?' + query;
    } catch (error) {
      // No URLSearchParams: append-only fallback (the pre-D-215 zh->en path).
      if (locale !== 'zh-CN') next = base + '?lang=' + encodeURIComponent(locale);
    }
    emit('language', locale);
    // D-85: `CONFIG_SET` is the M3 fixture channel and does not persist the
    // locale. Write the real setting as well, so a restart keeps the language
    // (bootstrap.ts reads it back through SETTINGS_GET).
    var bridge = global.ytvdltBridge;
    if (bridge && typeof bridge.invoke === 'function') {
      try { bridge.invoke('ytvdlt:settings:set', { language: locale }); } catch (error) { /* offline */ }
    }
    try { if (global.localStorage) global.localStorage.setItem('ytvdlt.locale', locale); } catch (error) { /* offline */ }
    // D-244: same reload, shared shell veil. localeReload returns true only
    // when it took over (live bridge, non-fixture URL, motion allowed); the
    // plain replace below is the unchanged fallback for every decline and for
    // sandboxes without shell/app-nav.js.
    var nav = global.YTVDLTNav;
    if (nav && typeof nav.localeReload === 'function' && nav.localeReload(next) === true) return;
    if (global.location && typeof global.location.replace === 'function') global.location.replace(next);
  }

  /** Catalogue lookup with `{name}` substitution; empty string when missing. */
  function t(key, params) {
    var i18n = global.YTVDLT_I18N;
    var table = i18n && i18n.MESSAGES
      ? (i18n.MESSAGES[THEME_STATE.locale] || i18n.MESSAGES[i18n.DEFAULT_LOCALE] || {})
      : {};
    var text = table[key] || '';
    var values = params || {};
    Object.keys(values).forEach(function (name) {
      text = text.split('{' + name + '}').join(String(values[name]));
    });
    return text;
  }

  /** No bridge = plain file:// preview (e2e) or a broken preload. Be explicit. */
  function invokeBridge(channel, payload) {
    var bridge = global.ytvdltBridge;
    if (!bridge || typeof bridge.invoke !== 'function') return null;
    try { return bridge.invoke(channel, payload || {}); } catch (error) { return null; }
  }

  /* --- P2 (D-297): panel orchestration ----------------------------------- */

  /** Page-level SETTINGS_GET snapshot fan-out; panels subscribe via ctx.notify. */
  var snapshotHandlers = [];
  function notify(handler) { snapshotHandlers.push(handler); }

  /** P2 (D-297): fail loud when a panel file is missing from the load order. */
  var PANEL_KEYS = ['appUpdate', 'cache', 'template', 'paths', 'engine', 'download', 'auth'];
  function assertPanelsRegistered() {
    var registry = global.YTVDLTSettingsPanels || {};
    var missing = PANEL_KEYS.filter(function (key) { return typeof registry[key] !== 'function'; });
    if (missing.length > 0) {
      throw new Error('[settings] YTVDLTSettingsPanels is missing: ' + missing.join(', ')
        + ' — the panels/*.js scripts must load before settings.js (see index.html)');
    }
  }

  /* --- 0.2.2 (D-99): 目录侧边栏 + 滚动联动 ------------------------------ */
  /**
   * Two behaviours, no dependencies:
   *   - clicking an entry scrolls the inner column (smooth unless the user asked
   *     for reduced motion);
   *   - scrolling moves the highlight (scrollspy), so the sidebar always says
   *     which pane you are looking at.
   *
   * Measured with `getBoundingClientRect()` instead of `offsetTop`: the sections
   * sit in different offsetParents (the two-column grid vs the scroll column),
   * and `offsetTop` would be relative to whichever one happens to be positioned.
   */
  function installSectionNav() {
    var host = doc.getElementById('settings-scroll');
    var nav = doc.getElementById('settings-nav');
    if (host === null || nav === null) return;
    var links = Array.prototype.slice.call(nav.querySelectorAll('[data-nav-target]'));
    if (links.length === 0) return;
    var sections = links.map(function (link) { return doc.getElementById(link.getAttribute('data-nav-target')); });

    function offsetInHost(node) {
      return node.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop;
    }

    function paint() {
      var probe = host.scrollTop + 28;
      var active = 0;
      for (var i = 0; i < sections.length; i += 1) {
        var node = sections[i];
        if (node !== null && offsetInHost(node) <= probe) active = i;
      }
      // At the very bottom the last section is the honest answer even when its
      // heading never crosses the probe line (a short tail section). Only when
      // the column actually overflows — otherwise the page is "all visible" and
      // the first entry is the right one.
      if (host.scrollHeight > host.clientHeight + 2
        && host.scrollTop + host.clientHeight >= host.scrollHeight - 4) {
        active = sections.length - 1;
      }

      links.forEach(function (link, index) {
        link.setAttribute('aria-current', index === active ? 'true' : 'false');
      });

      nav.setAttribute('data-active', links[active] === undefined ? '' : links[active].getAttribute('data-nav-target'));
      nav.setAttribute('data-scrollable', host.scrollHeight > host.clientHeight + 2 ? '1' : '0');
    }

    // No requestAnimationFrame gate: four rect reads per scroll event is cheaper
    // than a frame of lag, and scroll events are already frame-aligned.
    host.addEventListener('scroll', paint, { passive: true });

    links.forEach(function (link) {
      link.addEventListener('click', function (event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        var target = doc.getElementById(link.getAttribute('data-nav-target'));
        if (target === null) return;
        var reduced = doc.documentElement.getAttribute('data-motion') === 'reduced';
        var top = Math.max(0, offsetInHost(target) - 4);
        if (typeof host.scrollTo === 'function') host.scrollTo({ top: top, behavior: reduced ? 'auto' : 'smooth' });
        else host.scrollTop = top;
        // Optimistic highlight: the click should feel instant, even though the
        // smooth scroll then emits a burst of scroll events.
        links.forEach(function (other) {
          other.setAttribute('aria-current', other === link ? 'true' : 'false');
        });
      });
    });

    global.addEventListener('resize', paint);
    // `wire()` runs before layout settles (and before the settings promise fills
    // the path rows), so the first measurement can be wrong. Re-measure when the
    // document is ready and whenever a pane changes height.
    global.addEventListener('load', paint);
    if (typeof global.ResizeObserver === 'function') {
      var observer = new global.ResizeObserver(function () { paint(); });
      observer.observe(host);
      sections.forEach(function (node) { if (node !== null) observer.observe(node); });
    }
    paint();
  }

  function wire() {
    assertPanelsRegistered();
    doc.querySelectorAll('#settings-theme [data-theme]').forEach(function (button) {
      button.addEventListener('click', function () { persistTheme(button.getAttribute('data-theme')); });
    });
    doc.querySelectorAll('#settings-accent [data-accent]').forEach(function (button) {
      button.addEventListener('click', function () { persistAccent(button.getAttribute('data-accent')); });
    });
    doc.querySelectorAll('#settings-language [data-locale]').forEach(function (button) {
      button.addEventListener('click', function () { switchLocale(button.getAttribute('data-locale')); });
    });
    var motion = doc.getElementById('settings-motion');
    if (motion !== null) {
      motion.value = THEME_STATE.motion;
      motion.addEventListener('change', function () { persistMotion(motion.value); });
    }
    var autostart = doc.getElementById('settings-autostart');
    if (autostart !== null) {
      autostart.checked = settingsInjected().autostart === true;
      // D-166: this used to call `emit()`, which only wrote a debug <pre> — the
      // switch was decoration. Persist through the same channel the other
      // switches use; the main process writes the HKCU Run entry first and only
      // then the config, so a failure leaves the toggle telling the truth.
      autostart.addEventListener('change', function () {
        var bridge = global.ytvdltBridge;
        if (bridge && typeof bridge.invoke === 'function') {
          try {
            var pending = bridge.invoke('ytvdlt:settings:set', { autostart: autostart.checked });
            if (pending && typeof pending.catch === 'function') {
              pending.catch(function () { autostart.checked = !autostart.checked; });
            }
          } catch (error) {
            autostart.checked = !autostart.checked;
          }
        }
      });
    }

    // D-287: "本版更新内容" — the notes bundled with THIS build, readable any
    // number of times, offline, in the active language. Reuses the same summary
    // the update dialog showed when the version was offered.
    var notesButton = doc.getElementById('settings-app-whatsnew');
    var notesPanel = doc.getElementById('settings-release-notes');
    var notesHead = doc.getElementById('settings-release-notes-head');
    var notesBody = doc.getElementById('settings-release-notes-body');
    if (notesButton !== null && notesPanel !== null && notesBody !== null) {
      notesButton.addEventListener('click', function () {
        if (notesPanel.getAttribute('hidden') === 'false') {
          notesPanel.setAttribute('hidden', 'true');
          notesButton.setAttribute('aria-expanded', 'false');
          return;
        }
        var entry = null;
        var registry = global.YTVDLTAppVersion;
        var book = global.YTVDLTReleaseNotes;
        if (registry && typeof registry.label === 'function' && book
          && typeof book.forVersion === 'function') {
          entry = book.forVersion(String(registry.label() || '').replace(/^v/i, ''));
        }
        var english = THEME_STATE.locale === 'en';
        if (entry === null) {
          if (notesHead !== null) notesHead.textContent = t('settings.app.whatsnew');
          notesBody.textContent = t('settings.app.notesEmpty');
        } else {
          if (notesHead !== null) notesHead.textContent = entry.version + ' · ' + entry.date;
          notesBody.textContent = english ? entry.en : entry.zh;
        }
        notesPanel.setAttribute('hidden', 'false');
        notesButton.setAttribute('aria-expanded', 'true');
      });
    }

    // The persisted values are the truth, not `__YTVDLT_SETTINGS__` (which the
    // packaged app never injects — the settings page is a static file:// page).
    var pendingSettings = invokeBridge('ytvdlt:settings:get', {});
    if (pendingSettings !== null) {
      Promise.resolve(pendingSettings).then(function (snapshot) {
        // D-338: persisted values landing lifts the language-switch cover.
        // `typeof global` keeps the vm-sliced repaint test alive (D-166 follow-up).
        if (typeof global !== 'undefined' && global.YTVDLTNav && typeof global.YTVDLTNav.notifyReady === 'function') global.YTVDLTNav.notifyReady();
        if (snapshot === null || typeof snapshot !== 'object') return;
        // D-106: config.json is authoritative — repaint so the controls never go stale.
        paintTheme();
        // D-166 follow-up: `autostart` on the snapshot is the HKCU Run truth;
        // without this repaint the checkbox showed a stale `false`.
        if (autostart !== null && typeof snapshot.autostart === 'boolean') {
          autostart.checked = snapshot.autostart;
        }
        // P2 (D-297): the rest of the snapshot repaint moved with its panel —
        // path rows (D-178) and the three update switches (D-166/D-286). Each
        // registered handler sees the same snapshot, in install order.
        snapshotHandlers.forEach(function (handler) { handler(snapshot); });
      }).catch(function () { /* keep the defaults */ });
    }

    // P2 (D-297): fixed install order. It preserves the page's bridge-call
    // sequence exactly: `settings:get` (above) → `component:status` (engine)
    // → `appUpdate:status` → `thumbnail:cache status` → `template:list`, with
    // installSectionNav between cache and template as before the split.
    var panels = global.YTVDLTSettingsPanels;
    var ctx = { doc: doc, t: t, call: invokeBridge, notify: notify };
    panels.paths(ctx).install();
    panels.engine(ctx).install();
    panels.appUpdate(ctx).install();
    panels.cache(ctx).install();
    // D-327: BEFORE installSectionNav() — the nav resolves its anchors with a
    // static querySelectorAll, so #section-download must already be in the DOM.
    panels.download(ctx).install();
    // D-342: the auth panel mounts its OWN nav anchor, so it must also run
    // before installSectionNav() (same rule as the download panel). It is
    // live-only: without a bridge it injects nothing, so the static
    // screenshot baselines stay frozen.
    panels.auth(ctx).install();
    installSectionNav();
    panels.template(ctx).install();
  }

  THEME_STATE = initial();
  paintTheme();
  wire();
  if (global.YTVDLT && global.YTVDLT.shell) {
    global.YTVDLT.shell.boot({ 'settings': function () { /* already here */ } });
  }
  global.YTVDLTSettings = { state: THEME_STATE, paintTheme: paintTheme, switchLocale: switchLocale };
})(typeof window === 'undefined' ? this : window);
