/**
 * M5 download-domain shared pieces (D-314, move-only extraction from
 * `m5-download-handlers.ts`): the D-83 quality enums, the stage-3 subtitle
 * enums + reject reasons, the two payload readers and the opaque ticket-id
 * shapes. Consumed by the start / TXT / playlist registrar modules.
 */
import { MAX_SUBTITLE_LANGUAGES, normalizeLanguageCode } from '@ytvdlt/core';
import type { SubtitleChoice } from '@ytvdlt/core';
import type { SubtitleDomain } from '@ytvdlt/shared';
import type { M5ChannelDeps } from './m5-channels.js';

/** D-83: the renderer may only pick values the plan layer already understands. */
export const VIDEO_QUALITY_VALUES: readonly string[] = ['best', '2160p', '1440p', '1080p', '720p', '480p', '360p', 'lowest'];
export const AUDIO_QUALITY_VALUES: readonly string[] = ['best', '192', '128', '64', '32', 'lowest'];
export const AUDIO_FORMAT_VALUES: readonly string[] = ['auto', 'mp3', 'm4a'];

/** Stage 3: the only conversion targets the bundled yt-dlp accepts. */
const SUBTITLE_CONVERT_VALUES: readonly string[] = ['none', 'ass', 'srt', 'vtt', 'lrc'];

/**
 * Stage 3: why an enqueue was refused. Stable codes only — the renderer owns
 * the sentence (same rule as D-109); `reason` is a fallback for old UIs.
 */
export const SUBTITLE_REJECT_REASONS: Readonly<Record<string, string>> = {
  PREVIEW_REQUIRED: '选择字幕前需要先获取字幕列表',
  PREVIEW_UNAVAILABLE: '当前构建未启用字幕预览',
  PREVIEW_EXPIRED: '字幕预览已过期，请重新获取',
  PREVIEW_CONSUMED: '字幕预览已被使用，请重新获取',
  PREVIEW_URL_MISMATCH: '字幕预览与当前链接不匹配',
  PREVIEW_UNKNOWN: '字幕预览不存在或已取消',
  SUBTITLE_NO_MANUAL_TRACK: '所选语言含仅自动字幕，请启用自动字幕或移除这些语言',
  SUBTITLE_LANGUAGE_UNKNOWN: '所选字幕语言不在该视频的字幕列表中',
  SUBTITLE_EMBED_UNSUPPORTED: '音频任务不能内嵌字幕',
};

/** Task 3: stable refusal fallback sentences for format selection. */
export const FORMAT_REJECT_REASONS: Readonly<Record<string, string>> = {
  FORMAT_PREVIEW_REQUIRED: '请先获取格式列表再选择格式',
  FORMAT_PREVIEW_UNAVAILABLE: '当前构建未启用格式预览',
  FORMAT_SELECTION_INVALID: '所选格式不在当前格式列表中，请重新获取格式列表',
  FORMAT_PREVIEW_ACCOUNT_CHANGED: '账号已变化，请重新获取格式列表',
  FORMAT_COMBO_UNSUPPORTED: '暂不支持多个音频流与音频转码同时使用',
};

/** Config defaults for the subtitle domain (partial: missing keys stay default). */
export function readSubtitleDefaults(deps: Pick<M5ChannelDeps, 'config'>): Partial<SubtitleDomain> {
  return deps.config.getDomain('subtitle') as unknown as Partial<SubtitleDomain>;
}

/**
 * Stage 3: read the per-task subtitle intent from the validated payload.
 *
 * Shape errors (a string where an array belongs, an unknown conversion target,
 * 13 languages) are protocol failures and throw, exactly like the existing
 * quality enums. Cross-field rules that a user can actually hit (embedding in
 * audio mode, unknown language) are handled by the caller as business refusals.
 */
export function readSubtitleChoice(record: Record<string, unknown>): SubtitleChoice | null {
  const keys = [
    'subtitleLanguages', 'subtitleAutoCaptions', 'subtitleConvertTo',
    'subtitleEmbed', 'subtitleKeepFile',
  ];
  if (!keys.some((key) => record[key] !== undefined)) return null;

  const raw = record['subtitleLanguages'];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('[m5-ipc] subtitleLanguages must be a non-empty array');
  }
  if (raw.length > MAX_SUBTITLE_LANGUAGES) {
    throw new Error(`[m5-ipc] subtitleLanguages exceeds ${MAX_SUBTITLE_LANGUAGES} entries`);
  }
  const languages: string[] = [];
  for (const item of raw) {
    // Same rule as the projection: a real yt-dlp code, not a glob and not junk.
    const code = normalizeLanguageCode(item);
    if (code === null) throw new Error('[m5-ipc] invalid subtitle language code');
    languages.push(code);
  }
  const convertTo = record['subtitleConvertTo'] ?? 'none';
  if (!SUBTITLE_CONVERT_VALUES.includes(String(convertTo))) {
    throw new Error('[m5-ipc] invalid subtitleConvertTo');
  }
  const flag = (key: string): boolean => {
    const value = record[key];
    if (value === undefined) return false;
    if (typeof value !== 'boolean') throw new Error(`[m5-ipc] ${key} must be a boolean`);
    return value;
  };
  return {
    languages,
    includeAutomatic: flag('subtitleAutoCaptions'),
    convertTo: convertTo as SubtitleDomain['convertTo'],
    embed: flag('subtitleEmbed'),
    keepSubtitleFile: flag('subtitleKeepFile'),
  };
}

/** Opaque, main-process-issued import ticket. */
export const IMPORT_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
/** `crypto.randomUUID()` ids (36 chars) fit this shape. */
export const PLAYLIST_PREVIEW_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
