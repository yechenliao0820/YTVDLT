/**
 * Pure whitelist projection for live format previews (Task 3).
 *
 * The renderer may ONLY see the fields listed in `FormatPreviewRow`. In
 * particular `MediaFormat.url` (a signed, credential-bearing CDN link) is never
 * copied, and site-controlled text is sanitised before display. No `node:*` or
 * Electron import — `check-layering` must stay clean.
 */
import type {
  FormatPreviewDto, FormatPreviewMedia, FormatPreviewRow, MediaFormat, MediaInfo,
} from '@ytvdlt/shared';
import { recommendFormat } from '../format-selector/format-selector.js';

/** Row ceiling: keeps IPC payloads and the picker DOM bounded (FMT-16). */
export const MAX_FORMAT_PREVIEW_ROWS = 300;
export const MAX_FORMAT_NOTE_CHARS = 120;
export const MAX_FORMAT_TITLE_CHARS = 300;
export const MAX_FORMAT_UPLOADER_CHARS = 120;
export const MAX_FORMAT_ID_CHARS = 64;
/** The only character class allowed in a format id (also enforced on submit). */
export const FORMAT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

/** Strip C0/C1 controls and bidi override characters; cap length. */
export function sanitizeFormatText(raw: unknown, maxChars: number): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === '') return null;
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned;
}

function saneNumber(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

function saneText(raw: unknown, maxChars: number, fallback: string): string {
  return sanitizeFormatText(raw, maxChars) ?? fallback;
}

/**
 * Project `MediaInfo.formats` into bounded, URL-free display rows.
 * Malformed entries are skipped rather than throwing (the mapper never throws
 * either), and rows past the ceiling are dropped with `truncated: true`.
 */
export function toFormatPreviewRows(
  formats: readonly MediaFormat[],
): { readonly rows: FormatPreviewRow[]; readonly truncated: boolean } {
  const rows: FormatPreviewRow[] = [];
  if (!Array.isArray(formats)) return { rows, truncated: false };
  let truncated = false;
  for (const item of formats) {
    if (item === null || item === undefined || typeof item !== 'object') continue;
    const formatId = typeof item.format_id === 'string' && FORMAT_ID_RE.test(item.format_id)
      ? item.format_id : null;
    if (formatId === null) continue;
    if (rows.length >= MAX_FORMAT_PREVIEW_ROWS) {
      truncated = true;
      continue;
    }
    rows.push({
      formatId,
      ext: saneText(item.ext, 16, ''),
      width: saneNumber(item.width),
      height: saneNumber(item.height),
      vcodec: saneText(item.vcodec, 64, 'none'),
      acodec: saneText(item.acodec, 64, 'none'),
      filesize: saneNumber(item.filesize),
      filesizeApprox: saneNumber(item.filesize_approx),
      tbr: saneNumber(item.tbr),
      fps: saneNumber(item.fps),
      note: sanitizeFormatText(item.format_note, MAX_FORMAT_NOTE_CHARS),
    });
  }
  return { rows, truncated };
}

/** Same codec-presence predicate as `classifyFormats` (video-only/audio-only/merged). */
export function countFormatGroups(
  rows: readonly FormatPreviewRow[],
): { readonly videoOnly: number; readonly audioOnly: number; readonly merged: number } {
  let videoOnly = 0;
  let audioOnly = 0;
  let merged = 0;
  for (const row of rows) {
    const hasVideo = row.vcodec !== 'none';
    const hasAudio = row.acodec !== 'none';
    if (hasVideo && hasAudio) merged += 1;
    else if (hasVideo) videoOnly += 1;
    else if (hasAudio) audioOnly += 1;
  }
  return { videoOnly, audioOnly, merged };
}

export interface FormatPreviewProjectionInput {
  readonly previewId: string;
  readonly media: MediaInfo;
  readonly expiresAtMs: number;
}

/** Build the complete renderer-facing DTO from a main-process `MediaInfo`. */
export function projectFormatPreview(input: FormatPreviewProjectionInput): FormatPreviewDto {
  const { rows, truncated } = toFormatPreviewRows(input.media.formats ?? []);
  const media: FormatPreviewMedia = {
    title: sanitizeFormatText(input.media.title, MAX_FORMAT_TITLE_CHARS) ?? '',
    uploader: sanitizeFormatText(input.media.uploader, MAX_FORMAT_UPLOADER_CHARS),
    durationSec: saneNumber(input.media.duration),
    extractorKey: saneText(input.media.extractor_key, 40, ''),
  };
  const videoOnly = rows.filter((row) => row.vcodec !== 'none' && row.acodec === 'none');
  const audioOnly = rows.filter((row) => row.vcodec === 'none' && row.acodec !== 'none');
  const merged = rows.filter((row) => row.vcodec !== 'none' && row.acodec !== 'none');
  // Recommend from the SAME projected rows the UI renders, never from the
  // untruncated source (otherwise the highlighted id could be absent).
  const ranked = <T extends Pick<FormatPreviewRow, 'formatId' | 'tbr'>>(group: readonly T[]) =>
    recommendFormat(group.map((row) => ({ format_id: row.formatId, tbr: row.tbr })));
  return {
    previewId: input.previewId,
    media,
    formats: rows,
    counts: countFormatGroups(rows),
    recommended: {
      videoFormatId: (ranked(videoOnly) ?? ranked(merged))?.format_id ?? null,
      audioFormatId: ranked(audioOnly)?.format_id ?? null,
    },
    empty: rows.length === 0,
    truncated,
    expiresAt: new Date(input.expiresAtMs).toISOString(),
  };
}
