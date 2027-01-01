/**
 * app-update-panel.js — settings page · 应用本体更新面板 (P2, D-297).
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
 *     fan-out (D-166 / D-286 switch repaints).
 */
(function (global) {
  'use strict';
  global.YTVDLTSettingsPanels = global.YTVDLTSettingsPanels || {};
  global.YTVDLTSettingsPanels.appUpdate = function createAppUpdatePanel(ctx) {
    var doc = ctx.doc;
    var t = ctx.t;
    var invokeBridge = ctx.call; // verbatim alias: the moved bodies are unchanged

    /** Same shape guard settings.js uses for `__YTVDLT_SETTINGS__`. */
    function settingsInjected() {
      var injected = global.__YTVDLT_SETTINGS__;
      return injected !== null && typeof injected === 'object' ? injected : {};
    }

    function setHidden(node, hidden) {
      if (node !== null && node !== undefined) node.setAttribute('hidden', hidden ? 'true' : 'false');
    }

    var manualFeedbackTimer = null;
    /** D-376: explicit, localized confirmation next to the clicked button.
     *  Live-only dynamic DOM (D-139), so static file:// baselines stay frozen;
     *  auto-hides after 6 s to avoid leaving stale "up to date" text around. */
    function showManualFeedback(text, tone) {
      if (!text || typeof doc.createElement !== 'function') return;
      var block = doc.getElementById('settings-app-block');
      if (block === null || block === undefined) return;
      var node = doc.getElementById('settings-app-feedback');
      if (node === null || node === undefined) {
        node = doc.createElement('p');
        node.id = 'settings-app-feedback';
        node.setAttribute('role', 'status');
        var stateNode = doc.getElementById('settings-app-state');
        if (stateNode !== null && stateNode !== undefined && stateNode.parentNode !== null
            && stateNode.parentNode !== undefined
            && typeof stateNode.parentNode.insertBefore === 'function') {
          stateNode.parentNode.insertBefore(node, stateNode);
        } else {
          block.appendChild(node);
        }
      }
      node.textContent = text;
      node.setAttribute('data-tone', tone);
      node.setAttribute('hidden', 'false');
      if (node.style && typeof node.style === 'object') {
        node.style.cssText = 'margin:6px 0 0;padding:6px 10px;border-radius:6px;font-size:12px;'
          + 'border:1px solid var(--line);background:var(--accent-soft);'
          + (tone === 'error' ? 'color:var(--danger);' : 'color:var(--ink);');
      }
      if (manualFeedbackTimer !== null) clearTimeout(manualFeedbackTimer);
      manualFeedbackTimer = setTimeout(function () {
        node.setAttribute('hidden', 'true');
        manualFeedbackTimer = null;
      }, 6000);
    }

    /* --- 0.2.1 (D-93): 应用本体更新 --------------------------------------- */

    var APP_CHANNELS = {
      status: 'ytvdlt:appUpdate:status',
      action: 'ytvdlt:appUpdate:action'
    };

    function formatBytes(value) {
      if (typeof value !== 'number' || !isFinite(value) || value < 0) return '—';
      var units = ['B', 'KB', 'MB', 'GB', 'TB'];
      var size = value;
      var index = 0;
      while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; }
      var digits = size >= 100 || index === 0 ? 0 : 1;
      return size.toFixed(digits) + ' ' + units[index];
    }

    var appBusy = false;
    var appFeedback = '';

    function paintApp(update) {
      var block = doc.getElementById('settings-app-block');
      var current = doc.getElementById('settings-app-current');
      var stateNode = doc.getElementById('settings-app-state');
      var checkButton = doc.getElementById('settings-app-update');
      var pageButton = doc.getElementById('settings-app-page');
      if (update === null || typeof update !== 'object') {
        if (stateNode !== null) stateNode.textContent = t('settings.offlineCheck');
        if (checkButton !== null) checkButton.disabled = true;
        return;
      }

      var version = update.currentVersion || '';
      if (current !== null && version !== '') current.textContent = t('settings.app.current', { version: version });

      var phase = String(update.phase || 'idle');
      var text = '';
      if (phase === 'checking') text = t('settings.app.checking');
      else if (phase === 'available') text = t('settings.app.available', { version: (update.latest && update.latest.version) || '' });
      else if (phase === 'downloading') {
        var total = typeof update.totalBytes === 'number' ? update.totalBytes : null;
        text = t('update.downloading', {
          done: formatBytes(update.downloadedBytes || 0),
          total: total === null ? '—' : formatBytes(total)
        });
      } else if (phase === 'paused') {
        // D-383: paused keeps the saved byte count visible and offers resume.
        var pausedTotal = typeof update.totalBytes === 'number' ? update.totalBytes : null;
        text = t('update.paused', {
          done: formatBytes(update.downloadedBytes || 0),
          total: pausedTotal === null ? '—' : formatBytes(pausedTotal)
        });
      } else if (phase === 'ready') text = t('update.ready');
      else if (phase === 'error') text = t('settings.app.error', { reason: update.message || '—' });
      else if (update.message) text = update.message;
      else text = t('settings.app.uptodate');

      if (stateNode !== null) {
        stateNode.textContent = appFeedback || text;
        stateNode.setAttribute('data-update-state', phase);
      }
      if (block !== null) block.setAttribute('data-update-state', phase);
      if (checkButton !== null) {
        // D-320: while a download is in flight the SAME button becomes the
        // cancel affordance. It used to stay disabled with the label
        // 「检查更新」 for the whole transfer — the only way out was quitting
        // the app (the dialog had a cancel button, Settings never did).
        checkButton.disabled = (phase === 'downloading' || phase === 'paused')
          ? false : (appBusy || phase === 'checking');
        checkButton.removeAttribute('data-i18n');
        checkButton.textContent = phase === 'downloading' ? t('update.cancelDownload')
          : phase === 'paused' ? t('update.resumeDownload')
            : phase === 'ready' ? t('update.install')
              : phase === 'available' ? t('update.download') : t('settings.app.check');
      }
      // D-383: the secondary button pauses while downloading and cancels a
      // paused download (the primary button resumes / cancels as before).
      var pauseButton = doc.getElementById('settings-app-pause');
      if (pauseButton !== null) {
        var showPause = phase === 'downloading' || phase === 'paused';
        pauseButton.setAttribute('hidden', showPause ? 'false' : 'true');
        pauseButton.disabled = appBusy && phase !== 'downloading' && phase !== 'paused';
        pauseButton.removeAttribute('data-i18n');
        pauseButton.textContent = phase === 'paused' ? t('update.cancelDownload') : t('update.pauseDownload');
      }
      if (pageButton !== null) {
        var hasPage = Boolean(update.latest && update.latest.pageUrl);
        setHidden(pageButton, !hasPage);
        pageButton.removeAttribute('data-i18n');
        pageButton.textContent = t('settings.app.page');
      }
    }

    function readAppState() {
      var pending = invokeBridge(APP_CHANNELS.status, {});
      if (pending === null) { paintApp(null); return; }
      Promise.resolve(pending).then(paintApp).catch(function () { paintApp(null); });
    }

    function appAction(action) {
      // D-320: `appBusy` stays true for the WHOLE transfer (the main process
      // answers `download` only when it finishes or fails), so the guard used
      // to swallow the one action that must break that wait. Cancelling is the
      // exception; every other action still queues behind the download.
      if (appBusy && action !== 'cancel-download' && action !== 'pause-download') return;
      appBusy = true;
      appFeedback = '';
      var button = doc.getElementById('settings-app-update');
      if (button !== null) button.disabled = true;
      var pending = invokeBridge(APP_CHANNELS.action, { action: action });
      if (pending === null) { appBusy = false; paintApp(null); return; }
      Promise.resolve(pending).then(function (result) {
        appBusy = action === 'install' && result && result.ok === true;
        if (result && result.message && (result.ok === false || action === 'install')) {
          appFeedback = result.message;
        }
        // D-376: a manual check must ALWAYS answer — including "already latest".
        // The main process sets phase=idle with a Chinese message, so use the
        // page's localized catalogue for the success states and its real
        // message for failures.
        if (action === 'check' && result) {
          var nextPhase = result.state ? String(result.state.phase || 'idle') : '';
          var feedback = result.ok === false
            ? (result.message || t('settings.app.error', { reason: '—' }))
            : nextPhase === 'available'
              ? t('settings.app.available', {
                version: (result.state.latest && result.state.latest.version) || ''
              })
              : t('settings.app.uptodate');
          showManualFeedback(feedback, result.ok === false ? 'error' : 'info');
        }
        if (result && result.state) paintApp(result.state);
        else readAppState();
      }).catch(function (error) {
        appBusy = false;
        appFeedback = t('settings.app.error', { reason: String(error) });
        if (action === 'check') showManualFeedback(appFeedback, 'error');
        readAppState();
      });
    }

    /** D-166 / D-286 (P2 D-297): the SETTINGS_GET snapshot repaints both switches. */
    function repaintUpdateSwitchesOnSnapshot(snapshot) {
      var appAuto = doc.getElementById('settings-app-auto');
      if (appAuto !== null && typeof snapshot.autoCheckAppUpdate === 'boolean') {
        appAuto.checked = snapshot.autoCheckAppUpdate;
      }
      var cleanupAuto = doc.getElementById('settings-update-cleanup');
      if (cleanupAuto !== null && typeof snapshot.autoCleanUpdateInstaller === 'boolean') {
        cleanupAuto.checked = snapshot.autoCleanUpdateInstaller;
      }
    }

    /* --- wiring (P2 D-297): moved verbatim from settings.js wire() --------- */

    function installAppUpdate() {
      ctx.notify(repaintUpdateSwitchesOnSnapshot);
      // 0.2.1 (D-93 / D-94): the two update switches persist through SETTINGS_SET,
      // which is the only channel that actually writes config.json.
      var appAuto = doc.getElementById('settings-app-auto');
      if (appAuto !== null) {
        appAuto.checked = settingsInjected().autoCheckAppUpdate !== false;
        appAuto.addEventListener('change', function () {
          // D-190: mirror the autostart switch — a rejected SETTINGS_SET used to
          // be an unhandled rejection and left the checkbox lying about config.
          var bridge = global.ytvdltBridge;
          if (bridge && typeof bridge.invoke === 'function') {
            try {
              var pending = bridge.invoke('ytvdlt:settings:set', { autoCheckAppUpdate: appAuto.checked });
              if (pending && typeof pending.catch === 'function') {
                pending.catch(function () { appAuto.checked = !appAuto.checked; });
              }
            } catch (error) {
              appAuto.checked = !appAuto.checked;
            }
          }
        });
      }

      // D-286: delete the applied installer on the next launch. Default ON —
      // the switch only exists so the user can keep the package deliberately.
      var cleanupAuto = doc.getElementById('settings-update-cleanup');
      if (cleanupAuto !== null) {
        cleanupAuto.checked = settingsInjected().autoCleanUpdateInstaller !== false;
        cleanupAuto.addEventListener('change', function () {
          // D-190: same failure contract as appAuto / engineAuto — a rejected
          // SETTINGS_SET must not leave the checkbox lying about config.
          var bridge = global.ytvdltBridge;
          if (bridge && typeof bridge.invoke === 'function') {
            try {
              var pending = bridge.invoke('ytvdlt:settings:set', { autoCleanUpdateInstaller: cleanupAuto.checked });
              if (pending && typeof pending.catch === 'function') {
                pending.catch(function () { cleanupAuto.checked = !cleanupAuto.checked; });
              }
            } catch (error) {
              cleanupAuto.checked = !cleanupAuto.checked;
            }
          }
        });
      }

      var appCheck = doc.getElementById('settings-app-update');
      if (appCheck !== null) {
        appCheck.addEventListener('click', function () {
          var current = doc.getElementById('settings-app-block');
          var phase = current === null ? 'idle' : current.getAttribute('data-update-state');
          // D-320: one button, four states. `downloading` must reach the
          // cancel channel — the poll keeps `data-update-state` in sync even
          // while the download action's own promise is still pending (D-141).
          // D-383: `paused` becomes the resume affordance (cancel moves to the
          // secondary button below while paused).
          appAction(phase === 'downloading' ? 'cancel-download'
            : phase === 'paused' ? 'resume-download'
            : phase === 'ready' ? 'install'
              : phase === 'available' ? 'download' : 'check');
        });
      }
      // D-383: the pause / cancel-paused button is injected ONLY in the live
      // app (a real preload bridge exists) — the file:// static preview keeps
      // its frozen DOM and screenshot baseline byte for byte.
      if (doc.getElementById('settings-app-pause') === null
          && typeof global !== 'undefined' && global.ytvdltBridge
          && typeof doc.createElement === 'function' && appCheck !== null
          && typeof appCheck.insertAdjacentElement === 'function') {
        var injectedPause = doc.createElement('button');
        injectedPause.setAttribute('type', 'button');
        injectedPause.id = 'settings-app-pause';
        injectedPause.setAttribute('hidden', 'true');
        appCheck.insertAdjacentElement('afterend', injectedPause);
      }
      var appPause = doc.getElementById('settings-app-pause');
      if (appPause !== null) {
        appPause.addEventListener('click', function () {
          var current = doc.getElementById('settings-app-block');
          var phase = current === null ? 'idle' : current.getAttribute('data-update-state');
          appAction(phase === 'paused' ? 'cancel-download' : 'pause-download');
        });
      }
      var appPage = doc.getElementById('settings-app-page');
      if (appPage !== null) appPage.addEventListener('click', function () { appAction('open-page'); });

      readAppState();
      // The queue dialog polls the same state; here it only has to keep the card
      // honest while a download is in flight.
      setInterval(function () {
        if (doc.visibilityState === 'hidden') return;
        var block = doc.getElementById('settings-app-block');
        var phase = block === null ? 'idle' : block.getAttribute('data-update-state');
        // D-141: `appBusy` is the ONLY signal that exists while `download` is
        // still pending — the main process answers that action when the transfer
        // finishes, so `data-update-state` stays `available` for the whole
        // download. Gating on the phase alone froze the card: no text updates and
        // no progress for minutes, then a jump straight to "install now".
        if (appBusy || phase === 'downloading' || phase === 'checking') readAppState();
      }, 1500);
    }

    return { install: installAppUpdate };
  };
})(typeof window === 'undefined' ? this : window);
