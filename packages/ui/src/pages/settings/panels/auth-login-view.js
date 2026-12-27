/**
 * auth-login-view.js — 设置页「账号与认证」的应用内登录视图（D-346）。
 *
 * 从 `auth-panel.js` 拆出来的原因与 `engine-update-view.js` 相同：登录是一条
 * 有自己状态机（登录中 / 完成 / 取消 / 失败）的独立流程，塞回面板会让那个文件
 * 越过 600 行的硬上限，而且这确实不是同一件事。面板仍负责 section 装配、Profile
 * 列表与手动导入；这里只负责「登录网站 / 完成登录 / 登录中 / 取消 / 退出登录」。
 *
 * 依赖注入：ctx = { doc, t, call, report }——`report(message, state)` 是面板的
 * 状态行（一个 section 只有一条），加载期零 DOM、零 bridge、不读全局状态。
 *
 * 只显示非敏感状态：网站显示名、登录状态、是否支持应用内登录。登录地址、来源、
 * Cookie 值、任何路径都不会出现在这里——主进程压根不回这些字段。
 */
(function (global) {
  'use strict';
  global.YTVDLTSettingsPanels = global.YTVDLTSettingsPanels || {};
  global.YTVDLTSettingsPanels.authLoginView = function createAuthLoginView(ctx) {
    var doc = ctx.doc;
    var t = ctx.t;
    var call = ctx.call;
    var report = ctx.report;

    var CHANNELS = {
      providers: 'ytvdlt:auth:provider:list',
      loginStart: 'ytvdlt:auth:login:start',
      loginComplete: 'ytvdlt:auth:login:complete',
      loginCancel: 'ytvdlt:auth:login:cancel',
      logout: 'ytvdlt:auth:logout'
    };

    var ERROR_KEYS = {
      AUTH_UNAVAILABLE: 'settings.auth.error.unavailable',
      AUTH_ENCRYPTION_UNAVAILABLE: 'settings.auth.error.encryption',
      AUTH_VAULT_CORRUPT: 'settings.auth.error.corrupt',
      AUTH_PROFILE_NOT_FOUND: 'settings.auth.error.notFound',
      AUTH_WRITE_FAILED: 'settings.auth.error.writeFailed',
      AUTH_PROVIDER_UNKNOWN: 'settings.auth.error.providerUnknown',
      AUTH_LOGIN_NOT_SUPPORTED: 'settings.auth.error.loginNotSupported',
      AUTH_LOGIN_ACTIVE: 'settings.auth.error.loginActive',
      AUTH_LOGIN_NOT_ACTIVE: 'settings.auth.error.loginNotActive',
      AUTH_LOGIN_WINDOW_FAILED: 'settings.auth.error.loginWindow',
      AUTH_LOGIN_NO_CREDENTIALS: 'settings.auth.error.noCredentials',
      AUTH_SESSION_READ_FAILED: 'settings.auth.error.sessionRead',
      AUTH_LOGOUT_UNSUPPORTED: 'settings.auth.error.logoutUnsupported',
      AUTH_SESSION_CLEAR_FAILED: 'settings.auth.error.sessionClear'
    };

    var nodes = { providers: null, loginBox: null, loginState: null };
    /** 正在进行的登录（providerId）；窗口本身在主进程，这里只记「谁」。 */
    var loginProviderId = null;
    /**
     * D-352: 最近一次拿到的两份数据，各自缓存。
     *
     * 登录状态来自 **Profile 列表**（主进程认证服务），网站列表来自
     * **Provider 列表**（注册表）。这两份是两个通道、两条异步链，谁先回来不一定；
     * 只缓存其中一份会让「已登录」在另一次重绘里被抹回「登录」。所以两边都存，
     * 任何一边更新都整块重画。
     */
    var providers = [];
    var profiles = [];
    /**
     * D-352: 「网站列表还没拿到」与「拿到了但是空的」是两件事。
     *
     * 面板装载时会先把 Profile 列表推过来（`setProfiles`），此时 provider 通道可能
     * 还没应答；如果这时就按「空列表」重画，会多出一句「还没有任何网站通过核对」——
     * 那是谎报。只有真的收到过一次 provider 应答，才允许画这一块。
     */
    var providersLoaded = false;

    function text(tag, className, content) {
      var element = doc.createElement(tag);
      if (className !== undefined) element.className = className;
      if (content !== undefined) element.textContent = content;
      return element;
    }

    function button(id, label, onClick) {
      var element = doc.createElement('button');
      element.type = 'button';
      element.id = id;
      element.textContent = label;
      element.addEventListener('click', onClick);
      return element;
    }

    function errorText(code) {
      var key = ERROR_KEYS[code];
      return t(key === undefined ? 'settings.auth.error.generic' : key);
    }

    function codeOf(result) {
      return result && typeof result.code === 'string' ? result.code : 'AUTH_UNAVAILABLE';
    }

    /**
     * 清空容器。不用 `while (node.firstChild !== null)`：测试 harness 的假 DOM
     * 没有 `firstChild`（是 `undefined`），那个循环会永远转下去（手册坑 60）。
     */
    function clear(node) {
      if (node === null) return;
      if (typeof node.replaceChildren === 'function') {
        node.replaceChildren();
        return;
      }
      var guard = 0;
      while (node.children && node.children.length > 0 && guard < 500) {
        node.removeChild(node.children[0]);
        guard += 1;
      }
    }

    /** 面板在自己的 section 里挂这两块；这里不碰任何既有节点。 */
    function build() {
      var providers = doc.createElement('div');
      providers.id = 'settings-auth-providers';

      var loginBox = doc.createElement('div');
      loginBox.id = 'settings-auth-login-box';
      loginBox.setAttribute('hidden', 'true');
      var loginState = text('p', 'note', '');
      loginState.id = 'settings-auth-login-state';
      loginBox.appendChild(loginState);
      var actions = doc.createElement('div');
      actions.className = 'row';
      var finish = button('settings-auth-login-finish', t('settings.auth.loginFinish'), finishLogin);
      finish.className = 'primary';
      actions.appendChild(finish);
      actions.appendChild(button('settings-auth-login-cancel', t('settings.auth.loginCancel'), cancelLogin));
      loginBox.appendChild(actions);

      nodes = { providers: providers, loginBox: loginBox, loginState: loginState };
      return { providers: providers, loginBox: loginBox };
    }

    /**
     * D-352 · 这个网站当前用哪个 Profile。
     *
     * 一个站点可能同时有「应用内登录」和「手动导入」两份凭据（A1 与 A3 并存）。
     * 显示优先级：应用内登录（它带着站点会话，能退出登录）→ 最近更新的那份。
     * 只读 DTO 的非敏感字段，不涉及任何 Cookie 值。
     */
    function profileFor(providerId) {
      var best = null;
      for (var i = 0; i < profiles.length; i += 1) {
        var entry = profiles[i];
        if (entry === null || typeof entry !== 'object' || entry.providerId !== providerId) continue;
        if (best === null) { best = entry; continue; }
        if (best.source !== 'embedded-login' && entry.source === 'embedded-login') { best = entry; continue; }
        if (best.source === entry.source
          && String(entry.updatedAt || '') > String(best.updatedAt || '')) best = entry;
      }
      return best;
    }

    /** D-352: 一句话说明这个网站有没有凭据——这正是业主看不到的那一行。 */
    function stateTextOf(profile) {
      if (profile === null) return t('settings.auth.providerSignedOut');
      var name = typeof profile.displayName === 'string' && profile.displayName !== ''
        ? profile.displayName : profile.providerId;
      if (profile.validationStatus === 'expired') {
        return t('settings.auth.providerExpired', { name: name });
      }
      if (profile.source === 'embedded-login') return t('settings.auth.providerSignedIn', { name: name });
      return t('settings.auth.providerConfigured', { name: name });
    }

    function renderProviders() {
      if (nodes.providers === null || !providersLoaded) return;
      clear(nodes.providers);
      if (providers.length === 0) {
        // 注册表为空是如实的状态：没有任何网站通过了「允许嵌入式登录」的核对。
        nodes.providers.appendChild(text('p', 'note', t('settings.auth.loginNone')));
        return;
      }
      providers.forEach(function (provider) {
        var row = doc.createElement('div');
        row.className = 'row';
        row.setAttribute('data-auth-provider', provider.providerId);
        row.appendChild(text('span', 'label', provider.displayName));
        if (provider.supportsEmbeddedLogin !== true) {
          row.appendChild(text('span', 'note', t('settings.auth.manualOnly')));
          nodes.providers.appendChild(row);
          return;
        }
        var profile = profileFor(provider.providerId);
        var state = text('span', 'note', stateTextOf(profile));
        state.setAttribute('data-auth-state', profile === null ? 'signed-out' : 'signed-in');
        row.appendChild(state);
        var login = doc.createElement('button');
        login.type = 'button';
        login.setAttribute('data-auth-login', provider.providerId);
        // 已有凭据时这一行说的是「重新登录」——同一个动作，不同的含义。
        login.textContent = t(profile === null ? 'settings.auth.login' : 'settings.auth.relogin');
        login.addEventListener('click', function () { start(provider.providerId); });
        row.appendChild(login);
        nodes.providers.appendChild(row);
      });
    }

    function paintProviders(list) {
      providers = Array.isArray(list) ? list : [];
      providersLoaded = true;
      renderProviders();
    }

    /** D-352: 面板把 Profile 列表推过来（同一 section 内的两条链，不额外发 IPC）。 */
    function setProfiles(list) {
      profiles = Array.isArray(list) ? list : [];
      renderProviders();
    }

    function load() {
      var pending = call(CHANNELS.providers, {});
      if (pending === null) return;
      Promise.resolve(pending).then(function (result) {
        if (result === null || typeof result !== 'object' || result.available !== true) {
          paintProviders([]);
          return;
        }
        paintProviders(result.providers);
      }).catch(function () { paintProviders([]); });
    }

    function showBox(displayName) {
      if (nodes.loginBox === null) return;
      if (nodes.loginState !== null) {
        nodes.loginState.textContent = t('settings.auth.loginAwaiting', { site: displayName });
      }
      nodes.loginBox.setAttribute('hidden', 'false');
    }

    function hideBox() {
      loginProviderId = null;
      if (nodes.loginBox !== null) nodes.loginBox.setAttribute('hidden', 'true');
    }

    function start(providerId) {
      if (typeof providerId !== 'string' || providerId === '') return;
      report(t('settings.auth.loginStarting'));
      var pending = call(CHANNELS.loginStart, { providerId: providerId });
      if (pending === null) {
        report(errorText('AUTH_UNAVAILABLE'), 'error');
        return;
      }
      Promise.resolve(pending).then(function (result) {
        if (result === null || typeof result !== 'object' || result.ok !== true) {
          report(errorText(codeOf(result)), 'error');
          return;
        }
        loginProviderId = providerId;
        showBox(result.provider && typeof result.provider.displayName === 'string'
          ? result.provider.displayName
          : providerId);
        report('');
      }).catch(function () { report(errorText('AUTH_UNAVAILABLE'), 'error'); });
    }

    function finishLogin() {
      if (loginProviderId === null) return;
      var providerId = loginProviderId;
      var pending = call(CHANNELS.loginComplete, { providerId: providerId });
      if (pending === null) {
        report(errorText('AUTH_UNAVAILABLE'), 'error');
        return;
      }
      Promise.resolve(pending).then(function (result) {
        if (result === null || typeof result !== 'object' || result.ok !== true) {
          var code = codeOf(result);
          // 窗口已经不在了：留着一个点不动的「完成登录」只会误导。
          if (code === 'AUTH_LOGIN_NOT_ACTIVE') hideBox();
          report(errorText(code), 'error');
          return;
        }
        hideBox();
        report(t('settings.auth.loginDone'), 'ok');
        if (typeof ctx.refresh === 'function') ctx.refresh();
      }).catch(function () { report(errorText('AUTH_UNAVAILABLE'), 'error'); });
    }

    function cancelLogin() {
      if (loginProviderId === null) return;
      var providerId = loginProviderId;
      var pending = call(CHANNELS.loginCancel, { providerId: providerId });
      if (pending === null) {
        // D-371: the cancel did NOT happen — keep the box and the provider id
        // so the user can retry instead of stranding a dirty persist: session.
        report(errorText('AUTH_UNAVAILABLE'), 'error');
        return;
      }
      Promise.resolve(pending).then(function (result) {
        if (result === null || typeof result !== 'object' || result.ok !== true) {
          // D-370/D-371: main keeps `active` when the partition clear fails;
          // the UI must mirror that by leaving the retry entry in place.
          report(errorText(codeOf(result)), 'error');
          return;
        }
        hideBox();
        report(t('settings.auth.loginCanceled'));
      }).catch(function () {
        report(errorText('AUTH_UNAVAILABLE'), 'error');
      });
    }

    function logout(profileId) {
      var pending = call(CHANNELS.logout, { profileId: profileId });
      if (pending === null) {
        report(errorText('AUTH_UNAVAILABLE'), 'error');
        return;
      }
      Promise.resolve(pending).then(function (result) {
        if (result === null || typeof result !== 'object' || result.ok !== true) {
          // 凭据已删、只是会话没清掉：必须说清楚，不能报成「什么都没发生」。
          if (result && result.profileRemoved === true) {
            report(t('settings.auth.logoutPartial'), 'error');
          } else {
            report(errorText(codeOf(result)), 'error');
          }
          if (typeof ctx.refresh === 'function') ctx.refresh();
          return;
        }
        report(t('settings.auth.loggedOut'), 'ok');
        if (typeof ctx.refresh === 'function') ctx.refresh();
      }).catch(function () { report(errorText('AUTH_UNAVAILABLE'), 'error'); });
    }

    return { build: build, load: load, start: start, logout: logout, setProfiles: setProfiles };
  };
})(typeof window === 'undefined' ? this : window);
