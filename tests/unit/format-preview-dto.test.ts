/** T01 / T16 · whitelist projection, sanitisation, counts, recommendation, ceiling. */
import { describe, it, expect } from 'vitest';
import type { MediaFormat, MediaInfo } from '@ytvdlt/shared';
import {
  MAX_FORMAT_PREVIEW_ROWS, FORMAT_ID_RE, countFormatGroups, projectFormatPreview,
  sanitizeFormatText, toFormatPreviewRows,
} from '@ytvdlt/core';

const fmt = (format_id: string, extra: Partial<MediaFormat> = {}): MediaFormat => ({
  format_id, ext: 'mp4', width: 1920, height: 1080, vcodec: 'h264', acodec: 'none',
  filesize: null, filesize_approx: null, tbr: null, fps: null, format_note: null,
  url: `https://cdn.example.org/signed/${format_id}?sig=SUPERSECRET&expire=999`,
  ...extra,
});

const media = (formats: MediaFormat[], extra: Partial<MediaInfo> = {}): MediaInfo => ({
  id: 'x', title: 'Fixture Video', uploader: 'Fixture Channel', uploader_id: null,
  duration: 212, thumbnail: 'https://cdn.example.org/thumb?sig=SUPERSECRET',
  webpage_url: 'https://example.org/watch?v=abc&token=SUPERSECRET',
  extractor_key: 'youtube', description: null, upload_date: null, ext: 'mp4',
  formats, subtitles: {}, automatic_captions: {}, chapters: null, _type: 'video',
  ...extra,
});

describe('format-preview projection · whitelist', () => {
  it('copies ONLY the whitelisted display fields and never url', () => {
    const input = media([fmt('137', { tbr: 800, fps: 30, filesize: 1024, format_note: '1080p' })]);
    const dto = projectFormatPreview({ previewId: 'ticket-1', media: input, expiresAtMs: 1_400_000 });
    expect(dto.formats).toEqual([{
      formatId: '137', ext: 'mp4', width: 1920, height: 1080, vcodec: 'h264', acodec: 'none',
      filesize: 1024, filesizeApprox: null, tbr: 800, fps: 30, note: '1080p',
    }]);
    const serialised = JSON.stringify(dto);
    for (const secret of ['SUPERSECRET', 'cdn.example.org', 'webpage_url', 'thumbnail', 'http_headers', '"url"']) {
      expect(serialised).not.toContain(secret);
    }
    expect(dto.expiresAt).toBe(new Date(1_400_000).toISOString());
    expect(dto.empty).toBe(false);
    expect(dto.truncated).toBe(false);
  });

  it('sanitises control characters, bidi overrides and caps length', () => {
    expect(sanitizeFormatText('a\u202eb\u2066c\u0007d', 120)).toBe('a b c d');
    expect(sanitizeFormatText('x'.repeat(500), 120)).toHaveLength(120);
    expect(sanitizeFormatText('   \u202e  ', 120)).toBeNull();
    const dto = projectFormatPreview({
      previewId: 'ticket-1',
      media: media([fmt('137', { format_note: 'bad\u202e\u0007note\u200b' })], {
        title: 'Video\u202e\u0000 Title',
        uploader: 'A\u0007B',
      }),
      expiresAtMs: 1,
    });
    expect(dto.media.title).toBe('Video Title');
    expect(dto.media.uploader).toBe('A B');
    expect(dto.formats[0].note).toBe('bad note\u200b');
  });

  it('skips malformed rows without throwing', () => {
    const { rows } = toFormatPreviewRows([
      null as unknown as MediaFormat,
      {} as MediaFormat,
      fmt('bad id!'),
      fmt('../../etc/passwd'),
      fmt('a'.repeat(65)),
      fmt('137', { width: -3, tbr: Number.NaN, filesize: -1 }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].formatId).toBe('137');
    expect(rows[0].width).toBeNull();
    expect(rows[0].tbr).toBeNull();
    expect(rows[0].filesize).toBeNull();
    expect(FORMAT_ID_RE.test('137+251')).toBe(false);
  });

  it('caps the row count at the ceiling and marks truncated', () => {
    const many = Array.from({ length: MAX_FORMAT_PREVIEW_ROWS + 12 }, (_, i) => fmt(`f${i}`));
    const { rows, truncated } = toFormatPreviewRows(many);
    expect(rows).toHaveLength(MAX_FORMAT_PREVIEW_ROWS);
    expect(truncated).toBe(true);
    const dto = projectFormatPreview({ previewId: 'ticket-1', media: media(many), expiresAtMs: 1 });
    expect(dto.formats).toHaveLength(MAX_FORMAT_PREVIEW_ROWS);
    expect(dto.truncated).toBe(true);
  });
});

describe('format-preview projection · counts and recommendations', () => {
  const input = media([
    fmt('137', { vcodec: 'h264', acodec: 'none', tbr: 800 }),
    fmt('248', { vcodec: 'vp9', acodec: 'none', tbr: 1200 }),
    fmt('251', { vcodec: 'none', acodec: 'opus', tbr: 128 }),
    fmt('250', { vcodec: 'none', acodec: 'opus', tbr: 64 }),
    fmt('22', { vcodec: 'h264', acodec: 'aac', tbr: 500 }),
    fmt('empty', { vcodec: 'none', acodec: 'none' }),
  ]);

  it('counts the three groups with the same codec predicate as classifyFormats', () => {
    const dto = projectFormatPreview({ previewId: 'ticket-1', media: input, expiresAtMs: 1 });
    expect(dto.counts).toEqual({ videoOnly: 2, audioOnly: 2, merged: 1 });
    expect(countFormatGroups(dto.formats)).toEqual(dto.counts);
  });

  it('recommends the highest-tbr video and audio, both present in the projected rows', () => {
    const dto = projectFormatPreview({ previewId: 'ticket-1', media: input, expiresAtMs: 1 });
    expect(dto.recommended).toEqual({ videoFormatId: '248', audioFormatId: '251' });
    const ids = dto.formats.map((row) => row.formatId);
    expect(ids).toContain(dto.recommended.videoFormatId);
    expect(ids).toContain(dto.recommended.audioFormatId);
  });

  it('reports empty formats as an empty DTO (not an error)', () => {
    const dto = projectFormatPreview({ previewId: 'ticket-1', media: media([]), expiresAtMs: 1 });
    expect(dto.empty).toBe(true);
    expect(dto.formats).toEqual([]);
    expect(dto.recommended).toEqual({ videoFormatId: null, audioFormatId: null });
  });
});
