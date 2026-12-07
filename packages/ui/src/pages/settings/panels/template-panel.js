/**
 * template-panel.js — settings page · 命令模板面板 (P2, D-297; D-324 edit).
 *
 * Moved VERBATIM from settings.js (owner task book P2: settings.js 面板拆分，
 * 行为等价). The only adaptation is re-indentation to the factory nesting
 * level; the panel needs no locale state (its copy already goes through the
 * i18n catalogue) and never touches THEME_STATE.
 *
 * Load-time contract (P2): zero DOM, zero bridge calls — the IIFE below only
 * registers the factory on the shared `YTVDLTSettingsPanels` namespace.
 * settings.js calls `install()` in its fixed boot order.
 *
 * D-324 (in-place edit): the backend already shipped `TEMPLATE_SAVE` with an
 * optional `id` and `CommandTemplateStore.update()` (D-262 fixes its error
 * precedence: unknown-id BEFORE validation). This panel now uses it: a row's
 * 「编辑」 fills the form, remembers `editingId`, and the same save button
 * becomes 「保存修改」 with a cancel affordance next to it. A successful edit
 * leaves edit mode and reloads the list; deleting the record being edited
 * leaves edit mode first, so a stale id can never be saved back.
 *
 * The cancel button + the "正在编辑" hint are created at RUNTIME (D-139 /
 * handbook pit 30): the two frozen settings screenshot cases carry no markup
 * for them, and a static element would change every settings baseline.
 *
 * ctx: { doc, t, call, notify }
 *   - doc / t / call: the page document, translator and bridge invoker;
 *   - notify: unused here (the template panel needs no SETTINGS_GET repaint).
 */
(function (global) {
  'use strict';
  global.YTVDLTSettingsPanels = global.YTVDLTSettingsPanels || {};
  global.YTVDLTSettingsPanels.template = function createTemplatePanel(ctx) {
    var doc = ctx.doc;
    var t = ctx.t;
    var invokeBridge = ctx.call; // verbatim alias: the moved bodies are unchanged

    // ---- D-139: command templates (待改清单 #3); D-324: in-place edit -------
    // The store, validation, IPC handlers and tests all existed; D-139 added
    // the list/create/delete closed loop, and the backend's optional `id` made
    // editing possible without touching it. Static previews have no bridge, so
    // the list stays empty and the note says the feature is unavailable.
    var TEMPLATE_CHANNELS = {
      list: 'ytvdlt:template:list',
      save: 'ytvdlt:template:save',
      remove: 'ytvdlt:template:delete'
    };

    /** The id being edited, or null for "the save button creates". */
    var editingId = null;

    function templateNote(text) {
      var node = doc.getElementById('settings-template-note');
      if (node !== null) node.textContent = text;
    }

    /** One argument per line: no shell parsing, no quoting rules to get wrong. */
    function parseArgsText(text) {
      return String(text || '').split(/\r?\n/)
        .map(function (line) { return line.trim(); })
        .filter(function (line) { return line !== ''; });
    }

    function saveButton() {
      return doc.getElementById('settings-template-save');
    }

    function cancelButton() {
      return doc.getElementById('settings-template-cancel');
    }

    function editingHint() {
      return doc.getElementById('settings-template-editing');
    }

    /**
     * D-324: main-process failures must reach the user as sentences, never as
     * a raw exception dump. Three outcomes exist: an unknown id (the record
     * vanished between render and save), a rejected argv (`CUSTOM_COMMAND_
     * REJECTED`, D-51 whitelist) and anything else — which is reported as a
     * generic failure instead of echoing `[m5-ipc] …` into the panel.
     */
    function describeError(error) {
      var raw = error === null || error === undefined ? ''
        : String(error && error.message ? error.message : error);
      var code = error && typeof error === 'object' && error.code !== undefined ? String(error.code) : '';
      // D-262: the unknown-id path is main's FIRST check, so it is reported
      // first here too — a vanished record must not read as a bad argument.
      if (raw.indexOf('unknown command template') !== -1) return t('settings.templates.unknownId');
      if (code === 'CUSTOM_COMMAND_REJECTED'
        || raw.indexOf('CUSTOM_COMMAND_REJECTED') !== -1
        || raw.indexOf('自定义命令被拒绝') !== -1) {
        return t('settings.templates.rejectedArgs');
      }
      return t('settings.templates.invalid', { reason: t('settings.templates.genericReason') });
    }

    /**
     * Enter/leave edit mode. The two affordances (`#settings-template-cancel`,
     * `#settings-template-editing`) are authored in index.html with
     * `style="display:none"` and toggled through `style.display` — NOT through
     * the `hidden` attribute: the shared `button` rule sets a display value,
     * which wins over the UA's `[hidden]` rule (handbook pit 44). Inline style
     * beats both, so the static baselines keep a deterministic (hidden) DOM and
     * the packaged app really hides the button.
     */
    function setShown(node, shown) {
      if (node === null || node === undefined) return;
      if (node.style === undefined || node.style === null) return;
      node.style.display = shown ? '' : 'none';
    }

    function showEditUi(name) {
      var cancel = cancelButton();
      if (cancel !== null) {
        setShown(cancel, true);
        cancel.textContent = t('settings.templates.cancelEdit');
      }
      var hint = editingHint();
      if (hint !== null) {
        setShown(hint, true);
        hint.textContent = t('settings.templates.editing', { name: name });
      }
      var save = saveButton();
      if (save !== null) save.textContent = t('settings.templates.saveEdit');
    }

    function hideEditUi() {
      setShown(cancelButton(), false);
      setShown(editingHint(), false);
      var save = saveButton();
      if (save !== null) save.textContent = t('settings.templates.save');
    }

    function clearForm() {
      var nameField = doc.getElementById('settings-template-name');
      var argsField = doc.getElementById('settings-template-args');
      if (nameField !== null) nameField.value = '';
      if (argsField !== null) argsField.value = '';
    }

    /** Leave edit mode. `clear` also empties the form (cancel / saved). */
    function exitEdit(clear) {
      editingId = null;
      hideEditUi();
      if (clear === true) clearForm();
    }

    function startEdit(template) {
      var nameField = doc.getElementById('settings-template-name');
      var argsField = doc.getElementById('settings-template-args');
      if (nameField === null || argsField === null) return;
      editingId = String(template.id || '');
      nameField.value = String(template.name || '');
      argsField.value = (Array.isArray(template.args) ? template.args : []).join('\n');
      showEditUi(String(template.name || ''));
      templateNote('');
      if (typeof nameField.focus === 'function') nameField.focus();
    }

    function renderTemplates(templates, wantedId) {
      var list = doc.getElementById('settings-template-list');
      var empty = doc.getElementById('settings-template-empty');
      if (list === null) return;
      list.textContent = '';
      var items = Array.isArray(templates) ? templates : [];
      if (empty !== null) empty.hidden = items.length > 0;
      var stillThere = false;
      items.forEach(function (template) {
        var id = String(template.id || '');
        if (editingId !== null && id === editingId) stillThere = true;
        var row = doc.createElement('div');
        row.className = 'template-item';
        row.setAttribute('data-template-id', id);
        var name = doc.createElement('b');
        name.textContent = String(template.name || '');
        var args = doc.createElement('code');
        args.textContent = Array.isArray(template.args) ? template.args.join(' ') : '';
        var edit = doc.createElement('button');
        edit.type = 'button';
        edit.className = 'template-edit';
        edit.textContent = t('settings.templates.edit');
        edit.addEventListener('click', function () { startEdit(template); });
        var remove = doc.createElement('button');
        remove.type = 'button';
        remove.addEventListener('click', function () { removeTemplate(id); });
        remove.textContent = t('settings.templates.delete');
        row.appendChild(name);
        row.appendChild(args);
        row.appendChild(edit);
        row.appendChild(remove);
        list.appendChild(row);
      });
      // D-324: a list that no longer contains the edited record (another window
      // / a failed update) must not keep a dangling editingId — saving would
      // hit "unknown id" for no visible reason.
      if (wantedId === true && editingId !== null && !stillThere) exitEdit(true);
    }

    function loadTemplates() {
      var pending = invokeBridge(TEMPLATE_CHANNELS.list, {});
      if (pending === null) {
        templateNote(t('settings.templates.unavailable'));
        return;
      }
      Promise.resolve(pending).then(function (result) {
        if (!result || !Array.isArray(result.templates)) {
          templateNote(t('settings.templates.unavailable'));
          return;
        }
        renderTemplates(result.templates, true);
        var rejected = Array.isArray(result.rejectedAtLoad) ? result.rejectedAtLoad.length : 0;
        if (rejected > 0) templateNote(t('settings.templates.rejected', { n: rejected }));
      }).catch(function () { templateNote(t('settings.templates.unavailable')); });
    }

    function saveTemplate() {
      var nameField = doc.getElementById('settings-template-name');
      var argsField = doc.getElementById('settings-template-args');
      if (nameField === null || argsField === null) return;
      var name = String(nameField.value || '').trim();
      var args = parseArgsText(argsField.value);
      if (name === '' || args.length === 0) {
        templateNote(t('settings.templates.missing'));
        return;
      }
      var payload = { name: name, args: args };
      // D-324: same channel, same whitelist — the presence of `id` is what
      // turns "create" into "update" (m5-task-handlers.ts TEMPLATE_SAVE).
      if (editingId !== null) payload.id = editingId;
      var pending = invokeBridge(TEMPLATE_CHANNELS.save, payload);
      if (pending === null) { templateNote(t('settings.templates.unavailable')); return; }
      var wasEdit = editingId !== null;
      Promise.resolve(pending).then(function (result) {
        if (!result || result.created === undefined) {
          var reason = result && (result.message || result.reason) ? String(result.message || result.reason) : '';
          templateNote(reason === ''
            ? t('settings.templates.invalid', { reason: t('settings.templates.genericReason') })
            : describeError(reason));
          return;
        }
        exitEdit(true);
        templateNote(wasEdit ? t('settings.templates.updated') : t('settings.templates.saved'));
        loadTemplates();
      }).catch(function (error) {
        templateNote(describeError(error));
      });
    }

    function removeTemplate(id) {
      if (id === '') return;
      // D-324: deleting the record under edit leaves edit mode FIRST — the id
      // is about to become invalid, and a later save must not carry it.
      if (editingId !== null && id === editingId) exitEdit(true);
      var pending = invokeBridge(TEMPLATE_CHANNELS.remove, { id: id });
      if (pending === null) { templateNote(t('settings.templates.unavailable')); return; }
      Promise.resolve(pending).then(function (result) {
        if (!result || result.removed !== true) {
          templateNote(t('settings.templates.invalid', { reason: '' }));
          return;
        }
        templateNote(t('settings.templates.deleted'));
        loadTemplates();
      }).catch(function () { templateNote(t('settings.templates.unavailable')); });
    }

    /* --- wiring (P2 D-297): moved verbatim from settings.js installTemplatePanel() --- */

    function installTemplatePanel() {
      var save = saveButton();
      if (save === null) return;
      save.addEventListener('click', saveTemplate);
      var cancel = cancelButton();
      if (cancel !== null) {
        // Normalise the initial state: the markup ships display:none, and a
        // fake DOM starts every node visible, so the panel states it itself.
        setShown(cancel, false);
        cancel.addEventListener('click', function () { exitEdit(true); });
      }
      setShown(editingHint(), false);
      loadTemplates();
    }

    return { install: installTemplatePanel };
  };
})(typeof window === 'undefined' ? this : window);
