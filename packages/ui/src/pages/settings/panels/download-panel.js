/**
 * download-panel.js — settings page · 下载控制 panel (D-327).
 *
 * Four knobs the engine already consumes, and nothing else:
 *   rate        → `network.maxRate` (KB/s)          → argv `-r` (D-165)
 *   concurrency → `general.concurrency` + the LIVE queue limit (D-164)
 *   fragments   → `network.concurrentFragments`     → argv `--concurrent-fragments`
 *   ipv4Only    → `network.ipv4Only`                → argv `-4`
 *
 * Why its own channels instead of `CONFIG_GET` / `CONFIG_SET`: the `network`
 * domain also holds `proxy` and `cookiesFile`, and `CONFIG_GET` refuses it on
 * purpose (D-168). The panel therefore talks to `downloadControl:get/set`,
 * which answers four values plus the aria2c hint and writes four keys.
 *
 * Load-time contract (P2, D-297): zero DOM, zero bridge calls — this IIFE only
 * registers the factory on `YTVDLTSettingsPanels`. `install()` is what builds
 * the section; `settings.js` calls it BEFORE `installSectionNav()` so the
 * scrollspy can resolve `#section-download`.
 *
 * Two deliberate rendering rules:
 *   - no slider for the rate: a 0–1,000,000 range on a 300px track cannot be
 *     precise (the user types the number they mean);
 *   - a build without the preload bridge gets ONE sentence instead of dead
 *     controls — same "当前构建不可用" rule as the other panels.
 */
(function (global) {
  'use strict';
  global.YTVDLTSettingsPanels = global.YTVDLTSettingsPanels || {};
  global.YTVDLTSettingsPanels.download = function createDownloadPanel(ctx) {
    var doc = ctx.doc;
    var t = ctx.t;
    var invokeBridge = ctx.call;

    var CHANNELS = {
      get: 'ytvdlt:downloadControl:get',
      set: 'ytvdlt:downloadControl:set'
    };

    /** Mirrors the main process bounds; also used for the input attributes. */
    var LIMITS = { rateMin: 0, rateMax: 1000000, slotsMin: 1, slotsMax: 8 };

    var nodes = {
      section: null, rate: null, concurrency: null, fragments: null,
      fragmentsNote: null, ipv4: null, save: null, note: null
    };
    var installed = false;
    var saving = false;
    /**
     * False until a GET reply has actually painted the controls. The save
     * button stays disabled until then: writing values the panel has not read
     * would silently overwrite a config it never saw (the selects would send
     * their markup default, not the user's stored limit).
     */
    var ready = false;

    function note(text, state) {
      if (nodes.note === null) return;
      nodes.note.textContent = text;
      if (state === undefined) nodes.note.removeAttribute('data-download-state');
      else nodes.note.setAttribute('data-download-state', state);
    }

    function row() {
      var element = doc.createElement('div');
      element.className = 'row';
      return element;
    }

    function label(text) {
      var element = doc.createElement('span');
      element.className = 'label';
      element.textContent = text;
      return element;
    }

    function hint(text, id) {
      var element = doc.createElement('span');
      element.className = 'note';
      if (id !== undefined) element.id = id;
      element.textContent = text;
      return element;
    }

    /** 1..8 dropdown; ids/values are strings in the DOM, numbers on the wire. */
    function slotSelect(id) {
      var select = doc.createElement('select');
      select.id = id;
      for (var value = LIMITS.slotsMin; value <= LIMITS.slotsMax; value += 1) {
        var option = doc.createElement('option');
        option.value = String(value);
        option.textContent = String(value);
        select.appendChild(option);
      }
      return select;
    }

    function buildSection() {
      var section = doc.createElement('section');
      section.className = 'section';
      section.id = 'section-download';

      var title = doc.createElement('h2');
      title.textContent = t('settings.download.title');
      section.appendChild(title);

      var intro = doc.createElement('p');
      intro.className = 'note';
      intro.textContent = t('settings.download.hint');
      section.appendChild(intro);

      var rateRow = row();
      rateRow.appendChild(label(t('settings.download.rate')));
      var rate = doc.createElement('input');
      rate.type = 'number';
      rate.id = 'settings-download-rate';
      rate.setAttribute('min', String(LIMITS.rateMin));
      rate.setAttribute('max', String(LIMITS.rateMax));
      rate.setAttribute('step', '1');
      rate.setAttribute('inputmode', 'numeric');
      rate.setAttribute('aria-label', t('settings.download.rate'));
      rateRow.appendChild(rate);
      rateRow.appendChild(hint(t('settings.download.rateHint')));
      section.appendChild(rateRow);

      var slotsRow = row();
      slotsRow.appendChild(label(t('settings.download.concurrency')));
      var concurrency = slotSelect('settings-download-concurrency');
      concurrency.setAttribute('aria-label', t('settings.download.concurrency'));
      slotsRow.appendChild(concurrency);
      slotsRow.appendChild(hint(t('settings.download.concurrencyHint')));
      section.appendChild(slotsRow);

      var fragmentsRow = row();
      fragmentsRow.appendChild(label(t('settings.download.fragments')));
      var fragments = slotSelect('settings-download-fragments');
      fragments.setAttribute('aria-label', t('settings.download.fragments'));
      fragmentsRow.appendChild(fragments);
      var fragmentsNote = hint(t('settings.download.fragmentsHint'), 'settings-download-fragments-note');
      fragmentsRow.appendChild(fragmentsNote);
      section.appendChild(fragmentsRow);

      var ipv4Row = row();
      ipv4Row.appendChild(label(t('settings.download.ipv4')));
      var ipv4 = doc.createElement('input');
      ipv4.type = 'checkbox';
      ipv4.id = 'settings-download-ipv4';
      ipv4.setAttribute('aria-label', t('settings.download.ipv4'));
      ipv4Row.appendChild(ipv4);
      var spacer = doc.createElement('span');
      spacer.className = 'spacer';
      ipv4Row.appendChild(spacer);
      ipv4Row.appendChild(hint(t('settings.download.ipv4Hint')));
      section.appendChild(ipv4Row);

      var actions = row();
      var save = doc.createElement('button');
      save.type = 'button';
      save.className = 'primary';
      save.id = 'settings-download-save';
      save.textContent = t('settings.download.save');
      save.disabled = true; // enabled once a GET reply has been painted
      actions.appendChild(save);
      var status = hint('', 'settings-download-note');
      actions.appendChild(status);
      section.appendChild(actions);

      nodes = {
        section: section, rate: rate, concurrency: concurrency, fragments: fragments,
        fragmentsNote: fragmentsNote, ipv4: ipv4, save: save, note: status
      };
      return section;
    }

    /** Static preview / broken preload: one sentence, no controls, no calls. */
    function buildUnavailable() {
      var section = doc.createElement('section');
      section.className = 'section';
      section.id = 'section-download';
      var title = doc.createElement('h2');
      title.textContent = t('settings.download.title');
      section.appendChild(title);
      var message = doc.createElement('p');
      message.className = 'note';
      message.textContent = t('settings.download.unavailable');
      section.appendChild(message);
      nodes.section = section;
      return section;
    }

    /** Insert AFTER 「下载位置」 and before 「封面缓存」, matching the nav order. */
    function mount(section) {
      var host = doc.getElementById('settings-scroll');
      if (host === null || typeof host.insertBefore !== 'function') return false;
      var anchor = doc.getElementById('section-cache');
      if (anchor !== null && anchor !== section) host.insertBefore(section, anchor);
      else host.appendChild(section);
      return true;
    }

    /** Paint a GET/SET reply. Missing or malformed fields keep the last value. */
    function apply(dto) {
      if (dto === null || typeof dto !== 'object') return;
      if (typeof dto.maxRateKBps === 'number' && nodes.rate !== null) {
        nodes.rate.value = String(dto.maxRateKBps);
      }
      if (typeof dto.concurrency === 'number' && nodes.concurrency !== null) {
        nodes.concurrency.value = String(dto.concurrency);
      }
      if (typeof dto.concurrentFragments === 'number' && nodes.fragments !== null) {
        nodes.fragments.value = String(dto.concurrentFragments);
      }
      if (typeof dto.ipv4Only === 'boolean' && nodes.ipv4 !== null) {
        nodes.ipv4.checked = dto.ipv4Only;
      }
      if (typeof dto.aria2cConfigured === 'boolean' && nodes.fragments !== null) {
        // Disabled, not hidden: the stored value stays visible and explicable.
        nodes.fragments.disabled = dto.aria2cConfigured;
        if (nodes.fragmentsNote !== null) {
          nodes.fragmentsNote.textContent = dto.aria2cConfigured
            ? t('settings.download.fragmentsAria2c')
            : t('settings.download.fragmentsHint');
        }
      }
    }

    /** The main-process message, without Electron's `Error invoking …: Error:` wrapper. */
    function describeFailure(error) {
      var raw = error === null || error === undefined
        ? ''
        : String(error && error.message ? error.message : error);
      var cut = raw.lastIndexOf('Error: ');
      if (cut >= 0) raw = raw.slice(cut + 'Error: '.length);
      return raw.trim();
    }

    function readRate() {
      var raw = nodes.rate === null ? '' : String(nodes.rate.value).trim();
      var value = raw === '' ? Number.NaN : Number(raw);
      if (!Number.isInteger(value) || value < LIMITS.rateMin || value > LIMITS.rateMax) return null;
      return value;
    }

    function save() {
      if (saving || nodes.save === null) return;
      if (!ready) {
        note(t('settings.download.unavailable'), 'error');
        return;
      }
      var rate = readRate();
      if (rate === null) {
        note(t('settings.download.rateInvalid'), 'error');
        return;
      }
      var payload = {
        maxRate: rate,
        concurrency: Number(nodes.concurrency === null ? '' : nodes.concurrency.value),
        concurrentFragments: Number(nodes.fragments === null ? '' : nodes.fragments.value),
        ipv4Only: nodes.ipv4 !== null && nodes.ipv4.checked === true
      };
      saving = true;
      nodes.save.disabled = true;
      var original = nodes.save.textContent;
      nodes.save.textContent = t('settings.download.saving');

      function done() {
        saving = false;
        if (nodes.save !== null) {
          nodes.save.disabled = false;
          nodes.save.textContent = original;
        }
      }

      var pending = invokeBridge(CHANNELS.set, payload);
      if (pending === null) {
        done();
        note(t('settings.download.unavailable'), 'error');
        return;
      }
      Promise.resolve(pending).then(function (result) {
        done();
        if (result === null || typeof result !== 'object' || result.ok !== true) {
          var reason = result && (result.message || result.reason)
            ? String(result.message || result.reason)
            : t('settings.download.unavailable');
          note(t('settings.download.failed', { reason: reason }), 'error');
          return;
        }
        // The reply already carries the clamped truth — no second GET.
        apply(result.applied);
        note(result.concurrencyApplied === false
          ? t('settings.download.savedRestart')
          : t('settings.download.saved'), 'ok');
      }).catch(function (error) {
        done();
        note(t('settings.download.failed', { reason: describeFailure(error) }), 'error');
      });
    }

    function install() {
      if (installed) return true;
      var probe = invokeBridge(CHANNELS.get, {});
      var section = probe === null ? buildUnavailable() : buildSection();
      if (!mount(section)) return false;
      installed = true;
      if (probe === null) return true;
      Promise.resolve(probe).then(function (dto) {
        if (dto === null || typeof dto !== 'object') {
          note(t('settings.download.unavailable'), 'error');
          return;
        }
        apply(dto);
        ready = true;
        if (nodes.save !== null && !saving) nodes.save.disabled = false;
      }).catch(function () { note(t('settings.download.unavailable'), 'error'); });
      if (nodes.save !== null) nodes.save.addEventListener('click', save);
      return true;
    }

    return { install: install };
  };
})(typeof window === 'undefined' ? this : window);
