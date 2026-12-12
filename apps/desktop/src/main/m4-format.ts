/**
 * M4 format-choice folding — moved out of `m4-host.ts` (P6 拆分, D-302).
 *
 * `applyFormatChoice()` folds the renderer's per-download choice over the
 * config format defaults; `SingleEnqueueInput` moved with it (it is this
 * function's input contract and references only `@ytvdlt/shared` types).
 * `m4-host.ts` re-exports both so its old public surface is preserved.
 */
import type { DownloadKind, FormatDomain, MediaInfo, SubtitleDomain } from '@ytvdlt/shared';

/**
 * D-83: a single download now carries the user's choice.
 *
 * Until 0.1.6 `kind` was written into the `TaskRecord` and then ignored by
 * `buildDownloadRequest()`, so "音频" produced a video file, and no field
 * existed for a resolution preset at all — every task used the config default.
 */
export interface SingleEnqueueInput {
  readonly url: string;
  readonly kind: DownloadKind;
  readonly quality?: FormatDomain['quality'];
  readonly audioQuality?: FormatDomain['audioQuality'];
  readonly audioFormat?: 'auto' | 'mp3' | 'm4a';
  /**
   * Stage 3: the subtitle domain patch produced by `mergeSubtitleChoice()`.
   *
   * Already validated against a consumed preview — this layer only merges it
   * over the config defaults; it never re-derives availability and never writes
   * a global setting.
   */
  readonly subtitlePatch?: Partial<SubtitleDomain>;
  /**
   * Stage 3: `MediaInfo` obtained from a consumed preview ticket.
   *
   * Prefilling `TaskRecord.mediaInfo` is the ONLY thing that makes `TaskQueue`
   * skip its own probe (`task-queue.ts`: `if (record.mediaInfo === null)`).
   */
  readonly mediaInfo?: MediaInfo;
  /**
   * D-348: the account the consumed preview was probed under (`null` =
   * anonymous). The intake reuses `mediaInfo` only when it matches the binding
   * it resolves for this URL.
   */
  readonly mediaInfoProfileId?: string | null;
}

/**
 * D-83: fold the renderer's choice into the format domain.
 *
 * Two rules that are easy to get wrong:
 *  - `kind: 'audio'` MUST set `extractAudio`: `buildDownloadRequest()` never
 *    derives it from `kind`, which is exactly why 0.1.6's "音频" produced a
 *    video file — the flag stayed `false` and `-x` was never emitted.
 *  - an explicit preset must clear `formatId` / `sortingFields`, otherwise the
 *    P3 priority chain (explicit id > preset) silently ignores the dropdown.
 */
export function applyFormatChoice(
  base: Partial<FormatDomain> | undefined,
  input: SingleEnqueueInput,
): Partial<FormatDomain> {
  const format: Partial<FormatDomain> = { ...base };
  if (input.kind === 'audio') {
    format.extractAudio = true;
    format.audioFormat = input.audioFormat === 'mp3' || input.audioFormat === 'm4a'
      ? input.audioFormat
      : null;
    if (input.audioQuality !== undefined) format.audioQuality = input.audioQuality;
    // A video resolution preset means nothing for an audio task.
    format.quality = 'best';
    format.formatId = null;
    format.sortingFields = null;
    return format;
  }
  format.extractAudio = false;
  format.audioFormat = null;
  if (input.quality !== undefined) {
    format.quality = input.quality;
    format.formatId = null;
    format.sortingFields = null;
  }
  return format;
}
