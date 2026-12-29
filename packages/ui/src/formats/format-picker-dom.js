/**
 * format-picker-dom.js — Task 3: pure helpers + DOM builders for the live
 * format panel. Loaded (live mode only) immediately BEFORE format-picker.js;
 * no DOM and no probe happens at load time. All site-supplied text is painted
 * with `textContent` (never `innerHTML`); no URL is ever rendered.
 */
(function (global) {
  'use strict';

  var YTVDLT = global.YTVDLT || (global.YTVDLT = {});
  var MAX_AUDIO_FORMATS = 4;

  var ERROR_KEYS = {
    PREVIEW_UNAVAILABLE: 'format.error.unavailable',
    PREVIEW_INVALID_URL: 'format.error.invalidUrl',
    PREVIEW_FAILED: 'format.error.failed',
    PREVIEW_EXPIRED: 'format.error.expired',
    PREVIEW_CONSUMED: 'format.error.consumed',
    PREVIEW_URL_MISMATCH: 'format.error.mismatch',
    PREVIEW_UNKNOWN: 'format.error.unknown',
    FORMAT_PREVIEW_REQUIRED: 'format.error.expired',
    FORMAT_PREVIEW_UNAVAILABLE: 'format.error.unavailable',
    FORMAT_SELECTION_INVALID: 'format.error.selectionInvalid',
    FORMAT_PREVIEW_ACCOUNT_CHANGED: 'format.error.accountChanged',
    FORMAT_COMBO_UNSUPPORTED: 'format.error.comboUnsupported',
    BRIDGE_UNAVAILABLE: 'format.error.bridge',
    IPC_ERROR: 'format.error.failed'
  };

  // Codes that PROVE the format ticket is dead (spent or never usable). Any
  // other refusal (site gate, subtitle picker, cancelled pre-check, transport
  // error) leaves the confirmed selection untouched and is reported by the page.
  var TICKET_DEAD = {
    PREVIEW_EXPIRED: true, PREVIEW_CONSUMED: true, PREVIEW_UNKNOWN: true,
    PREVIEW_URL_MISMATCH: true, PREVIEW_INVALID_URL: true, PREVIEW_REQUIRED: true,
    FORMAT_PREVIEW_REQUIRED: true, FORMAT_PREVIEW_UNAVAILABLE: true,
    FORMAT_SELECTION_INVALID: true, FORMAT_COMBO_UNSUPPORTED: true,
    FORMAT_PREVIEW_ACCOUNT_CHANGED: true
  };

  // D-375 (audit P3-2): `m5-download-start.ts` spends the format ticket BEFORE
  // subtitle merge and enqueue (directory / credential) checks. When one of
  // those later checks refuses, the ticket is already spent even though the
  // format selection was fine. Drop the stale confirmation silently instead of
  // showing "格式预览已过期" on the next submit; the page reports the real code.
  var TICKET_SPENT_NON_FORMAT = {
    SUBTITLE_NO_MANUAL_TRACK: true, SUBTITLE_LANGUAGE_UNKNOWN: true,
    PRIVATE_DIR_UNRESOLVABLE: true, DOWNLOAD_DIR_UNRESOLVABLE: true,
    AUTH_VAULT_CORRUPT: true, AUTH_PROFILE_NOT_FOUND: true,
    AUTH_DOMAIN_NOT_ALLOWED: true
  };

  function isHttpUrl(value) { return /^https?:\/\//i.test(String(value || '').trim()); }
  function isExpired(expiresAt, now) {
    var ms = Date.parse(expiresAt);
    return !isFinite(ms) || ms <= now;
  }
  function formatBytes(bytes) {
    if (bytes === null || bytes === undefined || !isFinite(bytes) || bytes < 0) return '—';
    if (bytes < 1024) return String(Math.round(bytes)) + ' B';
    var units = ['KiB', 'MiB', 'GiB', 'TiB'];
    var value = bytes / 1024;
    var index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
    return value.toFixed(1) + ' ' + units[index];
  }
  function rowSize(row) {
    if (row.filesize !== null && row.filesize !== undefined) return row.filesize;
    if (row.filesizeApprox !== null && row.filesizeApprox !== undefined) return row.filesizeApprox;
    return null;
  }
  function rowLabel(row) {
    var parts = [row.formatId];
    if (row.width && row.height) parts.push(row.width + '×' + row.height);
    else if (row.height) parts.push(row.height + 'p');
    if (row.vcodec && row.vcodec !== 'none') parts.push(row.vcodec);
    if (row.acodec && row.acodec !== 'none') parts.push(row.acodec);
    return parts.join(' · ');
  }
  function formatRowLabel(row) {
    var bits = [rowLabel(row)];
    if (row.fps !== null && row.fps !== undefined) bits.push(row.fps + ' fps');
    if (row.tbr !== null && row.tbr !== undefined) bits.push(Math.round(row.tbr) + ' kbps');
    bits.push(formatBytes(rowSize(row)));
    return bits.join(' · ');
  }
  function matchesQuery(row, query) {
    if (!query) return true;
    var haystack = [row.formatId, row.ext, row.width, row.height, row.vcodec, row.acodec, row.note]
      .map(function (v) { return String(v === null || v === undefined ? '' : v).toLowerCase(); })
      .join(' ');
    return haystack.indexOf(query.toLowerCase()) !== -1;
  }

  function el(doc, tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function show(node, visible) {
    if (!node) return;
    if (visible) node.removeAttribute('hidden');
    else node.setAttribute('hidden', 'true');
  }
  function setText(node, value) { if (node) node.textContent = String(value); }
  function detach(node) {
    if (!node) return;
    var parent = node.parentNode;
    if (parent !== null && parent !== undefined && typeof parent.removeChild === 'function') {
      parent.removeChild(node);
    }
  }

  function buildButton(doc, t, onOpen) {
    var button = el(doc, 'button', 'format-entry', t('format.entry'));
    button.setAttribute('type', 'button');
    button.setAttribute('id', 'queue-formats-open');
    button.setAttribute('data-i18n', 'format.entry');
    button.addEventListener('click', function (event) {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      onOpen();
    });
    return button;
  }

  function buildChip(doc, t, onClear) {
    var chip = el(doc, 'span', 'format-chip');
    chip.setAttribute('id', 'queue-formats-chip');
    chip.setAttribute('hidden', 'true');
    var label = el(doc, 'span', 'format-chip-label');
    var clear = el(doc, 'button', 'format-chip-clear', '×');
    clear.setAttribute('type', 'button');
    clear.setAttribute('id', 'queue-formats-clear');
    clear.setAttribute('data-i18n-aria-label', 'format.clear.aria');
    clear.setAttribute('aria-label', t('format.clear.aria'));
    clear.addEventListener('click', function (event) {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      onClear();
    });
    chip.appendChild(label);
    chip.appendChild(clear);
    return { chip: chip, label: label };
  }

  function buildModal(doc, t, actions) {
    var refs = {};
    var backdrop = el(doc, 'div', 'modal-backdrop');
    backdrop.setAttribute('id', 'format-modal');
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'format-modal-title');
    backdrop.setAttribute('hidden', 'true');

    var modal = el(doc, 'div', 'modal format-modal');
    modal.setAttribute('data-phase', 'idle');
    refs.modal = modal;

    var head = el(doc, 'header', 'format-head');
    var title = el(doc, 'h2', '', t('format.title'));
    title.setAttribute('id', 'format-modal-title');
    title.setAttribute('data-i18n', 'format.title');
    var close = el(doc, 'button', 'format-icon-btn', '×');
    close.setAttribute('type', 'button');
    close.setAttribute('id', 'format-close');
    close.setAttribute('aria-label', t('format.close.aria'));
    close.setAttribute('data-i18n-aria-label', 'format.close.aria');
    close.addEventListener('click', actions.onCancel);
    head.appendChild(title);
    head.appendChild(close);

    var media = el(doc, 'p', 'format-media');
    media.setAttribute('id', 'format-media');
    media.setAttribute('hidden', 'true');
    refs.media = media;

    var alertBox = el(doc, 'div', 'format-alert');
    alertBox.setAttribute('id', 'format-alert');
    alertBox.setAttribute('role', 'status');
    alertBox.setAttribute('aria-live', 'polite');
    alertBox.setAttribute('data-tone', 'info');
    alertBox.setAttribute('hidden', 'true');
    refs.alert = alertBox;

    var search = el(doc, 'input', 'format-search');
    search.setAttribute('type', 'search');
    search.setAttribute('id', 'format-search');
    search.setAttribute('placeholder', t('format.search.placeholder'));
    search.setAttribute('data-i18n-placeholder', 'format.search.placeholder');
    search.setAttribute('aria-label', t('format.search.placeholder'));
    search.addEventListener('input', function () { actions.onQuery(String(search.value || '').trim()); });
    refs.search = search;

    var body = el(doc, 'div', 'format-body');
    refs.groups = {};
    var defs = [['video-only', 'format.group.video'], ['audio-only', 'format.group.audio'], ['merged', 'format.group.merged']];
    for (var i = 0; i < defs.length; i += 1) {
      var section = el(doc, 'section', 'format-group');
      section.setAttribute('data-group', defs[i][0]);
      var heading = el(doc, 'h3', '', t(defs[i][1]));
      heading.setAttribute('data-i18n', defs[i][1]);
      var hint = el(doc, 'span', 'format-group-count');
      var list = el(doc, 'div', 'format-rows');
      list.setAttribute('data-group', defs[i][0]);
      section.appendChild(heading);
      section.appendChild(hint);
      section.appendChild(list);
      body.appendChild(section);
      refs.groups[defs[i][0]] = { hint: hint, list: list };
    }

    var summary = el(doc, 'div', 'format-summary');
    summary.setAttribute('id', 'format-summary');
    var summaryText = el(doc, 'span', 'format-summary-text');
    summaryText.setAttribute('id', 'format-summary-text');
    var recommend = el(doc, 'button', 'format-recommend', t('format.recommend'));
    recommend.setAttribute('type', 'button');
    recommend.setAttribute('id', 'format-recommend');
    recommend.setAttribute('data-i18n', 'format.recommend');
    recommend.addEventListener('click', actions.onRecommend);
    summary.appendChild(summaryText);
    summary.appendChild(recommend);
    refs.summaryText = summaryText;
    refs.recommend = recommend;

    var footnote = el(doc, 'p', 'format-note', t('format.note.intro'));
    footnote.setAttribute('data-i18n', 'format.note.intro');

    var actionsRow = el(doc, 'footer', 'format-actions');
    var clear = el(doc, 'button', '', t('format.clear'));
    clear.setAttribute('type', 'button');
    clear.setAttribute('id', 'format-clear');
    clear.setAttribute('data-i18n', 'format.clear');
    clear.addEventListener('click', actions.onClear);
    var cancel = el(doc, 'button', '', t('format.cancel'));
    cancel.setAttribute('type', 'button');
    cancel.setAttribute('id', 'format-cancel');
    cancel.setAttribute('data-i18n', 'format.cancel');
    cancel.addEventListener('click', actions.onCancel);
    var confirm = el(doc, 'button', 'primary', t('format.confirm'));
    confirm.setAttribute('type', 'button');
    confirm.setAttribute('id', 'format-confirm');
    confirm.setAttribute('data-i18n', 'format.confirm');
    confirm.addEventListener('click', actions.onConfirm);
    actionsRow.appendChild(clear);
    actionsRow.appendChild(cancel);
    actionsRow.appendChild(confirm);
    refs.confirm = confirm;

    modal.appendChild(head);
    modal.appendChild(media);
    modal.appendChild(alertBox);
    modal.appendChild(search);
    modal.appendChild(body);
    modal.appendChild(summary);
    modal.appendChild(footnote);
    modal.appendChild(actionsRow);
    backdrop.appendChild(modal);
    refs.backdrop = backdrop;
    return refs;
  }

  YTVDLT.formatPickerDom = {
    ERROR_KEYS: ERROR_KEYS, TICKET_DEAD: TICKET_DEAD,
    TICKET_SPENT_NON_FORMAT: TICKET_SPENT_NON_FORMAT,
    MAX_AUDIO_FORMATS: MAX_AUDIO_FORMATS,
    isHttpUrl: isHttpUrl, isExpired: isExpired, formatBytes: formatBytes,
    formatRowLabel: formatRowLabel, rowSize: rowSize, matchesQuery: matchesQuery,
    el: el, show: show, setText: setText, detach: detach,
    buildButton: buildButton, buildChip: buildChip, buildModal: buildModal
  };
})(typeof window === 'undefined' ? this : window);
