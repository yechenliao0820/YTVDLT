/**
 * engine-panel.js — settings page · yt-dlp 引擎更新面板 (P2, D-297).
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
 *     fan-out (D-166 engine-auto switch repaint).
 */
(function (global) {
  'use strict';
  global.YTVDLTSettingsPanels = global.YTVDLTSettingsPanels || {};
  global.YTVDLTSettingsPanels.engine = function createEnginePanel(ctx) {
    var doc = ctx.doc;
    var t = ctx.t;
    var invokeBridge = ctx.call; // verbatim alias: the moved bodies are unchanged

    /** Same shape guard settings.js uses for `__YTVDLT_SETTINGS__`. */
    function settingsInjected() {
      var injected = global.__YTVDLT_SETTINGS__;
      return injected !== null && typeof injected === 'object' ? injected : {};
    }

    /* --- D-67 / 0.2.1 (D-94): yt-dlp 引擎更新 ----------------------------- */

    var COMPONENT_CHANNELS = {
      status: 'ytvdlt:component:status',
      update: 'ytvdlt:component:update',
      check: 'ytvdlt:component:check'
    };

    function setComponentState(state, text) {
      var element = doc.getElementById('settings-components');
      if (element === null) return;
      element.setAttribute('data-component-state', state);
      element.textContent = text;
    }

    function versionList(components) {
      return (components || []).map(function (component) {
        return component.label + ' ' + (component.installed ? (component.version || '?') : '×');
      }).join(' / ');
    }

    /** yt-dlp is the only component that matters for "downloads stop working". */
    function ytdlpOf(components) {
      var list = components || [];
      for (var i = 0; i < list.length; i += 1) {
        if (list[i] && list[i].id === 'yt-dlp') return list[i];
      }
      return list.length > 0 ? list[0] : null;
    }

    function paintEngine(status) {
      var component = ytdlpOf(status && status.components);
      var current = doc.getElementById('settings-engine-current');
      var latest = doc.getElementById('settings-engine-latest');
      var button = doc.getElementById('settings-engine-update');
      var check = doc.getElementById('settings-engine-check');
      if (component === null) {
        setComponentState('no-source', t('settings.engine.nofeed'));
        if (button !== null) button.disabled = true;
        if (check !== null) check.disabled = true;
        return;
      }
      if (current !== null) {
        current.textContent = component.installed
          ? t('settings.engine.installed', { version: component.version || '?' })
          : t('settings.engine.missing');
      }
      if (latest !== null) {
        latest.textContent = component.latestVersion
          ? t('settings.engine.latest', { version: component.latestVersion })
          : t('settings.engine.unknown');
      }
      var updatable = Boolean(component.feedUrl);
      if (button !== null) button.disabled = !updatable;
      if (check !== null) check.disabled = !component.versionApiUrl && !updatable;

      if (!updatable) {
        setComponentState('no-source', t('settings.engine.nofeed'));
        return;
      }
      if (component.updateAvailable && component.latestVersion) {
        setComponentState('available', t('settings.engine.available', {
          from: component.version || '?',
          to: component.latestVersion
        }));
        return;
      }
      if (component.latestVersion) {
        setComponentState('idle', t('settings.engine.uptodate') + ' · ' + versionList(status.components));
        return;
      }
      setComponentState('idle', t('settings.component.idle', { list: versionList(status.components) }));
    }

    function refreshComponents() {
      var pending = invokeBridge(COMPONENT_CHANNELS.status, {});
      if (pending === null) {
        setComponentState('offline', t('settings.offlineCheck'));
        var button = doc.getElementById('settings-engine-update');
        if (button !== null) button.disabled = true;
        return;
      }
      Promise.resolve(pending).then(paintEngine).catch(function () {
        setComponentState('offline', t('settings.offlineCheck'));
      });
    }

    function checkEngine() {
      var button = doc.getElementById('settings-engine-check');
      // D-190: remember the pre-click state. The trailing `.then` that re-enables
      // the button is skipped by the null (no bridge / throwing invoke) branch,
      // which used to leave both engine buttons disabled until a page reload.
      var wasDisabled = button === null ? false : button.disabled;
      if (button !== null) button.disabled = true;
      setComponentState('checking', t('settings.app.checking'));
      var pending = invokeBridge(COMPONENT_CHANNELS.check, {});
      if (pending === null) {
        if (button !== null) button.disabled = wasDisabled;
        setComponentState('offline', t('settings.offlineCheck'));
        return;
      }
      Promise.resolve(pending).then(function (report) {
        // D-190: `{results: []}` yields `undefined`, not `null`; reading
        // `result.error` from that threw a TypeError which reached the user as a
        // raw English exception string. Guard both empty arrays and sparse holes.
        var results = report && Array.isArray(report.results) ? report.results : [];
        var result = results.length > 0 ? results[0] : null;
        if (result === null || result === undefined) {
          setComponentState('failed', t('settings.engine.unknown'));
          return;
        }
        if (result.error) {
          setComponentState('failed', t('settings.engine.checkFailed', { reason: result.error }));
          return;
        }
        // A fresh check must land in the same shape `paintEngine` expects.
        refreshComponents();
        if (result.updateAvailable) {
          setComponentState('available', t('settings.engine.available', {
            from: result.installedVersion || '?',
            to: result.latestVersion || '?'
          }));
        }
      }).catch(function (error) {
        setComponentState('failed', t('settings.engine.checkFailed', { reason: String(error) }));
      }).then(function () {
        if (button !== null) button.disabled = false;
      });
    }

    function runComponentUpdate() {
      var button = doc.getElementById('settings-engine-update');
      // D-190: same early-return trap as checkEngine — restore the pre-click
      // state instead of leaving the button disabled forever.
      var wasDisabled = button === null ? false : button.disabled;
      if (button !== null) button.disabled = true;
      setComponentState('running', t('settings.engine.updating'));
      var pending = invokeBridge(COMPONENT_CHANNELS.update, {});
      if (pending === null) {
        if (button !== null) button.disabled = wasDisabled;
        setComponentState('offline', t('settings.offlineCheck'));
        return;
      }
      Promise.resolve(pending).then(function (result) {
        if (result && result.ok) {
          var changed = (result.results || []).filter(function (item) { return item.changed; });
          setComponentState('done', changed.length > 0
            ? t('settings.engine.done', { version: changed[0].toVersion || '?' })
            : t('settings.engine.uptodate'));
        } else if (result && result.reason === 'up-to-date') {
          setComponentState('done', t('settings.engine.uptodate'));
        } else if (result && result.ok === false && (result.reason === 'up-to-date')) {
          setComponentState('done', t('settings.engine.uptodate'));
        } else {
          var failed = result && result.results
            ? result.results.filter(function (item) { return item.error || (item.reason && item.reason !== 'up-to-date'); })
            : [];
          var reason = failed.length > 0
            ? (failed[0].error || failed[0].reason || '')
            : ((result && result.reason) || 'unknown');
          setComponentState('failed', t('settings.engine.failed', { reason: reason }));
        }
      }).catch(function (error) {
        setComponentState('failed', t('settings.engine.failed', { reason: String(error) }));
      }).then(function () {
        refreshComponents();
      });
    }

    /** D-166 (P2 D-297): the SETTINGS_GET snapshot repaints the engine-auto switch. */
    function repaintEngineSwitchOnSnapshot(snapshot) {
      var engineAuto = doc.getElementById('settings-engine-auto');
      if (engineAuto !== null && typeof snapshot.autoCheckEngineUpdate === 'boolean') {
        engineAuto.checked = snapshot.autoCheckEngineUpdate;
      }
    }

    /* --- wiring (P2 D-297): moved verbatim from settings.js wire() --------- */

    function installEngine() {
      ctx.notify(repaintEngineSwitchOnSnapshot);
      var engineAuto = doc.getElementById('settings-engine-auto');
      if (engineAuto !== null) {
        engineAuto.checked = settingsInjected().autoCheckEngineUpdate !== false;
        engineAuto.addEventListener('change', function () {
          // D-190: same failure contract as appAuto / autostart.
          var bridge = global.ytvdltBridge;
          if (bridge && typeof bridge.invoke === 'function') {
            try {
              var pending = bridge.invoke('ytvdlt:settings:set', { autoCheckEngineUpdate: engineAuto.checked });
              if (pending && typeof pending.catch === 'function') {
                pending.catch(function () { engineAuto.checked = !engineAuto.checked; });
              }
            } catch (error) {
              engineAuto.checked = !engineAuto.checked;
            }
          }
        });
      }

      var engineCheck = doc.getElementById('settings-engine-check');
      if (engineCheck !== null) engineCheck.addEventListener('click', checkEngine);
      var engineUpdate = doc.getElementById('settings-engine-update');
      if (engineUpdate !== null) engineUpdate.addEventListener('click', runComponentUpdate);

      refreshComponents();
    }

    return { install: installEngine };
  };
})(typeof window === 'undefined' ? this : window);
