/**
 * Format-selection validation + main-process assembly (Task 3).
 *
 * The renderer sends THREE flat, structured fields — `formatPreviewId`,
 * `videoFormatId`, `audioFormatIds`. It NEVER sends a `-f` expression. This
 * module is the hard gate: it checks character class, length, membership in the
 * consumed probe, group compatibility and the engine's combination rules, then
 * delegates to the existing pure `selectFormats()` to produce the five-domain
 * `FormatDomain`. No I/O, no Electron, no `node:*`.
 */
import type {
  DownloadKind, FormatChoiceInput, FormatDomain, FormatSelectionRefusalCode, MediaInfo,
} from '@ytvdlt/shared';
import { FORMAT_DEFAULTS, FORMAT_ID_RE, classifyFormats, selectFormats } from '@ytvdlt/core';

/** Upper bound on audio-only streams in one selection (bounded argv + UI). */
export const MAX_AUDIO_FORMATS = 4;

export interface FormatPayloadFields {
  readonly hasFormatChoice: boolean;
  readonly formatPreviewId: string | null;
  /** Throws on a malformed id — a protocol error, same as invalid quality enums. */
  readonly choice: FormatChoiceInput | null;
}

/**
 * Read the three flat DOWNLOAD_START format keys. Shape errors throw so the
 * gateway returns a protocol error; business refusals are returned as codes by
 * `validateFormatSelection()` AFTER the ticket is consumed.
 */
export function readFormatPayload(record: Record<string, unknown>): FormatPayloadFields {
  const rawPreviewId = record['formatPreviewId'];
  const rawVideoId = record['videoFormatId'];
  const rawAudioIds = record['audioFormatIds'];
  const hasChoice = rawVideoId !== undefined || rawAudioIds !== undefined;
  if (!hasChoice && rawPreviewId === undefined) {
    return { hasFormatChoice: false, formatPreviewId: null, choice: null };
  }
  if (rawPreviewId !== undefined && (typeof rawPreviewId !== 'string' || rawPreviewId.length === 0)) {
    throw new Error('[m5-ipc] invalid formatPreviewId');
  }
  const formatPreviewId = typeof rawPreviewId === 'string' ? rawPreviewId : null;
  if (!hasChoice) return { hasFormatChoice: false, formatPreviewId, choice: null };

  let videoFormatId: string | null = null;
  if (rawVideoId !== undefined && rawVideoId !== null) {
    if (typeof rawVideoId !== 'string' || !FORMAT_ID_RE.test(rawVideoId)) {
      throw new Error('[m5-ipc] invalid videoFormatId');
    }
    videoFormatId = rawVideoId;
  }
  let audioFormatIds: string[] = [];
  if (rawAudioIds !== undefined) {
    if (!Array.isArray(rawAudioIds) || rawAudioIds.length > MAX_AUDIO_FORMATS) {
      throw new Error('[m5-ipc] invalid audioFormatIds');
    }
    const seen = new Set<string>();
    for (const id of rawAudioIds) {
      if (typeof id !== 'string' || !FORMAT_ID_RE.test(id) || seen.has(id)) {
        throw new Error('[m5-ipc] invalid audioFormatIds');
      }
      seen.add(id);
    }
    audioFormatIds = [...rawAudioIds];
  }
  if (videoFormatId === null && audioFormatIds.length === 0) {
    throw new Error('[m5-ipc] empty format choice');
  }
  // A missing ticket is a BUSINESS refusal (FORMAT_PREVIEW_REQUIRED), so keep
  // the structured choice and let the handler answer in the stable shape.
  return { hasFormatChoice: true, formatPreviewId, choice: { videoFormatId, audioFormatIds } };
}

export type FormatSelectionValidation =
  | {
    readonly ok: true;
    readonly choice: FormatChoiceInput;
    /** Derived from the selection, not from the renderer's mode toggle (D4). */
    readonly kind: DownloadKind;
    readonly formatPatch: FormatDomain;
  }
  | { readonly ok: false; readonly code: FormatSelectionRefusalCode };

export interface ValidateFormatSelectionInput {
  readonly choice: FormatChoiceInput;
  readonly media: MediaInfo;
  readonly audioFormat: 'auto' | 'mp3' | 'm4a' | undefined;
  /**
   * D-83 audio-quality preset from the queue payload. It only takes effect when
   * the choice also asks for mp3/m4a transcoding — otherwise the patch would
   * reset the user's bitrate dropdown to 'best' (and emit `-S abr~N` next to an
   * explicit `-f`, where it means nothing).
   */
  readonly audioQuality?: FormatDomain['audioQuality'] | undefined;
}

/** Validate membership and combination rules, then assemble via `selectFormats`. */
export function validateFormatSelection(
  input: ValidateFormatSelectionInput,
): FormatSelectionValidation {
  const { choice, media } = input;
  const groups = classifyFormats(media.formats ?? []);
  const videoIds = new Set(groups.videoOnly.map((item) => item.format_id));
  const mergedIds = new Set(groups.merged.map((item) => item.format_id));
  const audioIds = new Set(groups.audioOnly.map((item) => item.format_id));

  if (choice.videoFormatId !== null) {
    if (!videoIds.has(choice.videoFormatId) && !mergedIds.has(choice.videoFormatId)) {
      return { ok: false, code: 'FORMAT_SELECTION_INVALID' };
    }
    // A merged stream already carries both audio and video; it cannot be
    // combined with another video or audio stream.
    if (mergedIds.has(choice.videoFormatId) && choice.audioFormatIds.length > 0) {
      return { ok: false, code: 'FORMAT_SELECTION_INVALID' };
    }
  }
  for (const id of choice.audioFormatIds) {
    if (!audioIds.has(id) || id === choice.videoFormatId) {
      return { ok: false, code: 'FORMAT_SELECTION_INVALID' };
    }
  }
  // D6: multi-audio + transcode is unverified in the bundled yt-dlp — refuse
  // with a stable code rather than shipping a task that may fail downstream.
  if (choice.audioFormatIds.length >= 2
    && (input.audioFormat === 'mp3' || input.audioFormat === 'm4a')) {
    return { ok: false, code: 'FORMAT_COMBO_UNSUPPORTED' };
  }

  const kind: DownloadKind = choice.videoFormatId === null && choice.audioFormatIds.length > 0
    ? 'audio' : 'video';
  // An explicit format selection never transcodes a video (no `-x`): a raw
  // audio-mode `audioFormat` must not leak into a video patch. Only an
  // audio-derived selection keeps it, and only when the user asked for mp3/m4a.
  const transcode: 'mp3' | 'm4a' | null = kind === 'audio'
    && (input.audioFormat === 'mp3' || input.audioFormat === 'm4a') ? input.audioFormat : null;
  const current = FORMAT_DEFAULTS;
  const result = selectFormats(media, current, {
    videoFormatId: choice.videoFormatId,
    audioFormatIds: choice.audioFormatIds,
    quality: current.quality,
    videoCodecPref: current.videoCodecPref,
    audioQuality: transcode !== null && input.audioQuality !== undefined
      ? input.audioQuality : current.audioQuality,
    audioCodecPref: current.audioCodecPref,
    audioFormat: transcode,
    sortingFields: current.sortingFields,
  });
  // D7: unknown ids never reach `-f`; any warning means the selection was not
  // fully satisfiable, so refuse instead of downloading a different format.
  if (result.warnings.length > 0 || result.format.formatId === null) {
    return { ok: false, code: 'FORMAT_SELECTION_INVALID' };
  }
  return { ok: true, choice, kind, formatPatch: result.format };
}
