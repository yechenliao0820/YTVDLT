/**
 * Task 3: live format-preview IPC handlers (split out of m5-site-handlers to
 * keep the file-size budget). Two channels, no ticket-spend channel:
 *   - FORMAT_PREVIEW releases a superseded ticket BEFORE probing;
 *   - an absent service answers a stable code, never a fixture fallback.
 */
import { IPC_CHANNELS } from '@ytvdlt/shared';
import { assertPreviewId, assertPreviewUrl, validateM5Payload } from './m5-contracts.js';
import type { M5ChannelDeps, M5Handler, M5HandlerMap } from './m5-channels.js';

export function registerFormatPreviewHandlers(
  handlers: M5HandlerMap,
  deps: M5ChannelDeps,
): void {
  const preview: M5Handler = async (payload) => {
    const record = validateM5Payload(IPC_CHANNELS.FORMAT_PREVIEW, payload);
    const url = assertPreviewUrl(record['url']);
    const previous = record['previousPreviewId'];
    if (previous !== undefined && previous !== '') {
      await deps.formatPreview?.cancel(assertPreviewId(previous));
    }
    if (deps.formatPreview === undefined) {
      return { ok: false, code: 'PREVIEW_UNAVAILABLE', message: '当前构建未启用格式预览' };
    }
    return deps.formatPreview.preview(url);
  };
  const cancel: M5Handler = async (payload) => {
    const record = validateM5Payload(IPC_CHANNELS.FORMAT_PREVIEW_CANCEL, payload);
    const previewId = assertPreviewId(record['previewId']);
    if (deps.formatPreview === undefined) return { ok: false, canceled: false };
    return deps.formatPreview.cancel(previewId);
  };
  handlers.set(IPC_CHANNELS.FORMAT_PREVIEW, preview);
  handlers.set(IPC_CHANNELS.FORMAT_PREVIEW_CANCEL, cancel);
}
