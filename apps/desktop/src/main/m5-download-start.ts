/**
 * DOWNLOAD_START handler (D-314, move-only extraction from
 * `m5-download-handlers.ts`): the D-69 single-video entry with the D-83
 * quality enums, the D-134 §3.4 site gate and the stage-3 subtitle ticket
 * spend. The body is VERBATIM; `ctx.precheck` is the host-wide scope created
 * once by `createM5Handlers` (D-160).
 */
import { IPC_CHANNELS, blocksEnqueue } from '@ytvdlt/shared';
import type {
  DownloadKind, FormatChoiceInput, FormatDomain, MediaInfo, SubtitleDomain,
} from '@ytvdlt/shared';
import { mergeSubtitleChoice } from '@ytvdlt/core';
import { assertPreviewId, MAX_URL_CHARS, validateM5Payload } from './m5-contracts.js';
import type { M5HandlerContext, M5HandlerMap } from './m5-channels.js';
import type { AudioFormatChoice, AudioQualityChoice, VideoQualityChoice } from './m5-channels.js';
import { dirUnresolvableCode } from './m4-host.js';
import { authRefusalCode } from './auth/auth-refusal.js';
import {
  AUDIO_FORMAT_VALUES,
  AUDIO_QUALITY_VALUES,
  FORMAT_REJECT_REASONS,
  readSubtitleChoice,
  readSubtitleDefaults,
  SUBTITLE_REJECT_REASONS,
  VIDEO_QUALITY_VALUES,
} from './m5-download-shared.js';
import { readFormatPayload, validateFormatSelection } from './format-selection.js';

export function registerDownloadStart(handlers: M5HandlerMap, ctx: M5HandlerContext): void {
  const deps = ctx.deps;
  const { readOperationId, registerPrecheck, finishPrecheck } = ctx.precheck;

    // D-69: the real single-video download entry. The renderer (or a smoke test)
  // supplies a plain http(s) URL; no playlist, no fixture channel.
  // D-83: it may also say what to fetch — video resolution preset, audio
  // bitrate, audio container — but only from the three enums above; anything
  // else is rejected instead of silently falling back.
  handlers.set(IPC_CHANNELS.DOWNLOAD_START, async (payload) => {
    const record = validateM5Payload(IPC_CHANNELS.DOWNLOAD_START, payload);
    const operationId = readOperationId(record);
    const url = record['url'];
    // Same bound as URL_SUPPORT_CHECK: the renderer may not dump an unbounded
    // string into the pre-check, argv, logs or the task snapshot. The error
    // does not echo the value.
    if (typeof url !== 'string' || url.length > MAX_URL_CHARS) {
      throw new Error('[m5-ipc] DOWNLOAD_START requires a bounded string url');
    }
    if (!/^https?:\/\//i.test(url)) {
      throw new Error('[m5-ipc] DOWNLOAD_START requires an http(s) url');
    }
    // D-190 / §5 rule 1: an out-of-range enum is a protocol failure, not a
    // silent downgrade to `video`. Same guard TXT_IMPORT_ENQUEUE already had.
    const rawKind = record['kind'];
    if (rawKind !== undefined && rawKind !== 'video' && rawKind !== 'audio') {
      throw new Error('[m5-ipc] invalid kind');
    }
    const kind: DownloadKind = rawKind === 'audio' ? 'audio' : 'video';
    const rawQuality = record['quality'];
    const rawAudioQuality = record['audioQuality'];
    const rawAudioFormat = record['audioFormat'];
    if (rawQuality !== undefined && !VIDEO_QUALITY_VALUES.includes(String(rawQuality))) {
      throw new Error('[m5-ipc] invalid quality');
    }
    if (rawAudioQuality !== undefined && !AUDIO_QUALITY_VALUES.includes(String(rawAudioQuality))) {
      throw new Error('[m5-ipc] invalid audioQuality');
    }
    if (rawAudioFormat !== undefined && !AUDIO_FORMAT_VALUES.includes(String(rawAudioFormat))) {
      throw new Error('[m5-ipc] invalid audioFormat');
    }
    const rawPreviewId = record['previewId'];
    const previewId = rawPreviewId === undefined ? null : assertPreviewId(rawPreviewId);
    const choice = readSubtitleChoice(record);
    const formatPayload = readFormatPayload(record);

    // D-378: the format and subtitle preview caches share the PREVIEW_* codes,
    // so a bare code cannot tell the renderer whose ticket was refused. Every
    // ticket-stage refusal therefore carries its owner (`ticket`) and which
    // one-shot tickets this request had already consumed (`spent`) — each
    // picker reacts only to its own ticket and drops a spent confirmation
    // silently instead of blaming "preview expired".
    const reject = (
      code: string,
      ticket: 'format' | 'subtitle',
      spent: readonly ('format' | 'subtitle')[] = [],
    ): Record<string, unknown> => ({
      accepted: false,
      enqueued: false,
      taskIds: [],
      code,
      ticket,
      spent: [...spent],
      reason: SUBTITLE_REJECT_REASONS[code] ?? FORMAT_REJECT_REASONS[code] ?? '字幕选择未被接受',
    });

    // R3: audio mode can never embed — refuse before spending the ticket so the
    // user can fix the choice and retry with the same preview.
    if (choice !== null && choice.embed && kind === 'audio') return reject('SUBTITLE_EMBED_UNSUPPORTED', 'subtitle');
    if (deps.enqueueSingle === undefined) {
      return { accepted: false, enqueued: false, taskIds: [], reason: '当前构建未启用单视频下载' };
    }

    // ---- D-134 §3.4: the ONE gate that may refuse an enqueue ----------------
    // Runs BEFORE a subtitle ticket is spent, so a refused URL does not burn the
    // user's preview. Only a settled UNSUPPORTED blocks; anything else — a
    // timeout, a network blip, an absent port, our own exception — passes
    // through and lets the download be the authority. The asymmetry is
    // deliberate: a wrong block is unfixable by the user, a wrong pass costs
    // one failed download that the engine then explains accurately.
    // D-137 (F-06/F-07): keep the verdict so a NON-blocking outcome can also
    // be explained to the user. `blocks` is still computed HERE from the frozen
    // predicate — the renderer never decides what counts as unsupported.
    let supportVerdict: { readonly state: string; readonly extractor: string } | null = null;
    // T5: the gate check is cancellable. A cancellation is the user saying
    // "stop", NOT the gate misjudging the link, so the run answers
    // `PRECHECK_CANCELLED` BEFORE any ticket is spent and BEFORE any task is
    // created — enqueue must not happen behind the user's back.
    if (deps.siteSupport !== undefined && deps.siteSupport.available) {
      // T5: register ONLY when a check actually runs. Registering outside this
      // branch left a controller in the cancel set for every DOWNLOAD_START on
      // a build without the capability — the set grew without bound and a
      // later CANCEL falsely claimed it had stopped something.
      const precheckController = registerPrecheck(operationId);
      try {
        const verdict = await deps.siteSupport.check(url, false, precheckController.signal)
          .catch(() => null);
        if (verdict !== null) {
          supportVerdict = { state: verdict.state, extractor: verdict.extractor };
          if (precheckController.signal.aborted) {
            return {
              accepted: false,
              enqueued: false,
              taskIds: [],
              code: 'PRECHECK_CANCELLED',
              cancelled: true,
              // No sentence from the main process: the renderer resolves
              // `code` in the active locale (same rule as the blocks below).
              reason: 'The pre-check was cancelled',
              support: {
                state: verdict.state,
                extractor: verdict.extractor,
                blocks: false,
              },
            };
          }
          if (blocksEnqueue(verdict.state)) {
            return {
              accepted: false,
              enqueued: false,
              taskIds: [],
              code: verdict.extractor === '' ? 'SITE_UNSUPPORTED' : 'ITEM_UNSUPPORTED',
              // No stderr, no argv, no cookie. English is only a FALLBACK for an
              // older UI: the current renderer resolves `code` in the active
              // locale, so an English page no longer shows a Chinese sentence.
              reason: 'This link or site is not supported by the download engine',
              support: {
                state: verdict.state,
                extractor: verdict.extractor,
                blocks: true,
              },
            };
          }
        }
      } finally {
        finishPrecheck(operationId, precheckController);
      }
    }

    // ---- Task 3: format ticket + membership / combination gate --------------
    // Runs AFTER the site gate (a refused URL never burns a ticket) and BEFORE
    // the subtitle ticket (a bad format choice never burns subtitles either).
    let formatConsumption: { readonly media: MediaInfo; readonly profileId: string | null } | null = null;
    let derivedKind: DownloadKind = kind;
    let formatChoice: FormatChoiceInput | undefined;
    let formatPatch: FormatDomain | undefined;
    if (formatPayload.hasFormatChoice) {
      // An embed request combined with an audio-derived selection is refused
      // BEFORE the format ticket is spent: the refusal is about subtitles, so
      // the user can fix the choice and retry with the SAME format list (same
      // rule as the raw-kind check above). `derivedKind` comes from the payload
      // shape alone (video field empty + audio non-empty => audio), which is
      // the exact rule validateFormatSelection applies after consumption.
      const shapeChoice = formatPayload.choice;
      if (choice !== null && choice.embed && shapeChoice !== null
        && shapeChoice.videoFormatId === null && shapeChoice.audioFormatIds.length > 0) {
        return reject('SUBTITLE_EMBED_UNSUPPORTED', 'subtitle');
      }
      const previewIdForFormat = formatPayload.formatPreviewId;
      if (previewIdForFormat === null) return reject('FORMAT_PREVIEW_REQUIRED', 'format');
      if (deps.formatPreview === undefined) return reject('FORMAT_PREVIEW_UNAVAILABLE', 'format');
      const consumedFormat = deps.formatPreview.consume(previewIdForFormat, url);
      if (!consumedFormat.ok) return reject(consumedFormat.code, 'format');
      formatConsumption = consumedFormat.consumption;
      // D5: a format list is account-specific. A changed account must never
      // reuse ids probed under a different (or anonymous) session.
      if (deps.profileOf !== undefined) {
        const current = await deps.profileOf(url).catch(() => ({ ok: false as const }));
        if (!current.ok || current.profileId !== formatConsumption.profileId) {
          return reject('FORMAT_PREVIEW_ACCOUNT_CHANGED', 'format', ['format']);
        }
      }
      const validated = validateFormatSelection({
        choice: formatPayload.choice as FormatChoiceInput,
        media: formatConsumption.media,
        audioFormat: rawAudioFormat as AudioFormatChoice | undefined,
        // D-83: the queue's audio-quality dropdown must survive an explicit
        // format selection that also transcodes to mp3/m4a.
        audioQuality: rawAudioQuality as AudioQualityChoice | undefined,
      });
      if (!validated.ok) return reject(validated.code, 'format', ['format']);
      derivedKind = validated.kind;
      formatChoice = validated.choice;
      formatPatch = validated.formatPatch;
      if (choice !== null && choice.embed && derivedKind === 'audio') {
        return reject('SUBTITLE_EMBED_UNSUPPORTED', 'subtitle', ['format']);
      }
    }

    // ---- Stage 3: spend the preview ticket exactly once ---------------------
    // The ticket is OPTIONAL for a plain download (it only saves the queue's own
    // probe). It is MANDATORY for a subtitle choice: the languages must be
    // checked against a probe the main process actually ran, never against what
    // the page claims. `consume()` is single-use and URL-bound, so a stale or
    // borrowed id cannot describe another video.
    const consumed = previewId !== null && deps.subtitlePreview !== undefined
      ? deps.subtitlePreview.consume(previewId, url)
      : null;
    if (choice !== null) {
      if (deps.subtitlePreview === undefined) return reject('PREVIEW_UNAVAILABLE', 'subtitle', ['format']);
      if (consumed === null || !consumed.ok) {
        return reject(consumed === null ? 'PREVIEW_REQUIRED' : consumed.code, 'subtitle', ['format']);
      }
    }
    const consumption = consumed !== null && consumed.ok ? consumed.consumption : null;
    let subtitlePatch: Partial<SubtitleDomain> | undefined;
    if (choice !== null && consumption !== null) {
      const merged = mergeSubtitleChoice({
        choice,
        available: consumption.tracks,
        current: readSubtitleDefaults(deps),
        mode: derivedKind === 'audio' ? 'audio' : 'video',
      });
      if (!merged.usable) return reject(merged.warnings.some((warning) => warning.code === 'SUBTITLE_NO_MANUAL_TRACK')
        ? 'SUBTITLE_NO_MANUAL_TRACK' : 'SUBTITLE_LANGUAGE_UNKNOWN', 'subtitle', ['format', 'subtitle']);
      subtitlePatch = merged.patch;
    }

    // D-254: an unresolvable private-output directory is a REFUSAL, not a crash.
    // The intake (m4 readDefaults) throws the tagged error before any request
    // exists; answer here in the SAME normalized shape as the pre-check
    // refusals above, so the renderer shows the Chinese reason instead of a
    // raw `IPC_ERROR` rejection with an Electron-prefixed sentence.
    let taskIds: readonly string[];
    try {
      taskIds = await deps.enqueueSingle({
        url,
        kind: derivedKind,
        // A video resolution says nothing about an audio task (and vice versa),
        // so each field is only forwarded to the mode that consumes it.
        ...(derivedKind === 'video' && rawQuality !== undefined
          ? { quality: rawQuality as VideoQualityChoice } : {}),
        ...(derivedKind === 'audio' && rawAudioQuality !== undefined
          ? { audioQuality: rawAudioQuality as AudioQualityChoice } : {}),
        ...(derivedKind === 'audio' && rawAudioFormat !== undefined
          ? { audioFormat: rawAudioFormat as AudioFormatChoice } : {}),
        ...(subtitlePatch === undefined ? {} : { subtitlePatch }),
        ...(formatChoice === undefined ? {} : { formatChoice }),
        ...(formatPatch === undefined ? {} : { formatPatch }),
        // Requirement 13 (phase 2) + Task 3: the already-probed MediaInfo
        // travels with the enqueue, so TaskQueue does NOT probe a second time —
        // but only when the account it was probed under is still the one this
        // task binds to (D-348). The format ticket wins when both are present.
        ...(formatConsumption === null && consumption === null ? {} : {
          mediaInfo: (formatConsumption ?? consumption)!.media,
          mediaInfoProfileId: (formatConsumption ?? consumption)!.profileId,
        }),
      });
    } catch (error) {
      // D-279: both root-expansion refusals answer in the same stable shape —
      // the renderer maps the CODE to a localised sentence (it never prints the
      // Chinese `reason` for a known code). A2 (D-343) adds the credential
      // refusal: a store we cannot read must not degrade into an anonymous run.
      const code = dirUnresolvableCode(error) ?? authRefusalCode(error);
      if (code === null) throw error;
      return {
        accepted: false, enqueued: false, taskIds: [],
        code, ticket: 'enqueue',
        spent: [
          ...(formatConsumption === null ? [] : ['format']),
          ...(consumption === null ? [] : ['subtitle']),
        ],
        reason: error instanceof Error ? error.message : String(error),
      };
    }
    return {
      accepted: true, enqueued: taskIds.length > 0, taskIds,
      // D-137: fail-open outcomes are NOT silent any more. The page can say
      // "未确认，仍已加入队列" in its own language instead of implying that a
      // pre-check blessed the link. Absent when no pre-check ran.
      ...(supportVerdict === null ? {} : { support: {
        state: supportVerdict.state,
        extractor: supportVerdict.extractor,
        blocks: false,
      } }),
    };
  });
}
