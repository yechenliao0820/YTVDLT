/**
 * M4 single-video intake — moved out of `m4-host.ts` (P6 拆分, D-303).
 *
 * `enqueueSingle` is the D-69 real single-video entry backing the
 * `DOWNLOAD_START` IPC channel. It consumes the shared read-only
 * `M4IntakeContext` (defined in m4-host.ts): `readDefaults` is the ONE config
 * reader (fresh per submission), `nowIso` the host clock, `expandPath` /
 * `internalWorkDir` the injected path options, `nextSharedSeq` the per-host
 * single/TXT id sequence (the pre-existing closure counter — one accessor
 * instead of two modules minting ids), and `queue` the shared FIFO.
 *
 * The flow is byte-identical to the pre-split code: readDefaults → subtitle
 * patch → applyFormatChoice → buildDownloadRequest → per-task temp dir →
 * TaskRecord → `queue.enqueue()`.
 */
import type { DownloadRequest, SubtitleDomain, TaskRecord } from '@ytvdlt/shared';
import { buildDownloadRequest } from '@ytvdlt/core';
import { applyFormatChoice, type SingleEnqueueInput } from './m4-format.js';
import { resolveTempDirFor } from './m4-paths.js';
import { resolveBindingFor } from './auth/auth-refusal.js';
import type { M4IntakeContext } from './m4-host.js';

export function createSingleIntake(
  ctx: M4IntakeContext,
): (input: SingleEnqueueInput) => Promise<readonly string[]> {
  return async function enqueueSingle(
    input: SingleEnqueueInput,
  ): Promise<readonly string[]> {
    const defaults = ctx.readDefaults();
    // Stage 3: the per-task subtitle choice is a PATCH over the config defaults.
    // It is applied here (not written back to ConfigStore) so two concurrent
    // downloads cannot see each other's language choice.
    const subtitle: Partial<SubtitleDomain> = input.subtitlePatch === undefined
      ? defaults.subtitle
      : { ...defaults.subtitle, ...input.subtitlePatch };
    const base = buildDownloadRequest({
      taskId: 'single-template',
      url: input.url,
      kind: input.kind,
      defaults: { ...defaults, format: applyFormatChoice(defaults.format, input), subtitle },
    });
    const now = ctx.nowIso();
    // A2 (D-343): the credential binding is resolved ONCE, here — before the
    // record exists. The run never resolves again, so the pre-check's account
    // and the download's account cannot diverge.
    const binding = await resolveBindingFor(ctx.resolveAuth, input.url);
    // D-348: a preview probed under one account must never become another
    // account's (or an anonymous task's) media info. On a mismatch the queue
    // simply probes again, under its own lease.
    const reusePreview = input.mediaInfo !== undefined
      && (input.mediaInfoProfileId ?? null) === (binding === null ? null : binding.profileId);
    // D-303: `++singleSeq` became `ctx.nextSharedSeq()` — the same shared
    // per-host sequence, pre-incremented, one accessor for single + TXT.
    const taskId = `single-${now.replace(/[^0-9]/g, '')}-${ctx.nextSharedSeq()}`;
    // D-118: one resolved temp dir per task, shared by `-P temp:`, the child's
    // cwd/TEMP and the artefact manifest.
    const request: DownloadRequest = {
      ...base,
      taskId,
      url: input.url,
      paths: {
        ...base.paths,
        tempDir: resolveTempDirFor(
          { ...base, taskId, url: input.url }, taskId, ctx.expandPath, ctx.internalWorkDir,
        ),
      },
    };
    const record: TaskRecord = {
      id: taskId,
      url: input.url,
      kind: input.kind,
      state: 'Idle',
      createdAt: now,
      updatedAt: now,
      // Stage 3: a consumed preview fills this and the queue skips its probe.
      mediaInfo: reusePreview ? (input.mediaInfo ?? null) : null,
      request,
      artifacts: [],
      lastPercent: null,
      error: null,
      privateMode: base.paths.privateMode,
      postprocessed: false,
      // Stable, non-sensitive ids only — no path, no cookie value.
      ...(binding === null ? {} : { auth: { ...binding, boundAt: now } }),
    };
    await ctx.queue.enqueue(record);
    return [taskId];
  };
}
