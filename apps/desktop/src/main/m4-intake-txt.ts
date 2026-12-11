/**
 * M4 TXT batch intake — moved out of `m4-host.ts` (P6 拆分, D-303).
 *
 * `enqueueTxtBatch` is the TXT batch import flow. Deliberately does NOT touch
 * the single intake: the single download path stays byte-for-byte as it was,
 * so this feature cannot regress a normal download. Every batch member is
 * built with the SAME ingredients (`readDefaults` → `applyFormatChoice` →
 * `buildDownloadRequest` → `resolveTempDirFor`) and then handed to the
 * existing `TaskQueue.enqueueBatch()`, which parks them in the shared FIFO so
 * the concurrency limit, per-task progress, cancel, retry and persistence all
 * come from the queue itself.
 *
 * It consumes the shared read-only `M4IntakeContext` (defined in m4-host.ts)
 * exactly like the single/playlist intakes — including `nextSharedSeq`, the
 * per-host sequence the single path shares so ids stay globally unique.
 */
import type { DownloadRequest, TaskRecord } from '@ytvdlt/shared';
import { buildDownloadRequest } from '@ytvdlt/core';
import { dirUnresolvableCode, dirUnresolvableReason, type M4Defaults } from './m4-defaults.js';
import { applyFormatChoice, type SingleEnqueueInput } from './m4-format.js';
import { resolveTempDirFor } from './m4-paths.js';
import { authRefusalReason, resolveBindingFor } from './auth/auth-refusal.js';
import type { M4IntakeContext } from './m4-host.js';
import type { TxtBatchRequest, TxtBatchResult, TxtBatchFailure } from './txt-import-service.js';

export function createTxtIntake(
  ctx: M4IntakeContext,
): (input: TxtBatchRequest) => Promise<TxtBatchResult> {
  return async function enqueueTxtBatch(input: TxtBatchRequest): Promise<TxtBatchResult> {
    const failures: TxtBatchFailure[] = [];
    // D-254: same whole-batch refusal as the playlist path — the private root
    // is shared by every member, so all URLs get the tagged reason (code +
    // Chinese message) and nothing is enqueued.
    let defaults: M4Defaults;
    try {
      defaults = ctx.readDefaults();
    } catch (error) {
      // D-279: private root OR ordinary root — same whole-batch refusal.
      const code = dirUnresolvableCode(error);
      if (code === null) throw error;
      return {
        enqueued: 0, taskIds: [],
        failures: input.urls.map((url) => ({ url, reason: dirUnresolvableReason(error as Error, code) })),
      };
    }
    const choice: SingleEnqueueInput = {
      url: input.urls[0] ?? '',
      kind: input.kind,
      ...(input.quality === undefined ? {} : { quality: input.quality }),
      ...(input.audioQuality === undefined ? {} : { audioQuality: input.audioQuality }),
      ...(input.audioFormat === undefined ? {} : { audioFormat: input.audioFormat }),
    };
    // One resolved format/subtitle/paths/network/advanced set for the batch,
    // exactly the values a single download would have received.
    const format = applyFormatChoice(defaults.format, choice);
    const now = ctx.nowIso();
    const records: TaskRecord[] = [];
    for (const url of input.urls) {
      try {
        // D-303: `++singleSeq` became `ctx.nextSharedSeq()` — the same shared
        // per-host sequence, keeping ids globally unique across single + TXT.
        const taskId = `txt-${now.replace(/[^0-9]/g, '')}-${ctx.nextSharedSeq()}`;
        const base = buildDownloadRequest({
          taskId: 'txt-template',
          url,
          kind: input.kind,
          defaults: { ...defaults, format },
        });
        // D-118: one temp dir PER TASK, or two downloads collide on `.part`.
        const request: DownloadRequest = {
          ...base,
          taskId,
          url,
          paths: {
            ...base.paths,
            tempDir: resolveTempDirFor(
              { ...base, taskId, url }, taskId, ctx.expandPath, ctx.internalWorkDir,
            ),
          },
        };
        // A2 (D-343): resolve before the record exists; a refusal lands in the
        // per-URL failure list instead of enqueuing an anonymous task.
        const binding = await resolveBindingFor(ctx.resolveAuth, url);
        records.push({
          id: taskId,
          url,
          kind: input.kind,
          state: 'Idle',
          createdAt: now,
          updatedAt: now,
          mediaInfo: null,
          request,
          artifacts: [],
          lastPercent: null,
          error: null,
          privateMode: base.paths.privateMode,
          postprocessed: false,
          // A2 (D-343): one resolution per URL, before the record exists.
          ...(binding === null ? {} : { auth: { ...binding, boundAt: now } }),
        });
      } catch (error) {
        failures.push({ url, reason: authRefusalReason(error) });
      }
    }

    let ids: readonly string[] = [];
    let batchReason = '';
    try {
      ids = await ctx.queue.enqueueBatch(records);
    } catch (error) {
      // `enqueueBatch` awaits `enqueue()` one record at a time, so a throw
      // halfway through leaves the earlier records live. Ask the queue which
      // ids really exist instead of reporting either "0" or "all N".
      batchReason = error instanceof Error ? error.message : String(error);
      ids = records
        .filter((candidate) => ctx.queue.get(candidate.id) !== undefined)
        .map((candidate) => candidate.id);
    }
    const idSet = new Set(ids);
    for (const candidate of records) {
      if (!idSet.has(candidate.id)) {
        failures.push({ url: candidate.url, reason: batchReason || 'ENQUEUE_FAILED' });
      }
    }
    return { enqueued: ids.length, taskIds: ids, failures };
  };
}
