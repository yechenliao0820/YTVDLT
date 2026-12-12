/**
 * engine-update-view.js — 设置页引擎更新的有状态视图（D-321）。
 *
 * 从 `engine-panel.js` 拆出来的原因：D-321 把「检查 → 提示 → 一键下载 →
 * 进度 → 取消」做成了有状态的一小块，塞回面板会让那个文件从 244 行涨到 400+
 * （文件预算只降不升，而且这确实不是同一件事）。面板本身仍负责搬运开关与
 * 页面装配，这里只负责一个状态机的绘制与动作。
 *
 * 依赖注入：ctx = { doc, t, call }，与面板完全同构；不读全局、不碰 Electron。
 * 主进程的相位/进度从 COMPONENT_STATUS 的 `engine` 字段轮询获得。
 */
(function (global) {
  'use strict';
  global.YTVDLTSettingsPanels = global.YTVDLTSettingsPanels || {};
  global.YTVDLTSettingsPanels.engineUpdateView = function createEngineUpdateView(ctx) {
    var doc = ctx.doc;
    var t = ctx.t;
    var invokeBridge = ctx.call;

    var CHANNELS = {
      status: 'ytvdlt:component:status',
      check: 'ytvdlt:component:check',
      download: 'ytvdlt:component:download',
      cancel: 'ytvdlt:component:cancel'
    };

    /** Last EngineUpdateState from the main process; null = legacy build. */
    var engineState = null;
    /** A check/download/cancel round-trip is in flight. */
    var busy = false;
    var poll = null;

    function node(id) { return doc.getElementById(id); }

    function setState(state, text) {
      var element = node('settings-components');
      if (element === null) return;
      element.setAttribute('data-component-state', state);
      element.textContent = text;
    }

    function formatBytes(value) {
      if (typeof value !== 'number' || !isFinite(value) || value < 0) return '—';
      var units = ['B', 'KB', 'MB', 'GB', 'TB'];
      var size = value;
      var index = 0;
      while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; }
      var digits = size >= 100 || index === 0 ? 0 : 1;
      return size.toFixed(digits) + ' ' + units[index];
    }

    function active(state) {
      return state !== null && (state.phase === 'downloading' || state.phase === 'installing');
    }

    function ensurePoll() {
      if (poll !== null) return;
      poll = setInterval(function () {
        if (doc.visibilityState === 'hidden') return;
        if (!active(engineState) && !busy) {
          clearInterval(poll);
          poll = null;
          return;
        }
        refresh();
      }, 900);
    }

    function paint(engine) {
      engineState = engine;
      var current = node('settings-engine-current');
      var latest = node('settings-engine-latest');
      var button = node('settings-engine-update');
      var check = node('settings-engine-check');
      var phase = String(engine.phase || 'idle');
      var downloading = phase === 'downloading';
      var installing = phase === 'installing';

      if (current !== null) {
        current.textContent = engine.installedVersion
          ? t('settings.engine.installed', { version: engine.installedVersion })
          : t('settings.engine.missing');
      }
      if (latest !== null) {
        latest.textContent = engine.latestVersion
          ? t('settings.engine.latest', { version: engine.latestVersion })
          : t('settings.engine.unknown');
      }
      // D-333: 便携版不能就地换引擎（运行时在会被清空的临时目录里）。两个按钮都关掉，
      // 原因用本语言字典而不是主进程原句——英文界面不会因此显示中文。
      if (engine.supported === false) {
        if (check !== null) check.disabled = true;
        if (button !== null) button.disabled = true;
        setState('no-source', t('settings.engine.portableUnsupported'));
        return;
      }
      if (check !== null) check.disabled = busy || downloading || installing || phase === 'checking';
      if (button !== null) {
        // D-320's rule, reused: while bytes move this ONE button becomes the
        // cancel affordance and must stay enabled although `download` is pending.
        button.disabled = downloading ? false
          : (busy || installing || phase === 'checking' || !engine.updateAvailable);
        button.removeAttribute('data-i18n');
        button.textContent = downloading ? t('update.cancelDownload')
          : installing ? t('settings.engine.updating')
            : phase === 'checking' ? t('settings.app.checking')
              : engine.updateAvailable ? t('settings.engine.update') : t('settings.engine.uptodate');
      }

      if (downloading) {
        var total = typeof engine.totalBytes === 'number' ? engine.totalBytes : null;
        setState('running', t('update.downloading', {
          done: formatBytes(engine.downloadedBytes || 0),
          total: total === null ? '—' : formatBytes(total)
        }));
        ensurePoll();
        return;
      }
      if (installing) {
        setState('running', t('settings.engine.updating'));
        ensurePoll();
        return;
      }
      if (phase === 'error') {
        setState('failed', engine.message || t('settings.engine.failed', { reason: '—' }));
        return;
      }
      if (engine.updateAvailable && engine.latestVersion) {
        setState('available', t('settings.engine.available', {
          from: engine.installedVersion || '?',
          to: engine.latestVersion
        }));
        return;
      }
      setState('idle', engine.message || t('settings.engine.uptodate'));
    }

    function settle(result) {
      busy = false;
      if (result && typeof result === 'object' && result.state && typeof result.state === 'object') {
        paint(result.state);
        if (active(result.state)) ensurePoll();
        return;
      }
      if (result && typeof result === 'object' && result.ok === false
        && typeof result.message === 'string') {
        setState('failed', result.message);
      }
      refresh();
    }

    /**
     * D-344: an answer without the `engine` field (old build, or the proxy's
     * not-ready state) used to paint nothing, leaving the panel on
     * 「组件版本读取中…」/「正在检查…」 forever. Fall back to the component list so
     * the panel always reaches a terminal text.
     */
    function paintComponentList(status) {
      var components = status !== null && typeof status === 'object'
        && Array.isArray(status.components) ? status.components : [];
      var current = node('settings-engine-current');
      components.forEach(function (component) {
        if (current === null || component === null || component.id !== 'yt-dlp') return;
        current.textContent = component.installed
          ? t('settings.engine.installed', { version: component.version || '?' })
          : t('settings.engine.missing');
      });
      var list = components.map(function (component) {
        return component.label + ' ' + (component.installed ? (component.version || '?') : '×');
      }).join(' / ');
      setState('idle', t('settings.component.idle', { list: list }));
    }

    function refresh() {
      var pending = invokeBridge(CHANNELS.status, {});
      if (pending === null) {
        setState('offline', t('settings.offlineCheck'));
        return null;
      }
      return Promise.resolve(pending).then(function (status) {
        var engine = status !== null && typeof status === 'object'
          && status.engine !== null && typeof status.engine === 'object' ? status.engine : null;
        if (engine !== null) paint(engine);
        else paintComponentList(status);
        return engine;
      }).catch(function () {
        setState('offline', t('settings.offlineCheck'));
        return null;
      });
    }

    function check() {
      var button = node('settings-engine-check');
      var wasDisabled = button === null ? false : button.disabled;
      if (button !== null) button.disabled = true;
      busy = true;
      setState('checking', t('settings.app.checking'));
      var pending = invokeBridge(CHANNELS.check, {});
      if (pending === null) {
        busy = false;
        if (button !== null) button.disabled = wasDisabled;
        setState('offline', t('settings.offlineCheck'));
        return;
      }
      Promise.resolve(pending).then(settle).catch(function (error) {
        busy = false;
        setState('failed', t('settings.engine.checkFailed', { reason: String(error) }));
      }).then(function () {
        busy = false;
        if (button !== null) button.disabled = false;
      });
    }

    function download() {
      busy = true;
      setState('running', t('settings.engine.updating'));
      ensurePoll();
      var pending = invokeBridge(CHANNELS.download, {});
      if (pending === null) {
        busy = false;
        setState('offline', t('settings.offlineCheck'));
        return;
      }
      Promise.resolve(pending).then(settle).catch(function (error) {
        busy = false;
        setState('failed', t('settings.engine.failed', { reason: String(error) }));
        refresh();
      });
    }

    function cancel() {
      var pending = invokeBridge(CHANNELS.cancel, {});
      if (pending === null) return;
      Promise.resolve(pending).then(settle).catch(function () { refresh(); });
    }

    /** One button, two jobs: 取消下载 while bytes move, otherwise start download. */
    function primary() {
      if (engineState !== null && engineState.phase === 'downloading') cancel();
      else download();
    }

    function install() {
      var checkButton = node('settings-engine-check');
      if (checkButton !== null) checkButton.addEventListener('click', check);
      var primaryButton = node('settings-engine-update');
      if (primaryButton !== null) primaryButton.addEventListener('click', primary);
      refresh();
    }

    return { install: install, refresh: refresh, paint: paint, primary: primary };
  };
})(typeof window === 'undefined' ? this : window);
