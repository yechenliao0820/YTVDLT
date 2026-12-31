/**
 * format-picker.js — Task 3: the LIVE, on-demand format panel for the queue page.
 *
 * ZERO imports, zero node/electron access: a classic browser script that talks
 * to the main process only through the injected `call(channel, payload)`. It is
 * NOT referenced by any static `<script>` tag; the queue page loads it ONLY in
 * live mode (a preload bridge exists), so static file:// previews and the 31
 * frozen screenshot baselines stay byte-identical. Requires format-picker-dom.js
 * to be loaded first (pure helpers + DOM builders).
 *
 * SECURITY (audit §4.8 / §6.2): the only media data this file ever sees is the
 * whitelisted `FormatPreviewDto`. No signed `MediaFormat.url`, no `MediaInfo`,
 * no cookie, no path, no argv token. Every site-supplied string is painted with
 * `textContent`. The renderer sends a STRUCTURED selection (`formatPreviewId`,
 * `videoFormatId`, `audioFormatIds`) — the main process validates membership
 * and assembles `-f`. Until the user confirms, `getSelection()` returns `null`
 * and the DOWNLOAD_START payload is byte-for-byte the pre-Task-3 shape.
 */
(function (global) {
  'use strict';

  var YTVDLT = global.YTVDLT || (global.YTVDLT = {});
  var dom = YTVDLT.formatPickerDom;
  var ERROR_KEYS = dom && dom.ERROR_KEYS;
  var TICKET_DEAD = dom && dom.TICKET_DEAD;
  var TICKET_SPENT_NON_FORMAT = dom && dom.TICKET_SPENT_NON_FORMAT;
  var MAX_AUDIO_FORMATS = dom && dom.MAX_AUDIO_FORMATS;

  function create(options) {
    var doc = options.doc;
    var t = options.t;
    var call = options.call;
    var notify = options.notify || function () {};
    var getUrl = options.getUrl;
    var now = options.now || function () { return Date.now(); };
    var onSelectionChange = options.onSelectionChange || function () {};

    var state = {
      phase: 'idle',          // idle | loading | ready | empty | error | expired | stale
      errorKey: null,
      preview: null,          // FormatPreviewDto
      previewUrl: '',         // URL this preview belongs to; NEVER rendered
      url: '',                // current input URL; NEVER rendered
      videoFormatId: null,    // video-only id, or null
      mergedFormatId: null,   // merged id, or null (mutually exclusive)
      audioFormatIds: [],
      query: '',
      confirmed: null,        // frozen selection handed to DOWNLOAD_START
      seq: 0,                 // out-of-order response guard
      loading: false
    };

    var refs = {};
    var mounted = false;
    var controller = {};

    function groupRows(group) {
      if (!state.preview || !Array.isArray(state.preview.formats)) return [];
      return state.preview.formats.filter(function (row) {
        var hasVideo = row.vcodec !== 'none';
        var hasAudio = row.acodec !== 'none';
        if (group === 'video-only') return hasVideo && !hasAudio;
        if (group === 'audio-only') return !hasVideo && hasAudio;
        return hasVideo && hasAudio;
      });
    }
    function selectedRows() {
      if (!state.preview || !Array.isArray(state.preview.formats)) return [];
      var ids = [];
      if (state.mergedFormatId !== null) ids.push(state.mergedFormatId);
      else {
        if (state.videoFormatId !== null) ids.push(state.videoFormatId);
        ids = ids.concat(state.audioFormatIds);
      }
      return state.preview.formats.filter(function (row) { return ids.indexOf(row.formatId) !== -1; });
    }
    function hasSelection() {
      return state.mergedFormatId !== null || state.videoFormatId !== null || state.audioFormatIds.length > 0;
    }
    function totalSelectedBytes() {
      var rows = selectedRows();
      var total = 0;
      var found = false;
      for (var i = 0; i < rows.length; i += 1) {
        var size = dom.rowSize(rows[i]);
        if (size !== null) { total += size; found = true; }
      }
      return found ? total : null;
    }
    function clearSelection() {
      state.videoFormatId = null;
      state.mergedFormatId = null;
      state.audioFormatIds = [];
      state.confirmed = null;
      onSelectionChange(null);
      renderSummary();
      renderGroups();
    }
    function releaseTicket(previewId) {
      if (previewId) call('FORMAT_PREVIEW_CANCEL', { previewId: previewId });
    }
    function chooseRow(group, formatId) {
      if (group === 'merged') {
        state.mergedFormatId = state.mergedFormatId === formatId ? null : formatId;
        state.videoFormatId = null;
        state.audioFormatIds = [];
      } else if (group === 'video-only') {
        state.mergedFormatId = null;
        state.videoFormatId = state.videoFormatId === formatId ? null : formatId;
      } else {
        state.mergedFormatId = null;
        var index = state.audioFormatIds.indexOf(formatId);
        if (index !== -1) state.audioFormatIds.splice(index, 1);
        else if (state.audioFormatIds.length < MAX_AUDIO_FORMATS) state.audioFormatIds.push(formatId);
        else { notify(t('format.note.multiAudio')); return; }
      }
      state.confirmed = null;
      onSelectionChange(null);
      renderSummary();
      renderGroups();
    }
    function freezeSelection() {
      return {
        previewId: state.preview.previewId,
        videoFormatId: state.mergedFormatId !== null ? state.mergedFormatId : state.videoFormatId,
        audioFormatIds: state.audioFormatIds.slice(),
        expiresAt: state.preview.expiresAt,
        url: state.url
      };
    }
    function applyRecommended() {
      if (!state.preview || !state.preview.recommended) return;
      var rec = state.preview.recommended;
      state.audioFormatIds = [];
      state.mergedFormatId = null;
      state.videoFormatId = null;
      if (rec.videoFormatId !== null) {
        var video = groupRows('video-only').filter(function (r) { return r.formatId === rec.videoFormatId; })[0];
        if (video) state.videoFormatId = rec.videoFormatId;
        else if (groupRows('merged').some(function (r) { return r.formatId === rec.videoFormatId; })) {
          state.mergedFormatId = rec.videoFormatId;
        }
      }
      if (state.mergedFormatId === null && rec.audioFormatId !== null
        && groupRows('audio-only').some(function (r) { return r.formatId === rec.audioFormatId; })) {
        state.audioFormatIds.push(rec.audioFormatId);
      }
      if (!hasSelection()) {
        // Nothing to recommend (no row carries a usable bitrate): keep the
        // cleared state and the DOM in sync instead of leaving stale highlight.
        onSelectionChange(null);
        renderSummary();
        renderGroups();
        return;
      }
      state.confirmed = freezeSelection();
      onSelectionChange(null);
      renderSummary();
      renderGroups();
    }

    function mount(anchor, cssPath) {
      if (mounted || !anchor || typeof anchor.appendChild !== 'function') return;
      if (cssPath && doc.head && typeof doc.head.appendChild === 'function') {
        var link = doc.createElement('link');
        link.setAttribute('rel', 'stylesheet');
        link.setAttribute('href', cssPath);
        doc.head.appendChild(link);
      }
      var entry = dom.buildButton(doc, t, function () { controller.open(); });
      var chipParts = dom.buildChip(doc, t, function () { controller.clearSelection(); });
      refs = dom.buildModal(doc, t, {
        onCancel: function () { controller.cancel(); },
        onClear: function () { controller.clearSelection(); },
        onConfirm: function () { controller.confirm(); },
        onRecommend: function () { applyRecommended(); },
        onQuery: function (query) { state.query = query; renderGroups(); }
      });
      refs.chip = chipParts.chip;
      refs.chipLabel = chipParts.label;
      anchor.appendChild(entry);
      anchor.appendChild(chipParts.chip);
      if (doc.body && typeof doc.body.appendChild === 'function') doc.body.appendChild(refs.backdrop);
      refs.entry = entry;
      mounted = true;
      render();
    }

    function renderAlert() {
      if (!refs.alert) return;
      var key = state.errorKey || '';
      if (state.phase === 'error' || state.phase === 'expired' || state.phase === 'stale'
        || state.phase === 'empty' || (state.phase === 'ready' && state.preview && state.preview.empty)) {
        if ((state.phase === 'empty' || state.phase === 'ready') && state.preview && state.preview.empty) {
          key = key || 'format.note.noFormats';
        }
        if (state.phase === 'stale') key = key || 'format.state.stale';
        if (state.phase === 'expired') key = key || 'format.state.expired';
        dom.setText(refs.alert, t(key || 'format.error.failed'));
        refs.alert.setAttribute('data-tone', state.phase === 'empty' ? 'info' : 'error');
        dom.show(refs.alert, true);
      } else if (state.phase === 'ready' && state.preview && state.preview.truncated) {
        dom.setText(refs.alert, t('format.note.truncated'));
        refs.alert.setAttribute('data-tone', 'info');
        dom.show(refs.alert, true);
      } else {
        dom.show(refs.alert, false);
      }
    }

    function renderSummary() {
      if (!refs.summaryText) return;
      if (state.phase === 'loading') dom.setText(refs.summaryText, t('format.state.loading'));
      else if (state.phase === 'idle') dom.setText(refs.summaryText, t('format.state.idle'));
      else if (!hasSelection()) dom.setText(refs.summaryText, t('format.error.confirmDisabled'));
      else {
        var video = state.mergedFormatId || state.videoFormatId || '—';
        var audio = state.audioFormatIds.length > 0 ? state.audioFormatIds.join(' + ') : '—';
        // A video-only stream without any audio is legal, but the result has no
        // sound — say so in the summary instead of letting the user discover it.
        var silent = state.mergedFormatId === null && state.videoFormatId !== null
          && state.audioFormatIds.length === 0;
        dom.setText(refs.summaryText,
          t('format.selected', { video: video, audio: audio }) + ' · '
          + t('format.estimated', { size: dom.formatBytes(totalSelectedBytes()) })
          + (silent ? ' · ' + t('format.note.videoOnlyNoAudio') : ''));
      }
      if (refs.confirm) {
        var canConfirm = state.phase === 'ready' && hasSelection()
          && state.preview && !dom.isExpired(state.preview.expiresAt, now());
        if (canConfirm) refs.confirm.removeAttribute('disabled');
        else refs.confirm.setAttribute('disabled', 'disabled');
      }
      if (refs.recommend) {
        if (state.phase === 'ready' && state.preview && !state.preview.empty) refs.recommend.removeAttribute('disabled');
        else refs.recommend.setAttribute('disabled', 'disabled');
      }
      if (refs.chipLabel) {
        if (state.confirmed) {
          dom.setText(refs.chipLabel, t('format.selected', {
            video: state.confirmed.videoFormatId || '—',
            audio: state.confirmed.audioFormatIds.length > 0 ? state.confirmed.audioFormatIds.join(' + ') : '—'
          }));
          dom.show(refs.chip, true);
        } else dom.show(refs.chip, false);
      }
    }

    function renderGroups() {
      if (!refs.groups) return;
      var defs = ['video-only', 'audio-only', 'merged'];
      for (var i = 0; i < defs.length; i += 1) {
        var group = defs[i];
        var target = refs.groups[group];
        var rows = (state.preview && Array.isArray(state.preview.formats))
          ? groupRows(group).filter(function (row) { return dom.matchesQuery(row, state.query); }) : [];
        dom.setText(target.hint, String(rows.length));
        // Clear by snapshotting tracked rows: fake DOM has neither
        // `firstChild` nor `getBoundingClientRect` (manual §9 pit 60).
        var tracked = target.list._formatRows || [];
        for (var j = 0; j < tracked.length; j += 1) dom.detach(tracked[j]);
        target.list._formatRows = [];
        if (state.phase !== 'ready' || !state.preview || state.preview.empty) continue;
        for (var k = 0; k < rows.length; k += 1) {
          var row = rows[k];
          var selected = group === 'merged' ? state.mergedFormatId === row.formatId
            : group === 'video-only' ? state.videoFormatId === row.formatId
              : state.audioFormatIds.indexOf(row.formatId) !== -1;
          var recommended = state.preview.recommended
            && (group === 'video-only' && state.preview.recommended.videoFormatId === row.formatId
              || group === 'audio-only' && state.preview.recommended.audioFormatId === row.formatId
              || group === 'merged' && state.preview.recommended.videoFormatId === row.formatId);
          var btn = dom.el(doc, 'button', 'format-row', dom.formatRowLabel(row));
          btn.setAttribute('type', 'button');
          btn.setAttribute('id', 'format-row-' + group + '-' + row.formatId);
          btn.setAttribute('data-group', group);
          btn.setAttribute('data-format-id', row.formatId);
          btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
          if (selected) btn.className += ' is-selected';
          if (recommended) btn.appendChild(dom.el(doc, 'span', 'format-badge', t('format.recommended')));
          if (row.note) btn.appendChild(dom.el(doc, 'span', 'format-note-item', row.note));
          (function (g, id) {
            btn.addEventListener('click', function () { chooseRow(g, id); });
          })(group, row.formatId);
          target.list.appendChild(btn);
          target.list._formatRows.push(btn);
        }
      }
    }

    function render() {
      if (!mounted) return;
      if (refs.modal) refs.modal.setAttribute('data-phase', state.phase);
      if (refs.media) {
        if (state.preview && state.preview.media) {
          dom.setText(refs.media, state.preview.media.title);
          dom.show(refs.media, true);
        } else dom.show(refs.media, false);
      }
      if (refs.search) {
        if (state.phase === 'ready' && state.preview && !state.preview.empty) refs.search.removeAttribute('disabled');
        else refs.search.setAttribute('disabled', 'disabled');
      }
      renderAlert();
      renderGroups();
      renderSummary();
    }

    function applyPreview(dto) {
      state.preview = dto;
      state.previewUrl = state.url;
      state.phase = dto.empty ? 'empty' : 'ready';
      state.errorKey = null;
      state.videoFormatId = null;
      state.mergedFormatId = null;
      state.audioFormatIds = [];
      state.confirmed = null;
      onSelectionChange(null);
      render();
    }

    // ---- Public controller ---------------------------------------------
    controller.mount = mount;
    controller.open = function () {
      if (!mounted) return;
      state.url = String(getUrl() || '').trim();
      dom.show(refs.backdrop, true);
      if (!dom.isHttpUrl(state.url)) {
        state.phase = 'error';
        state.errorKey = 'format.error.invalidUrl';
        render();
        return;
      }
      if (state.preview && !dom.isExpired(state.preview.expiresAt, now())
        && state.preview.previewId && state.previewUrl === state.url) {
        render();
        return;
      }
      var previousId = state.preview && state.preview.previewId ? state.preview.previewId : '';
      var seq = ++state.seq;
      state.loading = true;
      state.phase = 'loading';
      state.errorKey = null;
      state.preview = null;
      render();
      call('FORMAT_PREVIEW', {
        url: state.url,
        ...(previousId ? { previousPreviewId: previousId } : {})
      }).then(function (result) {
        if (seq !== state.seq) return;
        state.loading = false;
        if (!result || result.ok !== true || !result.preview) {
          state.phase = 'error';
          state.errorKey = ERROR_KEYS[result && result.code] || 'format.error.failed';
          render();
          return;
        }
        applyPreview(result.preview);
      }).catch(function () {
        if (seq !== state.seq) return;
        state.loading = false;
        state.phase = 'error';
        state.errorKey = 'format.error.failed';
        render();
      });
    };

    controller.cancel = function () {
      state.seq += 1;
      state.loading = false;
      dom.show(refs.backdrop, false);
      render();
    };
    controller.clearSelection = clearSelection;

    /** Called by `downloadPayload()` before DOWNLOAD_START. */
    controller.getSelection = function () {
      var sel = state.confirmed;
      if (sel === null) return null;
      if (sel.url !== String(getUrl() || '').trim()) {
        state.phase = 'stale';
        state.errorKey = 'format.state.stale';
        render();
        // Same rule as the subtitle picker: explain why the submission was
        // blocked instead of silently doing nothing.
        dom.show(refs.backdrop, true);
        notify(t('format.state.stale'));
        return false;
      }
      if (dom.isExpired(sel.expiresAt, now())) {
        state.phase = 'expired';
        state.errorKey = 'format.state.expired';
        render();
        dom.show(refs.backdrop, true);
        notify(t('format.state.expired'));
        return false;
      }
      return {
        previewId: sel.previewId,
        videoFormatId: sel.videoFormatId,
        audioFormatIds: sel.audioFormatIds.slice()
      };
    };

    controller.confirm = function () {
      if (state.phase !== 'ready' || !state.preview || !hasSelection()
        || dom.isExpired(state.preview.expiresAt, now())) return false;
      state.confirmed = freezeSelection();
      onSelectionChange(null);
      dom.show(refs.backdrop, false);
      render();
      return true;
    };

    /** Called after DOWNLOAD_START. A consumed/dead ticket must be forgotten. */
    controller.onEnqueueResult = function (result) {
      if (result && result.accepted === true && result.enqueued === true) {
        state.preview = null;
        clearSelection();
        return null;
      }
      var code = result && result.code;
      var ticket = result && result.ticket;
      var spent = result && Array.isArray(result.spent) ? result.spent : null;
      // D-378: a refusal owned by another ticket/stage (subtitle picker, later
      // enqueue checks) is not a format error. Whether our confirmation is now
      // stale depends on whether THIS request already consumed the format
      // ticket: if it did, drop it silently; if the refusal came before the
      // format ticket was spent, keep the still-valid selection.
      if (state.confirmed && ticket !== undefined && ticket !== 'format') {
        if (spent !== null && spent.indexOf('format') !== -1) {
          clearSelection();
          state.preview = null;
          state.phase = 'idle';
          state.errorKey = null;
          render();
        }
        return null;
      }
      // D-375 (audit P3-2): the main process spends the format ticket before
      // subtitle merge and enqueue (directory / credential) checks. Those
      // refusals are NOT format errors, but the ticket is already gone — clear
      // the stale confirmation so the next submit does not hit PREVIEW_CONSUMED
      // and blame "格式预览已过期"; return null so the page shows the real reason.
      if (state.confirmed && TICKET_SPENT_NON_FORMAT && TICKET_SPENT_NON_FORMAT[code] === true) {
        clearSelection();
        state.preview = null;
        state.phase = 'idle';
        state.errorKey = null;
        render();
        return null;
      }
      // ONLY a format-ticket refusal invalidates the confirmation. Any other
      // refusal (site gate, cancelled pre-check, subtitle picker, transport
      // error) leaves the still-valid selection alone and returns null, so the
      // page reports the ACTUAL reason instead of a format-expired sentence.
      if (state.confirmed && TICKET_DEAD[code] === true) {
        state.confirmed.expiresAt = '1970-01-01T00:00:00.000Z';
        state.preview = null;
        state.phase = 'expired';
        state.errorKey = ERROR_KEYS[code] || 'format.error.expired';
        onSelectionChange(null);
        render();
        return t(state.errorKey);
      }
      return null;
    };

    /** URL edit invalidates every old preview and selection. */
    controller.onUrlChanged = function (url) {
      var next = String(url || '').trim();
      if (!state.preview && !state.confirmed && !state.loading) {
        state.url = next;
        return false;
      }
      if (state.url && next !== state.url) {
        state.seq += 1;
        state.loading = false;
        state.confirmed = null;
        state.videoFormatId = null;
        state.mergedFormatId = null;
        state.audioFormatIds = [];
        if (state.preview && state.preview.previewId) releaseTicket(state.preview.previewId);
        state.preview = null;
        state.previewUrl = '';
        state.phase = 'stale';
        state.errorKey = 'format.state.stale';
        state.url = next;
        onSelectionChange(null);
        render();
        return true;
      }
      state.url = next;
      return false;
    };

    /** Test/layout hook: render a whitelisted DTO without any IPC. */
    controller.renderPreview = function (dto) {
      state.url = String(getUrl() || '').trim();
      applyPreview(dto);
      dom.show(refs.backdrop, true);
    };
    controller.state = state;
    controller.refs = refs;
    controller.close = function () { dom.show(refs.backdrop, false); };
    return controller;
  }

  YTVDLT.formats = {
    create: create,
    ERROR_KEYS: ERROR_KEYS,
    MAX_AUDIO_FORMATS: MAX_AUDIO_FORMATS,
    formatBytes: dom && dom.formatBytes,
    isExpired: dom && dom.isExpired,
    isHttpUrl: dom && dom.isHttpUrl
  };
})(typeof window === 'undefined' ? this : window);
