/**
 * queue-module-loader.js — the queue page's live-only component loaders
 * (P6 拆分, D-314).
 *
 * Moved VERBATIM from queue.js (move-only): the subtitle picker, TXT import,
 * playlist selector and supported-sites panel loaders, together with ALL of
 * their mount state (subtitlePicker / subtitleLoading / txtImport /
 * txtImportLoading / playlistImport / playlistImportLoading / supportedSites /
 * supportedSitesLoading). The state exists here exactly once — queue.js reads
 * it through the get* accessors, never a second copy (D-314 业主裁定).
 *
 * Contract (D-314):
 *   global.YTVDLTQueueModuleLoader = function createQueueModuleLoader(ctx) { … }
 *     ctx: { doc, global, t, live, param, notify, call, choice, refresh,
 *            enqueueSingleDownload }   (live / choice read as live references)
 *     returns { mountSubtitlePicker, ensureSubtitlePicker, getSubtitlePicker,
 *               mountTxtImport, ensureTxtImport, getTxtImport,
 *               mountPlaylistImport, ensurePlaylistImport, getPlaylistImport,
 *               ensureSupportedSites, notifyUrlChanged }
 *
 * Every loader is lazy for the same reason (D-120): a file:// preview has no
 * bridge, so a page load must add ZERO nodes and ZERO probes — the frozen
 * screenshot baselines stay byte-identical.
 *
 * Loaded as a static classic <script> by queue/index.html immediately before
 * queue.js (manual §3.0 load-chain sync points); queue.js asserts this global
 * at boot (fail loud).
 */
(function (global) {
  'use strict';

  global.YTVDLTQueueModuleLoader = function createQueueModuleLoader(ctx) {
    var doc = ctx.doc;
    var t = ctx.t;
    var live = ctx.live;
    var param = ctx.param;
    var notify = ctx.notify;
    var call = ctx.call;
    var choice = ctx.choice;
    var refresh = ctx.refresh;
    var enqueueSingleDownload = ctx.enqueueSingleDownload;

    /**
     * Stage 5: the subtitle picker is a component in its own right, but it is
     * mounted ONLY in live mode (a preload bridge exists) or when the layout
     * switch `?subtitle=1` is given. That is the D-120 rule: static file://
     * preview and the frozen screenshot baselines must stay byte-identical.
     * A page load therefore adds ZERO nodes and ZERO probes by default.
     */
    var subtitlePicker = null;
    var subtitleLoading = false;

    /**
     * TXT batch import entry. Loaded ONLY when a preload bridge exists (or via
     * `?txtimport=1` for layout checks), exactly like the subtitle picker: the
     * frozen static screenshot baselines must not gain a single DOM node.
     */
    var txtImport = null;
    var txtImportLoading = false;
    /** Live playlist selector — also loaded only in live mode (frozen baselines). */
    var playlistImport = null;
    var playlistImportLoading = false;
    /** D-134: the supported-sites panel; same live-only reason as above. */
    var supportedSites = null;
    var supportedSitesLoading = false;
    /** Task 3: live format picker — loaded only in live mode (frozen baselines). */
    var formatPicker = null;
    var formatLoading = false;

    // ---- Stage 5: subtitle picker wiring -----------------------------------
    // The picker lives in its own zero-dependency browser script. It is loaded
    // ONLY when a preload bridge exists (live mode), so file:// static preview
    // and the 31 frozen screenshot baselines are untouched. A page load never
    // probes: the single SUBTITLE_PREVIEW call happens when the user clicks the
    // entry button inside the component.
    function subtitleUrl() {
      var field = doc.getElementById('queue-url');
      return field === null ? '' : String(field.value || '').trim();
    }

    function mountSubtitlePicker(factory) {
      if (subtitlePicker !== null || !factory || typeof factory.create !== 'function') return;
      var anchor = doc.getElementById('queue-paste-form');
      if (anchor === null) return;
      subtitlePicker = factory.create({
        doc: doc,
        t: t,
        call: call,
        notify: notify,
        getUrl: subtitleUrl,
        getKind: function () { return choice.kind; },
        onSelectionChange: function () { /* the chip is owned by the picker */ }
      });
      subtitlePicker.mount(anchor, '../../styles/subtitles.css', doc.getElementById('queue-paste'));
      // A typed/pasted URL invalidates any ticket bound to the previous one.
      var field = doc.getElementById('queue-url');
      if (field !== null) {
        field.addEventListener('input', function () {
          if (subtitlePicker !== null) subtitlePicker.onUrlChanged(subtitleUrl());
        });
      }
    }

    function ensureSubtitlePicker() {
      if (subtitlePicker !== null || subtitleLoading) return;
      // `?subtitle=1` is a layout/no-bridge verification switch only. Every
      // frozen e2e case omits it, so no baseline sees a single extra node.
      var force = param('subtitle', '') === '1';
      if (!live.active && !force) return;
      var existing = global.YTVDLT && global.YTVDLT.subtitles;
      if (existing) { mountSubtitlePicker(existing); return; }
      subtitleLoading = true;
      var tag = doc.createElement('script');
      tag.setAttribute('src', '../../subtitles/subtitle-picker.js');
      tag.addEventListener('load', function () {
        subtitleLoading = false;
        mountSubtitlePicker(global.YTVDLT && global.YTVDLT.subtitles);
      });
      tag.addEventListener('error', function () {
        subtitleLoading = false;
        notify(t('subtitle.error.unavailable'));
      });
      if (doc.head && typeof doc.head.appendChild === 'function') doc.head.appendChild(tag);
      else subtitleLoading = false;
    }

    function mountTxtImport(factory) {
      if (txtImport !== null || !factory || typeof factory.create !== 'function') return;
      var anchor = doc.getElementById('queue-paste-form');
      if (anchor === null) return;
      txtImport = factory.create({
        doc: doc,
        t: t,
        call: call,
        notify: notify,
        // The batch must inherit the SAME type / quality / audio choices a
        // normal single download would use; the main process reads the rest of
        // the settings (paths / subtitles / network) from ConfigStore.
        getChoice: function () {
          return {
            kind: choice.kind,
            videoQuality: choice.videoQuality,
            audioQuality: choice.audioQuality,
            audioFormat: choice.audioFormat
          };
        },
        refresh: refresh
      });
      txtImport.mount(anchor, '../../styles/txt-import.css');
    }

    function ensureTxtImport() {
      if (txtImport !== null || txtImportLoading) return;
      var force = param('txtimport', '') === '1';
      if (!live.active && !force) return;
      var existing = global.YTVDLT && global.YTVDLT.txtImport;
      if (existing) { mountTxtImport(existing); return; }
      txtImportLoading = true;
      var tag = doc.createElement('script');
      tag.setAttribute('src', '../../txt-import/txt-import.js');
      tag.addEventListener('load', function () {
        txtImportLoading = false;
        mountTxtImport(global.YTVDLT && global.YTVDLT.txtImport);
      });
      tag.addEventListener('error', function () { txtImportLoading = false; });
      if (doc.head && typeof doc.head.appendChild === 'function') doc.head.appendChild(tag);
      else txtImportLoading = false;
    }

    function mountPlaylistImport(factory) {
      if (playlistImport !== null || !factory || typeof factory.create !== 'function') return;
      var anchor = doc.getElementById('queue-paste-form');
      if (anchor === null) return;
      playlistImport = factory.create({
        doc: doc,
        t: t,
        call: call,
        notify: notify,
        getChoice: function () {
          return {
            kind: choice.kind,
            videoQuality: choice.videoQuality,
            audioQuality: choice.audioQuality,
            audioFormat: choice.audioFormat
          };
        },
        refresh: refresh,
        // Bypasses auto-detection: a failed probe can fall back to the normal
        // single-download path without re-entering the playlist selector.
        startSingleDownload: function (url) { enqueueSingleDownload(url); },
        readUrl: function () {
          var field = doc.getElementById('queue-url');
          return field === null ? '' : String(field.value || '').trim();
        }
      });
      playlistImport.mount(anchor, '../../styles/playlist-import.css');
    }

    function ensurePlaylistImport() {
      if (playlistImport !== null || playlistImportLoading) return;
      var force = param('playlist', '') === '1';
      if (!live.active && !force) return;
      var existing = global.YTVDLT && global.YTVDLT.playlists;
      if (existing) { mountPlaylistImport(existing); return; }
      playlistImportLoading = true;
      var tag = doc.createElement('script');
      tag.setAttribute('src', '../../playlists/playlist-import.js');
      tag.addEventListener('load', function () {
        playlistImportLoading = false;
        mountPlaylistImport(global.YTVDLT && global.YTVDLT.playlists);
      });
      tag.addEventListener('error', function () { playlistImportLoading = false; });
      if (doc.head && typeof doc.head.appendChild === 'function') doc.head.appendChild(tag);
      else playlistImportLoading = false;
    }

    /** D-134：把「支持的网站」入口挂到粘贴框旁边（仅 live 模式注入）。 */
    function mountSupportedSites(factory) {
      if (supportedSites !== null || !factory || typeof factory.create !== 'function') return;
      var anchor = doc.getElementById('queue-paste-form');
      if (anchor === null) return;
      supportedSites = factory.create({ doc: doc, t: t, call: call, notify: notify });
      supportedSites.mount(anchor, '../../styles/supported-sites.css');
    }

    /**
     * Lazy loader, identical in shape to the txt-import / playlist loaders.
     *
     * Why lazy at all: the panel is only useful in the packaged app (there is no
     * engine in a file:// preview), and loading it unconditionally would add a
     * button and a stylesheet to every frozen screenshot baseline.
     */
    function ensureSupportedSites() {
      if (supportedSites !== null || supportedSitesLoading) return;
      if (!live.active) return;
      var existing = global.YTVDLT && global.YTVDLT.supportedSites;
      if (existing) { mountSupportedSites(existing); return; }
      supportedSitesLoading = true;
      var tag = doc.createElement('script');
      tag.setAttribute('src', '../../sites/supported-sites.js');
      tag.addEventListener('load', function () {
        supportedSitesLoading = false;
        mountSupportedSites(global.YTVDLT && global.YTVDLT.supportedSites);
      });
      tag.addEventListener('error', function () { supportedSitesLoading = false; });
      if (doc.head && typeof doc.head.appendChild === 'function') doc.head.appendChild(tag);
      else supportedSitesLoading = false;
    }

    // ---- Task 3: live format picker wiring --------------------------------
    // Same lazy, live-only contract as the subtitle picker: ZERO nodes and
    // ZERO probes in a static file:// preview, so all 31 baselines stay intact.
    function mountFormatPicker(factory) {
      if (formatPicker !== null || !factory || typeof factory.create !== 'function') return;
      var anchor = doc.getElementById('queue-paste-form');
      if (anchor === null) return;
      formatPicker = factory.create({
        doc: doc,
        t: t,
        call: call,
        notify: notify,
        getUrl: subtitleUrl
      });
      formatPicker.mount(anchor, '../../styles/format-picker.css', doc.getElementById('queue-paste'));
      var field = doc.getElementById('queue-url');
      if (field !== null) {
        field.addEventListener('input', function () {
          if (formatPicker !== null) formatPicker.onUrlChanged(subtitleUrl());
        });
      }
    }

    function ensureFormatPicker() {
      if (formatPicker !== null || formatLoading) return;
      var force = param('format', '') === '1';
      if (!live.active && !force) return;
      var existing = global.YTVDLT && global.YTVDLT.formats;
      if (existing) { mountFormatPicker(existing); return; }
      formatLoading = true;
      function loadScript(src, done) {
        var tag = doc.createElement('script');
        tag.setAttribute('src', src);
        tag.addEventListener('load', done);
        tag.addEventListener('error', function () { formatLoading = false; });
        if (doc.head && typeof doc.head.appendChild === 'function') doc.head.appendChild(tag);
        else formatLoading = false;
      }
      loadScript('../../formats/format-picker-dom.js', function () {
        loadScript('../../formats/format-picker.js', function () {
          formatLoading = false;
          mountFormatPicker(global.YTVDLT && global.YTVDLT.formats);
        });
      });
    }

    return {
      mountFormatPicker: mountFormatPicker,
      ensureFormatPicker: ensureFormatPicker,
      getFormatPicker: function () { return formatPicker; },
      mountSubtitlePicker: mountSubtitlePicker,
      ensureSubtitlePicker: ensureSubtitlePicker,
      getSubtitlePicker: function () { return subtitlePicker; },
      mountTxtImport: mountTxtImport,
      ensureTxtImport: ensureTxtImport,
      getTxtImport: function () { return txtImport; },
      mountPlaylistImport: mountPlaylistImport,
      ensurePlaylistImport: ensurePlaylistImport,
      getPlaylistImport: function () { return playlistImport; },
      ensureSupportedSites: ensureSupportedSites,
      // D-314: the deep-link path invalidates a ticket for the previous URL
      // without firing an `input` event; that is the only outside caller.
      notifyUrlChanged: function () {
        if (subtitlePicker !== null) subtitlePicker.onUrlChanged(subtitleUrl());
        if (formatPicker !== null) formatPicker.onUrlChanged(subtitleUrl());
      }
    };
  };
})(typeof window === 'undefined' ? this : window);
