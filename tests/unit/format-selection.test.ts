/** T02 / T06 / T09 · structured format selection, membership and combination rules. */
import { describe, it, expect } from 'vitest';
import type { MediaFormat, MediaInfo } from '@ytvdlt/shared';
import { readFormatPayload, validateFormatSelection } from '../../apps/desktop/src/main/format-selection.js';

const fmt = (format_id: string, extra: Partial<MediaFormat> = {}): MediaFormat => ({
  format_id, ext: 'mp4', width: 1920, height: 1080, vcodec: 'none', acodec: 'none',
  filesize: null, filesize_approx: null, tbr: null, fps: null, format_note: null,
  ...extra,
});

const media: MediaInfo = {
  id: 'x', title: 'Fixture', uploader: null, uploader_id: null, duration: 10,
  thumbnail: null, webpage_url: 'https://example.org/watch?v=abc', extractor_key: 'youtube',
  description: null, upload_date: null, ext: 'mp4',
  formats: [
    fmt('137', { vcodec: 'h264', acodec: 'none', tbr: 800 }),
    fmt('248', { vcodec: 'vp9', acodec: 'none', tbr: 1200 }),
    fmt('251', { vcodec: 'none', acodec: 'opus', tbr: 128 }),
    fmt('250', { vcodec: 'none', acodec: 'opus', tbr: 64 }),
    fmt('249', { vcodec: 'none', acodec: 'opus', tbr: 48 }),
    fmt('22', { vcodec: 'h264', acodec: 'aac', tbr: 500 }),
  ],
  subtitles: {}, automatic_captions: {}, chapters: null, _type: 'video',
};

const validate = (
  videoFormatId: string | null,
  audioFormatIds: string[],
  audioFormat?: 'auto' | 'mp3' | 'm4a',
) => validateFormatSelection({ choice: { videoFormatId, audioFormatIds }, media, audioFormat });

describe('format selection · payload shape gate', () => {
  it('accepts flat structured keys only', () => {
    const parsed = readFormatPayload({
      formatPreviewId: '00000000-0000-4000-8000-000000000001',
      videoFormatId: '137',
      audioFormatIds: ['251'],
    });
    expect(parsed.hasFormatChoice).toBe(true);
    expect(parsed.choice).toEqual({ videoFormatId: '137', audioFormatIds: ['251'] });
  });

  it('returns no choice for the legacy default payload', () => {
    expect(readFormatPayload({ url: 'https://example.org/watch?v=abc', kind: 'video' }))
      .toEqual({ hasFormatChoice: false, formatPreviewId: null, choice: null });
  });

  it('flags a missing ticket for a business refusal and rejects malformed ids', () => {
    expect(readFormatPayload({ videoFormatId: '137' })).toEqual({
      hasFormatChoice: true, formatPreviewId: null,
      choice: { videoFormatId: '137', audioFormatIds: [] },
    });
    const ticket = { formatPreviewId: '00000000-0000-4000-8000-000000000001' };
    for (const bad of [
      { videoFormatId: '137+251' },
      { videoFormatId: '../../etc/passwd' },
      { videoFormatId: 'a'.repeat(65) },
      { audioFormatIds: ['251', '251'] },
      { audioFormatIds: ['251', '250', '249', '248', '22'] },
      { audioFormatIds: ['251;rm -rf /'] },
    ]) {
      expect(() => readFormatPayload({ ...ticket, ...bad })).toThrow(/invalid|empty/);
    }
    expect(() => readFormatPayload({ ...ticket, audioFormatIds: [] })).toThrow(/empty/);
  });
});

describe('format selection · six legal shapes', () => {
  it('merged stream alone -> -f 22, video, no -x', () => {
    const result = validate('22', []);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.kind).toBe('video');
    expect(result.formatPatch.formatId).toBe('22');
    expect(result.formatPatch.extractAudio).toBe(false);
    expect(result.formatPatch.audioMultistreams).toBe(false);
  });

  it('video-only + one audio -> -f 137+251, no -x', () => {
    const result = validate('137', ['251']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.kind).toBe('video');
    expect(result.formatPatch.formatId).toBe('137+251');
    expect(result.formatPatch.extractAudio).toBe(false);
    expect(result.formatPatch.audioMultistreams).toBe(false);
  });

  it('video-only + two audio -> -f 137+251+250 --audio-multistreams', () => {
    const result = validate('137', ['251', '250']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.formatPatch.formatId).toBe('137+251+250');
    expect(result.formatPatch.audioMultistreams).toBe(true);
    expect(result.formatPatch.extractAudio).toBe(false);
  });

  it('audio-only single -> -f 251 -x, kind derived as audio', () => {
    const result = validate(null, ['251'], 'mp3');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.kind).toBe('audio');
    expect(result.formatPatch.formatId).toBe('251');
    expect(result.formatPatch.extractAudio).toBe(true);
    expect(result.formatPatch.audioMultistreams).toBe(false);
    expect(result.formatPatch.audioFormat).toBe('mp3');
  });

  it('audio-only multiple -> -f 251+250 -x --audio-multistreams', () => {
    const result = validate(null, ['251', '250']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.kind).toBe('audio');
    expect(result.formatPatch.formatId).toBe('251+250');
    expect(result.formatPatch.extractAudio).toBe(true);
    expect(result.formatPatch.audioMultistreams).toBe(true);
  });
});

describe('format selection · hard refusal gates', () => {
  it('rejects unknown ids and wrong-group ids', () => {
    expect(validate('999', [])).toEqual({ ok: false, code: 'FORMAT_SELECTION_INVALID' });
    expect(validate('251', [])).toEqual({ ok: false, code: 'FORMAT_SELECTION_INVALID' });
    expect(validate('137', ['22'])).toEqual({ ok: false, code: 'FORMAT_SELECTION_INVALID' });
    expect(validate(null, ['137'])).toEqual({ ok: false, code: 'FORMAT_SELECTION_INVALID' });
  });

  it('rejects a merged stream combined with audio', () => {
    expect(validate('22', ['251'])).toEqual({ ok: false, code: 'FORMAT_SELECTION_INVALID' });
  });

  it('D6: rejects multiple audio streams combined with mp3/m4a transcoding', () => {
    expect(validate(null, ['251', '250'], 'mp3'))
      .toEqual({ ok: false, code: 'FORMAT_COMBO_UNSUPPORTED' });
    expect(validate('137', ['251', '250'], 'm4a'))
      .toEqual({ ok: false, code: 'FORMAT_COMBO_UNSUPPORTED' });
  });

  it('empty selection is refused (no legacy fallback when a ticket is present)', () => {
    expect(validate(null, [])).toEqual({ ok: false, code: 'FORMAT_SELECTION_INVALID' });
  });
});

describe('format selection · audio transcode preset (D-83 preservation)', () => {
  it('a video choice drops any audioFormat so no --audio-format leaks without -x', () => {
    const result = validateFormatSelection({
      choice: { videoFormatId: '137', audioFormatIds: ['251'] },
      media, audioFormat: 'mp3', audioQuality: '128',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.formatPatch.audioFormat).toBeNull();
    expect(result.formatPatch.audioQuality).toBe('best');

    const merged = validateFormatSelection({
      choice: { videoFormatId: '22', audioFormatIds: [] },
      media, audioFormat: 'mp3', audioQuality: '64',
    });
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.formatPatch.audioFormat).toBeNull();
    expect(merged.formatPatch.extractAudio).toBe(false);
  });

  it('an audio transcode choice keeps the queue audioQuality preset', () => {
    const result = validateFormatSelection({
      choice: { videoFormatId: null, audioFormatIds: ['251'] },
      media, audioFormat: 'mp3', audioQuality: '128',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.formatPatch.audioFormat).toBe('mp3');
    expect(result.formatPatch.extractAudio).toBe(true);
    expect(result.formatPatch.audioQuality).toBe('128');
  });

  it('an audio choice without transcode ignores audioQuality (no stray abr sort)', () => {
    const result = validateFormatSelection({
      choice: { videoFormatId: null, audioFormatIds: ['251'] },
      media, audioFormat: undefined, audioQuality: '128',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.formatPatch.audioFormat).toBeNull();
    expect(result.formatPatch.audioQuality).toBe('best');
  });
});
