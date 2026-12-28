/**
 * M4 format-choice folding — moved out of `m4-host.ts` (P6 拆分, D-302).
 * `applyFormatChoice()` folds the renderer's per-download choice over config
 * defaults; `m4-host.ts` re-exports both so its old public surface is preserved.
 */
import type { DownloadKind, FormatChoiceInput, FormatDomain, MediaInfo, SubtitleDomain } from '@ytvdlt/shared';

/** D-83: a single download now carries the user's choice. */
export interface SingleEnqueueInput {
  readonly url: string;
  readonly kind: DownloadKind;
  readonly quality?: FormatDomain['quality'];
  readonly audioQuality?: FormatDomain['audioQuality'];
  readonly audioFormat?: 'auto' | 'mp3' | 'm4a';
  /** Stage 3: subtitle patch from `mergeSubtitleChoice()`, merged over config defaults. */
  readonly subtitlePatch?: Partial<SubtitleDomain>;
  /** Stage 3: prefilled `TaskRecord.mediaInfo` makes `TaskQueue` skip its own probe. */
  readonly mediaInfo?: MediaInfo;
  /** D-348: account the consumed preview was probed under (`null` = anonymous). */
  readonly mediaInfoProfileId?: string | null;
  /** Task 3: validated structured choice + `selectFormats()` patch; main-process only. */
  readonly formatChoice?: FormatChoiceInput;
  readonly formatPatch?: Partial<FormatDomain>;
}

/**
 * D-83: fold the renderer's choice into the format domain.
 * `kind: 'audio'` MUST set `extractAudio`; an explicit preset must clear
 * `formatId` / `sortingFields` so P3 does not silently ignore the dropdown.
 */
export function applyFormatChoice(
  base: Partial<FormatDomain> | undefined,
  input: SingleEnqueueInput,
): Partial<FormatDomain> {
  const format: Partial<FormatDomain> = { ...base };
  // Task 3: an explicit validated format choice wins over every preset branch.
  if (input.formatPatch !== undefined) {
    const patched: Partial<FormatDomain> = { ...format, ...input.formatPatch };
    // A video choice never transcodes audio (same rule as the branches below),
    // so an `audioFormat` carried by an audio-mode payload must not survive a
    // video patch (`--audio-format` without `-x` is at best noise).
    if (patched.extractAudio !== true
      || (patched.audioFormat !== 'mp3' && patched.audioFormat !== 'm4a')) {
      patched.audioFormat = null;
    }
    return patched;
  }
  if (input.kind === 'audio') {
    format.extractAudio = true;
    format.audioFormat = input.audioFormat === 'mp3' || input.audioFormat === 'm4a'
      ? input.audioFormat
      : null;
    if (input.audioQuality !== undefined) format.audioQuality = input.audioQuality;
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
