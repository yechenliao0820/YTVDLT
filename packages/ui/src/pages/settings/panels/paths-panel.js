/**
 * paths-panel.js — settings page · 下载位置面板 (P2, D-297).
 *
 * Moved VERBATIM from settings.js (owner task book P2: settings.js 面板拆分，
 * 行为等价). The only non-verbatim adaptations, both recorded in D-297:
 *   - re-indentation to the factory nesting level;
 *   - `offlineText()` → `t('settings.offlineCheck')` — the literal strings moved
 *     into the i18n catalogue byte-for-byte, so the locale lookup goes through
 *     the ctx translator instead of THEME_STATE (panels never touch THEME_STATE).
 *
 * Load-time contract (P2): zero DOM, zero bridge calls — the IIFE below only
 * registers the factory on the shared `YTVDLTSettingsPanels` namespace.
 * settings.js calls `install()` in its fixed boot order.
 *
 * ctx: { doc, t, call, notify }
 *   - doc / t / call: the page document, translator and bridge invoker;
 *   - notify(handler): subscribe to the page-level SETTINGS_GET snapshot
 *     fan-out (D-178 path-row repaint).
 */
(function (global) {
  'use strict';
  global.YTVDLTSettingsPanels = global.YTVDLTSettingsPanels || {};
  global.YTVDLTSettingsPanels.paths = function createPathsPanel(ctx) {
    var doc = ctx.doc;
    var t = ctx.t;
    var invokeBridge = ctx.call; // verbatim alias: the moved bodies are unchanged

    /* --- 0.2.1 (D-98): 下载位置 ------------------------------------------- */

    var PATH_CHANNEL = 'ytvdlt:path:action';

    function paintPaths(snapshot) {
      ['video', 'audio'].forEach(function (kind) {
        var node = doc.getElementById('settings-path-' + kind);
        if (node === null) return;
        var value = snapshot && typeof snapshot[kind + 'Dir'] === 'string' ? snapshot[kind + 'Dir'] : '';
        node.textContent = value === '' ? '—' : value;
        // The row is elided; `title` is the only way to read the whole path.
        node.setAttribute('title', value);
      });
    }

    function pathNote(text, state) {
      var note = doc.getElementById('settings-path-note');
      if (note === null) return;
      note.removeAttribute('data-i18n');
      note.textContent = text;
      note.setAttribute('data-path-state', state);
    }

    /** pick / reset / open — the main process owns the dialog and the write. */
    function pathAction(action, kind) {
      var pending = invokeBridge(PATH_CHANNEL, { action: action, kind: kind });
      if (pending === null) { pathNote(t('settings.offlineCheck'), 'error'); return; }
      Promise.resolve(pending).then(function (result) {
        if (result && result.paths) paintPaths(result.paths);
        if (result === null || result === undefined) return;
        if (result.canceled === true) return;
        if (result.ok === true) {
          if (action === 'open') { pathNote(t('settings.paths.hint'), 'idle'); return; }
          pathNote(t('settings.paths.saved', { path: result.path || '' }), 'ok');
          return;
        }
        pathNote(t('settings.paths.failed', { reason: result.error || '' }), 'error');
      }).catch(function (error) {
        pathNote(t('settings.paths.failed', { reason: String(error) }), 'error');
      });
    }

    /** D-178 (P2 D-297): the SETTINGS_GET snapshot repaints both path rows. */
    function repaintPathsOnSnapshot(snapshot) {
      paintPaths(snapshot);
    }

    /* --- wiring (P2 D-297): moved verbatim from settings.js wire() --------- */

    function installPaths() {
      ctx.notify(repaintPathsOnSnapshot);
      doc.querySelectorAll('[data-path-action]').forEach(function (button) {
        button.addEventListener('click', function () {
          pathAction(
            button.getAttribute('data-path-action'),
            button.getAttribute('data-path-kind') === 'audio' ? 'audio' : 'video'
          );
        });
      });
    }

    return { install: installPaths };
  };
})(typeof window === 'undefined' ? this : window);
