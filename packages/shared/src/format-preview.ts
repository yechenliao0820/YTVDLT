/**
 * Format preview contract (Task 3, append-only).
 *
 * `request.ts` is byte-frozen (D-50) and this preview has nothing to do with a
 * download request. Everything here is a WHITELIST projection of
 * `MediaInfo.formats`:
 *
 *   - no `MediaFormat.url` (signed, credential-bearing CDN link),
 *   - no `webpage_url` / `thumbnail` / `http_headers` / raw yt-dlp JSON,
 *   - no path, no cookie, no proxy, no argv token.
 *
 * `previewId` is the only handle the renderer receives to the main-process
 * `MediaInfo`; the main process owns the cache, validates every selected id
 * against the consumed probe and assembles the five-domain `FormatDomain`.
 * The renderer NEVER concatenates a `-f` expression or names an arbitrary
 * yt-dlp format selector.
 */
import type { MediaInfo } from './media.js';

/** One display row; fields are a strict subset of `MediaFormat` (no `url`). */
export interface FormatPreviewRow {
  readonly formatId: string;
  readonly ext: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly vcodec: string;
  readonly acodec: string;
  readonly filesize: number | null;
  readonly filesizeApprox: number | null;
  readonly tbr: number | null;
  readonly fps: number | null;
  /** Sanitised, length-capped `format_note`; site-supplied text, never markup. */
  readonly note: string | null;
}

/** Media header for the preview panel — no URL, no cover, no description. */
export interface FormatPreviewMedia {
  readonly title: string;
  readonly uploader: string | null;
  readonly durationSec: number | null;
  readonly extractorKey: string;
}

/**
 * What `FORMAT_PREVIEW` answers on success.
 *
 * `empty: true` is a SUCCESS ("the engine really returned no formats"), not a
 * probe failure. `truncated: true` means the row ceiling was hit.
 */
export interface FormatPreviewDto {
  readonly previewId: string;
  readonly media: FormatPreviewMedia;
  readonly formats: readonly FormatPreviewRow[];
  readonly counts: {
    readonly videoOnly: number;
    readonly audioOnly: number;
    readonly merged: number;
  };
  readonly recommended: {
    readonly videoFormatId: string | null;
    readonly audioFormatId: string | null;
  };
  readonly empty: boolean;
  /** True when the projection dropped rows past the ceiling (FMT-16). */
  readonly truncated: boolean;
  /** ISO instant after which this id is refused. Display-only, not a credential. */
  readonly expiresAt: string;
}

/** Stable failure buckets — the renderer owns the sentence (same rule as D-109). */
export type FormatPreviewFailureCode =
  | 'PREVIEW_UNAVAILABLE'
  | 'PREVIEW_INVALID_URL'
  | 'PREVIEW_FAILED'
  | 'PREVIEW_EXPIRED'
  | 'PREVIEW_CONSUMED'
  | 'PREVIEW_URL_MISMATCH'
  | 'PREVIEW_UNKNOWN';

export type FormatPreviewResult =
  | { readonly ok: true; readonly preview: FormatPreviewDto }
  | {
    readonly ok: false;
    readonly code: FormatPreviewFailureCode;
    /** Locale-neutral fallback; the UI normally maps `code` instead. */
    readonly message: string;
  };

/** `FORMAT_PREVIEW_CANCEL` answer. Cancelling an unknown id is not an error. */
export interface FormatPreviewCancelResult {
  readonly ok: boolean;
  readonly canceled: boolean;
}

/**
 * Main-process-only result of `consume()` — NOT an IPC payload.
 * Carries the full `MediaInfo` (signed URLs included) so the enqueue path can
 * validate the selection and skip the queue's second probe.
 */
export interface FormatPreviewConsumption {
  readonly media: MediaInfo;
  readonly profileId: string | null;
}

export type FormatPreviewConsumeResult =
  | { readonly ok: true; readonly consumption: FormatPreviewConsumption }
  | { readonly ok: false; readonly code: FormatPreviewFailureCode };

/**
 * Structured selection sent by the renderer. Flat keys on `DOWNLOAD_START`:
 * `validateM5Payload` only checks top-level keys, so a nested object would
 * smuggle unvalidated fields past it. No raw format expression is accepted.
 */
export interface FormatChoiceInput {
  /** A video-only or merged format id, or null when only audio was picked. */
  readonly videoFormatId: string | null;
  /** One to four distinct audio-only format ids, validated as a set. */
  readonly audioFormatIds: readonly string[];
}

/** Stable refusal codes from `DOWNLOAD_START` for format-related failures. */
export type FormatSelectionRefusalCode =
  | 'FORMAT_PREVIEW_REQUIRED'
  | 'FORMAT_SELECTION_INVALID'
  | 'FORMAT_PREVIEW_ACCOUNT_CHANGED'
  | 'FORMAT_COMBO_UNSUPPORTED'
  | 'FORMAT_PREVIEW_UNAVAILABLE';
