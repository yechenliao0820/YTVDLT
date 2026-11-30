/**
 * M5 download/import-domain IPC handlers (task 4) — composition root.
 *
 * D-314 (move-only): the three handler families now live in their own modules,
 * each registered through the SAME `ctx` created once by `createM5Handlers`:
 *   - `m5-download-start.ts`    DOWNLOAD_START (D-69/D-83, D-134 §3.4 gate,
 *                               stage-3 subtitle ticket);
 *   - `m5-txt-handlers.ts`      TXT_IMPORT_PICK / TXT_IMPORT_ENQUEUE (D-129);
 *   - `m5-playlist-handlers.ts` PLAYLIST_PREVIEW / _CANCEL / BATCH_ENQUEUE
 *                               (D-130).
 * The shared enums, payload readers and ticket-id shapes live in
 * `m5-download-shared.ts`.
 *
 * The pre-check cancellation scope is NOT rebuilt here: register/finish/progress
 * come from the shared `ctx.precheck` closure created once by
 * `createM5Handlers` (D-160 invariant — one scope registry per host, shared with
 * the site domain and its CANCEL/STATUS). No registrar creates its own.
 */
import type { M5HandlerContext, M5HandlerMap } from './m5-channels.js';
import { registerDownloadStart } from './m5-download-start.js';
import { registerTxtHandlers } from './m5-txt-handlers.js';
import { registerPlaylistHandlers } from './m5-playlist-handlers.js';

export function createDownloadHandlers(ctx: M5HandlerContext): M5HandlerMap {
  const handlers: M5HandlerMap = new Map();
  registerDownloadStart(handlers, ctx);
  registerTxtHandlers(handlers, ctx);
  registerPlaylistHandlers(handlers, ctx);
  return handlers;
}
