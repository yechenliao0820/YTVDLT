/**
 * auth-panel.js — settings page · 账号与认证 panel (D-342 A1 / D-346 A3).
 *
 * 页面名「账号与认证」：查看已配置网站、导入 / 替换 / 删除 Cookie Profile。
 * 应用内登录（网站列表 / 登录中 / 完成 / 取消 / 退出登录）在
 * `auth-login-view.js` 里——同一 section 的两块 UI 由各自的文件负责。
 *
 * Load-time contract (P2, D-297)：加载期零 DOM、零 bridge，只在
 * `YTVDLTSettingsPanels` 上注册工厂。
 *
 * 导航条目是 `index.html` 里的静态 `<a data-nav-target="section-auth">`（与
 * download-panel 同一惯例）；本面板只负责在运行时把 section 挂进
 * `#settings-scroll`，并且必须在 `installSectionNav()` 之前完成。
 * 没有 preload bridge（`file://` 静态预览 / e2e）时只挂一句「当前构建不可用」，
 * 不给死控件——与其它面板一致。
 *
 * 面板只显示非敏感状态：名称、域名、状态、时间、凭据来源。Cookie 值、文件名、
 * 任何路径都不会出现在这里——主进程压根不回这些字段。
 */
(function (global) {
  'use strict';
  global.YTVDLTSettingsPanels = global.YTVDLTSettingsPanels || {};
  global.YTVDLTSettingsPanels.auth = function createAuthPanel(ctx) {
    var doc = ctx.doc;
    var t = ctx.t;
    var call = ctx.call;

    var CHANNELS = {
      list: 'ytvdlt:auth:profile:list',
      import: 'ytvdlt:auth:profile:import',
      confirm: 'ytvdlt:auth:profile:importConfirm',
      remove: 'ytvdlt:auth:profile:delete'
    };

    var ERROR_KEYS = {
      AUTH_UNAVAILABLE: 'settings.auth.error.unavailable',
      AUTH_ENCRYPTION_UNAVAILABLE: 'settings.auth.error.encryption',
      AUTH_IMPORT_CANCELED: 'settings.auth.error.canceled',
      AUTH_FILE_TOO_LARGE: 'settings.auth.error.fileTooLarge',
      AUTH_ENCODING_ERROR: 'settings.auth.error.encoding',
      AUTH_MALFORMED: 'settings.auth.error.malformed',
      AUTH_EMPTY: 'settings.auth.error.empty',
      AUTH_TOO_MANY_LINES: 'settings.auth.error.tooMany',
      AUTH_LINE_TOO_LONG: 'settings.auth.error.tooMany',
      AUTH_TOO_MANY_COOKIES: 'settings.auth.error.tooMany',
      AUTH_TICKET_INVALID: 'settings.auth.error.ticket',
      AUTH_TICKET_EXPIRED: 'settings.auth.error.ticket',
      AUTH_TICKET_SENDER_MISMATCH: 'settings.auth.error.ticket',
      AUTH_SENDER_UNKNOWN: 'settings.auth.error.ticket',
      AUTH_DOMAIN_NOT_ALLOWED: 'settings.auth.error.domain',
      AUTH_VAULT_CORRUPT: 'settings.auth.error.corrupt',
      AUTH_PROFILE_NOT_FOUND: 'settings.auth.error.notFound',
      AUTH_WRITE_FAILED: 'settings.auth.error.writeFailed',
      AUTH_FILE_NOT_FOUND: 'settings.auth.error.notFound',
      AUTH_SESSION_CLEAR_FAILED: 'settings.auth.error.sessionClear'
    };

    var STATUS_KEYS = {
      imported: 'settings.auth.status.imported',
      verified: 'settings.auth.status.verified',
      expired: 'settings.auth.status.expired',
      'validation-failed': 'settings.auth.status.validationFailed',
      'site-unavailable': 'settings.auth.status.siteUnavailable'
    };

    var SOURCE_KEYS = {
      'manual-import': 'settings.auth.source.manualImport',
      'embedded-login': 'settings.auth.source.embeddedLogin'
    };

    var nodes = {
      section: null, list: null, note: null, importButton: null,
      pending: null, pendingSummary: null, pendingDomains: null, confirm: null, cancel: null
    };
    var installed = false;
    var pendingTicket = null;
    var armedDeleteId = null;
    /** D-346: the sign-in view (own file); absent = this build shows no login UI. */
    var loginView = null;
    /** 当前票据的域名复选框；用引用而不是 DOM 查询，行为与渲染方式无关。 */
    var domainBoxes = [];

    function text(tag, className, content) {
      var element = doc.createElement(tag);
      if (className !== undefined) element.className = className;
      if (content !== undefined) element.textContent = content;
      return element;
    }

    function note(message, state) {
      if (nodes.note === null) return;
      nodes.note.textContent = message;
      if (state === undefined) nodes.note.removeAttribute('data-auth-state');
      else nodes.note.setAttribute('data-auth-state', state);
    }

    function errorText(code) {
      var key = ERROR_KEYS[code];
      return t(key === undefined ? 'settings.auth.error.generic' : key);
    }

    function codeOf(result) {
      return result && typeof result.code === 'string' ? result.code : 'AUTH_UNAVAILABLE';
    }

    /**
     * 清空容器。
     *
     * 不用 `while (node.firstChild !== null)`：测试 harness 的假 DOM 没有
     * `firstChild`（是 `undefined`），而 `removeChild(undefined)` 什么都不删，
     * 那个循环会永远转下去。`replaceChildren()` 在真 DOM 与假 DOM 上都可用，
     * 退路也按 `children.length` 走，并带迭代上限。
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

    function buildSection() {
      var section = doc.createElement('section');
      section.className = 'section';
      section.id = 'section-auth';
      section.appendChild(text('h2', undefined, t('settings.auth.title')));
      section.appendChild(text('p', 'note', t('settings.auth.hint')));

      var list = doc.createElement('div');
      list.id = 'settings-auth-list';
      section.appendChild(list);

      var viewFactory = global.YTVDLTSettingsPanels.authLoginView;
      if (typeof viewFactory === 'function') {
        loginView = viewFactory({ doc: doc, t: t, call: call, report: note, refresh: refresh });
      }
      if (loginView !== null && typeof loginView.build === 'function') {
        var loginNodes = loginView.build();
        section.appendChild(loginNodes.providers);
        section.appendChild(loginNodes.loginBox);
      }

      var actions = doc.createElement('div');
      actions.className = 'row';
      var importButton = doc.createElement('button');
      importButton.type = 'button';
      importButton.id = 'settings-auth-import';
      importButton.textContent = t('settings.auth.import');
      actions.appendChild(importButton);
      section.appendChild(actions);

      var pending = doc.createElement('div');
      pending.id = 'settings-auth-pending';
      pending.setAttribute('hidden', 'true');
      var summary = text('p', 'note', '');
      summary.id = 'settings-auth-summary';
      pending.appendChild(summary);
      var domains = doc.createElement('div');
      domains.id = 'settings-auth-domains';
      pending.appendChild(domains);
      var pendingActions = doc.createElement('div');
      pendingActions.className = 'row';
      var confirm = doc.createElement('button');
      confirm.type = 'button';
      confirm.className = 'primary';
      confirm.id = 'settings-auth-confirm';
      confirm.textContent = t('settings.auth.confirm');
      pendingActions.appendChild(confirm);
      var cancel = doc.createElement('button');
      cancel.type = 'button';
      cancel.id = 'settings-auth-cancel';
      cancel.textContent = t('settings.auth.cancel');
      pendingActions.appendChild(cancel);
      pending.appendChild(pendingActions);
      section.appendChild(pending);

      var status = text('p', 'note', '');
      status.id = 'settings-auth-note';
      section.appendChild(status);

      nodes = {
        section: section, list: list, note: status, importButton: importButton,
        pending: pending, pendingSummary: summary, pendingDomains: domains,
        confirm: confirm, cancel: cancel
      };
      return section;
    }

    /** 静态预览 / 无 preload bridge：一句「当前构建不可用」，不给死控件。 */
    function buildUnavailable() {
      var section = doc.createElement('section');
      section.className = 'section';
      section.id = 'section-auth';
      section.appendChild(text('h2', undefined, t('settings.auth.title')));
      section.appendChild(text('p', 'note', t('settings.auth.error.unavailable')));
      nodes.section = section;
      return section;
    }

    /** 插在「下载控制」之后、「封面缓存」之前，与 index.html 的导航顺序一致。 */
    function mount(section) {
      var host = doc.getElementById('settings-scroll');
      if (host === null || typeof host.insertBefore !== 'function') return false;
      var anchor = doc.getElementById('section-cache');
      if (anchor !== null && anchor !== section) host.insertBefore(section, anchor);
      else host.appendChild(section);
      return true;
    }

    function profileRow(profile) {
      var row = doc.createElement('div');
      row.className = 'row';
      row.setAttribute('data-auth-profile', profile.profileId);
      row.appendChild(text('span', 'label', profile.displayName));
      row.appendChild(text('span', 'note', profile.cookieDomains.join(', ')));
      row.appendChild(text('span', 'note', t(STATUS_KEYS[profile.validationStatus] || 'settings.auth.status.imported')));
      row.appendChild(text('span', 'note', t(SOURCE_KEYS[profile.source] || 'settings.auth.source.manualImport')));
      row.appendChild(text('span', 'note', profile.createdAt));
      if (profile.validationStatus === 'expired') {
        row.appendChild(text('span', 'note', t('settings.auth.expiredHint')));
      }
      // 账号来自应用内登录、且登录视图在位时才有「重新登录 / 退出登录」——
      // 手动导入的凭据没有任何站点会话可退，隐藏而不是给一个点了没用的按钮。
      if (loginView !== null && profile.source === 'embedded-login') {
        var relogin = doc.createElement('button');
        relogin.type = 'button';
        relogin.setAttribute('data-auth-relogin', profile.profileId);
        relogin.textContent = t('settings.auth.relogin');
        relogin.addEventListener('click', function () { loginView.start(profile.providerId); });
        row.appendChild(relogin);
        var logout = doc.createElement('button');
        logout.type = 'button';
        logout.setAttribute('data-auth-logout', profile.profileId);
        logout.textContent = t('settings.auth.logout');
        logout.addEventListener('click', function () { loginView.logout(profile.profileId); });
        row.appendChild(logout);
      }
      var remove = doc.createElement('button');
      remove.type = 'button';
      remove.setAttribute('data-auth-remove', profile.profileId);
      remove.textContent = armedDeleteId === profile.profileId
        ? t('settings.auth.removeConfirm')
        : t('settings.auth.remove');
      remove.addEventListener('click', function () { onRemove(profile.profileId); });
      // 删除按钮必须是这一行最后一个子节点（两步删除的既有约定）。
      row.appendChild(remove);
      return row;
    }

    function paint(profiles) {
      if (nodes.list === null) return;
      // D-352: the sign-in view paints the same accounts as per-SITE state. It
      // gets the list from here instead of issuing a second IPC round trip, so
      // the profile rows and the "已登录 / 未登录" line can never disagree.
      if (loginView !== null && typeof loginView.setProfiles === 'function') {
        loginView.setProfiles(profiles);
      }
      clear(nodes.list);
      if (!profiles || profiles.length === 0) {
        nodes.list.appendChild(text('p', 'note', t('settings.auth.empty')));
        return;
      }
      profiles.forEach(function (profile) { nodes.list.appendChild(profileRow(profile)); });
    }

    function refresh() {
      var pending = call(CHANNELS.list, {});
      if (pending === null) return;
      Promise.resolve(pending).then(function (result) {
        if (result === null || typeof result !== 'object') return;
        if (result.available !== true) {
          paint([]);
          note(errorText('AUTH_UNAVAILABLE'), 'error');
          return;
        }
        if (typeof result.code === 'string') {
          paint([]);
          note(errorText(result.code), 'error');
          return;
        }
        paint(result.profiles);
      }).catch(function () { note(errorText('AUTH_UNAVAILABLE'), 'error'); });
    }

    function showPending(ticket) {
      pendingTicket = ticket;
      if (nodes.pending === null) return;
      nodes.pendingSummary.textContent = t('settings.auth.summary', {
        total: ticket.stats.parsed,
        expired: ticket.stats.expiredDropped
      });
      clear(nodes.pendingDomains);
      domainBoxes = [];
      ticket.domains.forEach(function (domain) {
        var label = doc.createElement('label');
        label.className = 'check';
        var box = doc.createElement('input');
        box.type = 'checkbox';
        box.checked = true;
        box.setAttribute('data-auth-domain', domain);
        domainBoxes.push(box);
        label.appendChild(box);
        label.appendChild(text('span', undefined, domain));
        nodes.pendingDomains.appendChild(label);
      });
      nodes.pending.setAttribute('hidden', 'false');
    }

    function hidePending() {
      pendingTicket = null;
      domainBoxes = [];
      if (nodes.pending !== null) nodes.pending.setAttribute('hidden', 'true');
    }

    function selectedDomains() {
      var chosen = [];
      for (var index = 0; index < domainBoxes.length; index += 1) {
        if (domainBoxes[index].checked === true) {
          chosen.push(domainBoxes[index].getAttribute('data-auth-domain'));
        }
      }
      return chosen;
    }

    function onImport() {
      if (nodes.importButton === null) return;
      nodes.importButton.disabled = true;
      note(t('settings.auth.importing'));
      var pending = call(CHANNELS.import, {});
      if (pending === null) {
        nodes.importButton.disabled = false;
        note(errorText('AUTH_UNAVAILABLE'), 'error');
        return;
      }
      Promise.resolve(pending).then(function (result) {
        if (nodes.importButton !== null) nodes.importButton.disabled = false;
        if (result === null || typeof result !== 'object' || result.ok !== true) {
          note(errorText(codeOf(result)), 'error');
          return;
        }
        showPending(result);
        note('');
      }).catch(function () {
        if (nodes.importButton !== null) nodes.importButton.disabled = false;
        note(errorText('AUTH_UNAVAILABLE'), 'error');
      });
    }

    function onConfirm() {
      if (pendingTicket === null || nodes.confirm === null) return;
      var payload = { importId: pendingTicket.importId, domains: selectedDomains() };
      nodes.confirm.disabled = true;
      var pending = call(CHANNELS.confirm, payload);
      if (pending === null) {
        nodes.confirm.disabled = false;
        note(errorText('AUTH_UNAVAILABLE'), 'error');
        return;
      }
      Promise.resolve(pending).then(function (result) {
        if (nodes.confirm !== null) nodes.confirm.disabled = false;
        if (result === null || typeof result !== 'object' || result.ok !== true) {
          // 票据已被消费（单次），失败后必须重新导入。
          hidePending();
          note(errorText(codeOf(result)), 'error');
          return;
        }
        hidePending();
        note(result.replaced === true ? t('settings.auth.replaced') : t('settings.auth.imported'), 'ok');
        refresh();
      }).catch(function () {
        if (nodes.confirm !== null) nodes.confirm.disabled = false;
        // IPC 抛错时票据是否已被消费是未知的；票据又是单次的，所以关掉它，
        // 让用户重新导入，而不是拿一张可能已作废的票据再点一次。
        hidePending();
        note(errorText('AUTH_UNAVAILABLE'), 'error');
      });
    }

    function onRemove(profileId) {
      // 两步删除：第一次点击只是「上膛」，避免误触直接删掉凭据。
      if (armedDeleteId !== profileId) {
        armedDeleteId = profileId;
        refresh();
        return;
      }
      armedDeleteId = null;
      var pending = call(CHANNELS.remove, { profileId: profileId });
      if (pending === null) {
        note(errorText('AUTH_UNAVAILABLE'), 'error');
        return;
      }
      Promise.resolve(pending).then(function (result) {
        if (result === null || typeof result !== 'object' || result.ok !== true) {
          // D-371: same honesty rule as logout (D-346) — credentials are gone
          // when the session cleanup failed, and the user must be told so
          // instead of seeing only the generic failure sentence.
          if (result && result.profileRemoved === true) {
            note(t('settings.auth.logoutPartial'), 'error');
          } else {
            note(errorText(codeOf(result)), 'error');
          }
          refresh();
          return;
        }
        note(t('settings.auth.deleted'), 'ok');
        refresh();
      }).catch(function () { note(errorText('AUTH_UNAVAILABLE'), 'error'); });
    }

    function install() {
      if (installed) return true;
      var probe = call(CHANNELS.list, {});
      // 无 bridge = 静态预览：与其它面板一致，只挂一句「当前构建不可用」。
      // 导航条目是 index.html 里的静态 <a>，本面板**不**动态创建——动态插入
      // data-nav-target 会让 installSectionNav() 在没有布局信息的假 DOM 上炸掉。
      var section = probe === null ? buildUnavailable() : buildSection();
      if (!mount(section)) return false;
      installed = true;
      if (probe === null) return true;
      if (nodes.importButton !== null) nodes.importButton.addEventListener('click', onImport);
      if (nodes.confirm !== null) nodes.confirm.addEventListener('click', onConfirm);
      if (nodes.cancel !== null) nodes.cancel.addEventListener('click', hidePending);
      if (loginView !== null && typeof loginView.load === 'function') loginView.load();
      Promise.resolve(probe).then(function (result) {
        if (result === null || typeof result !== 'object' || result.available !== true) {
          paint([]);
          note(errorText(result && typeof result.code === 'string' ? result.code : 'AUTH_UNAVAILABLE'), 'error');
          return;
        }
        if (typeof result.code === 'string') {
          paint([]);
          note(errorText(result.code), 'error');
          return;
        }
        paint(result.profiles);
      }).catch(function () { note(errorText('AUTH_UNAVAILABLE'), 'error'); });
      return true;
    }

    return { install: install };
  };
})(typeof window === 'undefined' ? this : window);
