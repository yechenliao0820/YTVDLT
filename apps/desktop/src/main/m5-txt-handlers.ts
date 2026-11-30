/**
 * TXT batch import handlers (D-314, move-only extraction from
 * `m5-download-handlers.ts`): the D-129 TXT_IMPORT_PICK / TXT_IMPORT_ENQUEUE
 * pair. The service owns the picker, the read, the parse and the ticket store;
 * this layer only validates the wire shape and refuses unknown keys.
 */
import { IPC_CHANNELS } from '@ytvdlt/shared';
import { validateM5Payload } from './m5-contracts.js';
import type { M5HandlerContext, M5HandlerMap } from './m5-channels.js';
import type { AudioFormatChoice, AudioQualityChoice, VideoQualityChoice } from './m5-channels.js';
import type { TxtImportEnqueueDto, TxtImportPickDto } from './txt-import-service.js';
import {
  AUDIO_FORMAT_VALUES,
  AUDIO_QUALITY_VALUES,
  IMPORT_ID_RE,
  VIDEO_QUALITY_VALUES,
} from './m5-download-shared.js';

export function registerTxtHandlers(handlers: M5HandlerMap, ctx: M5HandlerContext): void {
  const deps = ctx.deps;
  const { readOperationId, registerPrecheck, finishPrecheck, trackBatchProgress } = ctx.precheck;

  // ---- TXT batch import ----------------------------------------------------
  // The service owns the native picker, the file read, the parse, the ticket
  // store and the real enqueue. This layer only validates the wire shape and
  // refuses unknown keys, so no renderer can name a local path or inject a URL.
  const txtUnavailablePick = (): TxtImportPickDto => ({
    ok: false, canceled: false, code: 'TXT_IMPORT_UNAVAILABLE',
    fileName: '', importId: '', totalLines: 0, blankCount: 0,
    validCount: 0, invalidCount: 0, duplicateCount: 0, playlistCount: 0,
    items: [], maxUrls: 0,
  });
  const txtUnavailableEnqueue = (): TxtImportEnqueueDto => ({
    ok: false, code: 'TXT_IMPORT_UNAVAILABLE', requested: 0, enqueued: 0,
    failed: 0, taskIds: [], failures: [],
  });

  handlers.set(IPC_CHANNELS.TXT_IMPORT_PICK, async (payload): Promise<TxtImportPickDto> => {
    validateM5Payload(IPC_CHANNELS.TXT_IMPORT_PICK, payload);
    return deps.txtImport === undefined
      ? txtUnavailablePick()
      : deps.txtImport.pick();
  });

  handlers.set(IPC_CHANNELS.TXT_IMPORT_ENQUEUE, async (payload): Promise<TxtImportEnqueueDto> => {
    const record = validateM5Payload(IPC_CHANNELS.TXT_IMPORT_ENQUEUE, payload);
    const operationId = readOperationId(record);
    const importId = record['importId'];
    if (typeof importId !== 'string' || !IMPORT_ID_RE.test(importId)) {
      throw new Error('[m5-ipc] invalid importId');
    }
    const rawKind = record['kind'];
    // §5 rule 1: an out-of-range enum is a protocol failure, not a silent
    // downgrade to `video`. The other three enums already followed this rule;
    // `kind` was the one gap in the new D-129 channel.
    if (rawKind !== undefined && rawKind !== 'video' && rawKind !== 'audio') {
      throw new Error('[m5-ipc] invalid kind');
    }
    const rawQuality = record['quality'];
    const rawAudioQuality = record['audioQuality'];
    const rawAudioFormat = record['audioFormat'];
    if (rawQuality !== undefined && !VIDEO_QUALITY_VALUES.includes(String(rawQuality))) {
      throw new Error('[m5-ipc] invalid quality');
    }
    if (rawAudioQuality !== undefined && !AUDIO_QUALITY_VALUES.includes(String(rawAudioQuality))) {
      throw new Error('[m5-ipc] invalid audioQuality');
    }
    if (rawAudioFormat !== undefined && !AUDIO_FORMAT_VALUES.includes(String(rawAudioFormat))) {
      throw new Error('[m5-ipc] invalid audioFormat');
    }
    if (deps.txtImport === undefined) return txtUnavailableEnqueue();
    // T5: the batch pre-check runs inside the service (the renderer never sees
    // these URLs, D-129), so the cancellation and the progress plumbing are
    // handed THROUGH the service into `precheckBatch`.
    const controller = registerPrecheck(operationId);
    try {
      return await deps.txtImport.enqueue({
        importId,
        kind: rawKind === 'audio' ? 'audio' : 'video',
        ...(rawQuality === undefined ? {} : { quality: rawQuality as VideoQualityChoice }),
        ...(rawAudioQuality === undefined ? {} : { audioQuality: rawAudioQuality as AudioQualityChoice }),
        ...(rawAudioFormat === undefined ? {} : { audioFormat: rawAudioFormat as AudioFormatChoice }),
        precheckSignal: controller.signal,
        onPrecheckProgress: trackBatchProgress(operationId, controller),
      });
    } finally {
      finishPrecheck(operationId, controller);
    }
  });
}
