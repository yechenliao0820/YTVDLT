/**
 * ipc-bridge.js — the ONLY way a dialog talks to the main process.
 *
 * Zero imports by design: no `electron`, no `node:fs`, no child_process.
 * The preload script exposes a narrow `window.ytvdltBridge` whitelist.
 * When the bridge is absent (static file:// preview / headless screenshot),
 * calls degrade to a structured "unavailable" result instead of throwing.
 */
(function (global) {
  'use strict';
  var YTVDLT = global.YTVDLT || (global.YTVDLT = {});

  var ALLOWED_COMMANDS = [
    'PROBE', 'PROBE_PLAYLIST',
    'DIALOG_OPEN', 'DIALOG_CONFIRM', 'PATH_PREVIEW',
    'CONFIG_GET', 'CONFIG_SET',
    // D-76: the real task surface. Until this change the queue and detail pages
    // only wrote `{action, taskId}` into a <pre> and never called the main
    // process, so every button was inert in the packaged app.
    'TASK_LIST', 'TASK_DETAIL', 'TASK_ACTION', 'DOWNLOAD_START',
    // Stage 5 (append-only): live, on-demand subtitle preview. The queue page
    // has its own CHANNELS table, but the symbolic names must also be known
    // here so no caller can be rejected by the command whitelist (§5).
    'SUBTITLE_PREVIEW', 'SUBTITLE_PREVIEW_CANCEL',
    // D-129 / D-130 (append-only): the two batch-import surfaces. Their UI
    // components call `queue.js::call()` directly today, but §5 requires all
    // THREE cable tables to agree. Registering them here prevents a future
    // dialog / renderer caller from being silently rejected with
    // `command-not-allowed` (the classic "button does nothing" failure).
    'TXT_IMPORT_PICK', 'TXT_IMPORT_ENQUEUE',
    'PLAYLIST_PREVIEW', 'PLAYLIST_PREVIEW_CANCEL', 'PLAYLIST_BATCH_ENQUEUE',
    // D-134 (append-only): supported-site discovery + per-URL pre-check. §5
    // requires all THREE cable tables to agree; the panel lives on the queue
    // page today, but registering the names here keeps a future dialog or
    // renderer caller from being rejected with `command-not-allowed`.
    'SUPPORTED_SITES', 'URL_SUPPORT_CHECK',
    // T5 (append-only): user-level pre-check cancellation + batch progress.
    // CANCEL takes no payload (it stops the CURRENT in-flight pre-check);
    // STATUS is a read-only poll. §5 requires all THREE cable tables to agree.
    'URL_SUPPORT_CHECK_CANCEL', 'URL_SUPPORT_CHECK_STATUS',
    // D-139 (append-only): command templates. The settings page calls the wire
    // strings directly today; §5 requires all three cable tables to agree so a
    // future caller is never rejected with `command-not-allowed`.
    'TEMPLATE_LIST', 'TEMPLATE_SAVE', 'TEMPLATE_DELETE',
    // D-148 (append-only): the "Star on GitHub" nudge. §5 requires all THREE
    // cable tables to agree; the prompt lives on the queue page today, but
    // registering the names here keeps a future renderer caller from being
    // silently rejected with `command-not-allowed` (the classic "click does
    // nothing" failure).
    'STAR_PROMPT_CHECK', 'STAR_PROMPT_ACTION',
    // D-173 (append-only): main-process clipboard write. The task-log page
    // calls the wire string directly today (no ipc-bridge.js on that page, the
    // settings.js pattern); §5 requires all THREE cable tables to agree so a
    // future caller is never rejected with `command-not-allowed`.
    'CLIPBOARD_WRITE',
    // D-324 (append-only): "shut down when this queue finishes". The queue
    // page's own CHANNELS table is the caller today; registering the names
    // here + below keeps the three cable tables (§5) in agreement so no future
    // renderer caller is silently rejected.
    'POWER_OFF_STATUS', 'POWER_OFF_ARM',
    // D-327 (append-only): the download-control panel's own read/write pair.
    // §5 requires all THREE cable tables to agree; the settings panel calls the
    // wire strings directly today, and registering them here keeps a future
    // caller from being rejected with `command-not-allowed`.
    'DOWNLOAD_CONTROL_GET', 'DOWNLOAD_CONTROL_SET',
    // D-371: the remaining shared/src/ipc.ts constants. The renderer-side table
    // had drifted to 32 of 63 entries; any YTVDLT.bridge.invoke() caller using
    // one of the missing symbolic names was silently rejected. Keep this list
    // in one-to-one sync with IPC_CHANNELS (ui-shell-family test pins it).
    'DOWNLOAD_CANCEL', 'ENGINE_EVENT', 'RUNTIME_STATUS', 'ERROR_REPORT',
    'DOWNLOAD_EVENT', 'TASK_STATE', 'HISTORY_QUERY', 'ARTIFACT_VERIFY',
    'PLAYLIST_ENQUEUE', 'SETTINGS_GET', 'SETTINGS_SET',
    'COMPONENT_STATUS', 'COMPONENT_UPDATE',
    'APP_UPDATE_STATUS', 'APP_UPDATE_ACTION',
    'COMPONENT_CHECK', 'COMPONENT_DOWNLOAD', 'COMPONENT_CANCEL',
    'PATH_ACTION', 'THUMBNAIL_CACHE', 'WINDOW_FULLSCREEN', 'APP_INFO',
    'AUTH_PROFILE_LIST', 'AUTH_PROFILE_IMPORT', 'AUTH_PROFILE_IMPORT_CONFIRM',
    'AUTH_PROFILE_DELETE', 'AUTH_PROVIDER_LIST', 'AUTH_LOGIN_START',
    'AUTH_LOGIN_COMPLETE', 'AUTH_LOGIN_CANCEL', 'AUTH_LOGOUT'
  ];

  function bridge() {
    return global.ytvdltBridge && typeof global.ytvdltBridge === 'object'
      ? global.ytvdltBridge : null;
  }

  function isAvailable() {
    var b = bridge();
    return b !== null && typeof b.invoke === 'function';
  }

  /**
   * D-77: names -> wire strings. The preload whitelists the VALUES of
   * `IPC_CHANNELS` (`ytvdlt:task:list`), while every page calls the symbolic
   * name (`TASK_LIST`). Passing the name straight through made the preload
   * reject every call in the packaged app — that is why the paste box, the
   * queue buttons and even the format dialog's PROBE were inert.
   */
  var CHANNEL_STRINGS = {
    PROBE: 'ytvdlt:probe',
    PROBE_PLAYLIST: 'ytvdlt:probePlaylist',
    DIALOG_OPEN: 'ytvdlt:dialog:open',
    DIALOG_CONFIRM: 'ytvdlt:dialog:confirm',
    PATH_PREVIEW: 'ytvdlt:path:preview',
    CONFIG_GET: 'ytvdlt:config:get',
    CONFIG_SET: 'ytvdlt:config:set',
    TASK_LIST: 'ytvdlt:task:list',
    TASK_DETAIL: 'ytvdlt:task:detail',
    TASK_ACTION: 'ytvdlt:task:action',
    DOWNLOAD_START: 'ytvdlt:download:start',
    // Stage 5: exact wire strings from shared/src/ipc.ts (append-only).
    SUBTITLE_PREVIEW: 'ytvdlt:subtitle:preview',
    SUBTITLE_PREVIEW_CANCEL: 'ytvdlt:subtitle:previewCancel',
    // D-129 / D-130: exact wire strings from shared/src/ipc.ts (append-only).
    TXT_IMPORT_PICK: 'ytvdlt:txtImport:pick',
    TXT_IMPORT_ENQUEUE: 'ytvdlt:txtImport:enqueue',
    PLAYLIST_PREVIEW: 'ytvdlt:playlist:preview',
    PLAYLIST_PREVIEW_CANCEL: 'ytvdlt:playlist:previewCancel',
    PLAYLIST_BATCH_ENQUEUE: 'ytvdlt:playlist:batchEnqueue',
    // D-134: exact wire strings from shared/src/ipc.ts (append-only).
    SUPPORTED_SITES: 'ytvdlt:sites:list',
    URL_SUPPORT_CHECK: 'ytvdlt:sites:check',
    // T5: exact wire strings from shared/src/ipc.ts (append-only).
    URL_SUPPORT_CHECK_CANCEL: 'ytvdlt:sites:checkCancel',
    URL_SUPPORT_CHECK_STATUS: 'ytvdlt:sites:checkStatus',
    // D-139: exact wire strings from shared/src/ipc.ts (append-only).
    TEMPLATE_LIST: 'ytvdlt:template:list',
    TEMPLATE_SAVE: 'ytvdlt:template:save',
    TEMPLATE_DELETE: 'ytvdlt:template:delete',
    // D-148: exact wire strings from shared/src/ipc.ts (append-only).
    STAR_PROMPT_CHECK: 'ytvdlt:starPrompt:check',
    STAR_PROMPT_ACTION: 'ytvdlt:starPrompt:action',
    // D-173: exact wire strings from shared/src/ipc.ts (append-only).
    CLIPBOARD_WRITE: 'ytvdlt:clipboard:write',
    // D-324: exact wire strings from shared/src/ipc.ts (append-only).
    POWER_OFF_STATUS: 'ytvdlt:powerOff:status',
    POWER_OFF_ARM: 'ytvdlt:powerOff:arm',
    // D-327: exact wire strings from shared/src/ipc.ts (append-only).
    DOWNLOAD_CONTROL_GET: 'ytvdlt:downloadControl:get',
    DOWNLOAD_CONTROL_SET: 'ytvdlt:downloadControl:set',
    // D-371: complete the remaining IPC_CHANNELS mappings (same values).
    DOWNLOAD_CANCEL: 'ytvdlt:download:cancel',
    ENGINE_EVENT: 'ytvdlt:engine:event',
    RUNTIME_STATUS: 'ytvdlt:runtime:status',
    ERROR_REPORT: 'ytvdlt:error:report',
    DOWNLOAD_EVENT: 'ytvdlt:download:event',
    TASK_STATE: 'ytvdlt:task:state',
    HISTORY_QUERY: 'ytvdlt:history:query',
    ARTIFACT_VERIFY: 'ytvdlt:artifact:verify',
    PLAYLIST_ENQUEUE: 'ytvdlt:playlist:enqueue',
    SETTINGS_GET: 'ytvdlt:settings:get',
    SETTINGS_SET: 'ytvdlt:settings:set',
    COMPONENT_STATUS: 'ytvdlt:component:status',
    COMPONENT_UPDATE: 'ytvdlt:component:update',
    APP_UPDATE_STATUS: 'ytvdlt:appUpdate:status',
    APP_UPDATE_ACTION: 'ytvdlt:appUpdate:action',
    COMPONENT_CHECK: 'ytvdlt:component:check',
    COMPONENT_DOWNLOAD: 'ytvdlt:component:download',
    COMPONENT_CANCEL: 'ytvdlt:component:cancel',
    PATH_ACTION: 'ytvdlt:path:action',
    THUMBNAIL_CACHE: 'ytvdlt:thumbnail:cache',
    WINDOW_FULLSCREEN: 'ytvdlt:window:fullscreen',
    APP_INFO: 'ytvdlt:app:info',
    AUTH_PROFILE_LIST: 'ytvdlt:auth:profile:list',
    AUTH_PROFILE_IMPORT: 'ytvdlt:auth:profile:import',
    AUTH_PROFILE_IMPORT_CONFIRM: 'ytvdlt:auth:profile:importConfirm',
    AUTH_PROFILE_DELETE: 'ytvdlt:auth:profile:delete',
    AUTH_PROVIDER_LIST: 'ytvdlt:auth:provider:list',
    AUTH_LOGIN_START: 'ytvdlt:auth:login:start',
    AUTH_LOGIN_COMPLETE: 'ytvdlt:auth:login:complete',
    AUTH_LOGIN_CANCEL: 'ytvdlt:auth:login:cancel',
    AUTH_LOGOUT: 'ytvdlt:auth:logout'
  };

  /** Whitelisted, synchronous-safe command dispatch. Never builds a command. */
  function invoke(command, payload) {
    if (ALLOWED_COMMANDS.indexOf(command) === -1) {
      return { ok: false, reason: 'command-not-allowed', command: command };
    }
    var b = bridge();
    if (b === null || typeof b.invoke !== 'function') {
      return { ok: false, reason: 'bridge-unavailable', command: command };
    }
    var wire = CHANNEL_STRINGS[command] || command;
    try {
      return b.invoke(wire, payload || {});
    } catch (error) {
      return { ok: false, reason: 'bridge-error', command: command, message: String(error) };
    }
  }

  function requestProbe(url) { return invoke('PROBE', { url: url }); }
  function requestProbePlaylist(url) { return invoke('PROBE_PLAYLIST', { url: url }); }
  function openDialog(kind) { return invoke('DIALOG_OPEN', { kind: kind }); }
  function confirmDialog(result) { return invoke('DIALOG_CONFIRM', result); }
  function previewPath(patch) { return invoke('PATH_PREVIEW', patch); }

  // ---- D-76: real task operations (queue / detail pages) ----
  function listTasks(payload) { return invoke('TASK_LIST', payload || {}); }
  function taskDetail(taskId) { return invoke('TASK_DETAIL', { taskId: taskId }); }
  function taskAction(taskId, action) { return invoke('TASK_ACTION', { taskId: taskId, action: action }); }
  /** D-83: `options` may carry kind / quality / audioQuality / audioFormat. */
  function startDownload(url, options) {
    var request = { url: url, kind: 'video' };
    var extra = options && typeof options === 'object' ? options : {};
    if (extra.kind === 'audio') request.kind = 'audio';
    if (typeof extra.quality === 'string') request.quality = extra.quality;
    if (typeof extra.audioQuality === 'string') request.audioQuality = extra.audioQuality;
    if (typeof extra.audioFormat === 'string') request.audioFormat = extra.audioFormat;
    return invoke('DOWNLOAD_START', request);
  }

  YTVDLT.bridge = {
    ALLOWED_COMMANDS: ALLOWED_COMMANDS,
    isAvailable: isAvailable,
    invoke: invoke,
    requestProbe: requestProbe,
    requestProbePlaylist: requestProbePlaylist,
    openDialog: openDialog,
    confirmDialog: confirmDialog,
    previewPath: previewPath,
    listTasks: listTasks,
    taskDetail: taskDetail,
    taskAction: taskAction,
    startDownload: startDownload
  };
})(window);
