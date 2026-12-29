/**
 * FormatPreviewService (Task 3) — live, on-demand format metadata + tickets.
 *
 * Mirrors `SubtitlePreviewService` with an INDEPENDENT cache and port:
 *   - probes only when the user opens the format panel;
 *   - in-flight de-duplication keyed by ACCOUNT + URL (D-349 spirit);
 *   - the renderer receives ONLY `projectFormatPreview()` output — no signed
 *     `MediaFormat.url`, no `MediaInfo`, no raw yt-dlp JSON;
 *   - probe errors are collapsed into a stable code; `logger` receives only the
 *     error bucket, never a message that could quote a token-bearing URL;
 *   - cancellation is reference-counted per shared in-flight probe (R14):
 *     abandoning one ticket never kills another caller's probe, while the last
 *     abandonment aborts the underlying child process via `ProbeControl`.
 */
import type {
  ClockPort, DownloadEngine, FormatPreviewCancelResult, FormatPreviewConsumeResult, FormatPreviewDto,
  FormatPreviewResult, MediaInfo, ProbeControl,
} from '@ytvdlt/shared';
import { assertHttpUrl } from '@ytvdlt/engine-ytdlp';
import {
  FormatPreviewCache, createProbeAbort, projectFormatPreview, type FormatPreviewEntry,
} from '@ytvdlt/core';
import { normalizePreviewUrl } from './subtitle-preview-service.js';
import type { ProfileIdLookup } from './auth/auth-runtime.js';

export interface FormatPreviewPort {
  preview(url: unknown): Promise<FormatPreviewResult>;
  cancel(previewId: string): Promise<FormatPreviewCancelResult>;
  /** MAIN PROCESS ONLY — carries full `MediaInfo`; never return over IPC. */
  consume(previewId: string, url: unknown): FormatPreviewConsumeResult;
}

/** Structural port the IPC layer talks to (independent from subtitle preview). */
export type FormatPreviewPortLike = FormatPreviewPort;

export interface FormatPreviewLogger {
  info(scope: string, message: string, data?: Record<string, unknown>): Promise<void>;
}

export interface FormatPreviewServiceOptions {
  readonly probe: (
    url: string,
    cookiesFile?: string,
    control?: ProbeControl,
  ) => Promise<MediaInfo>;
  readonly withAuth?: <T>(
    url: string,
    run: (cookiesFile: string | null) => Promise<T>,
  ) => Promise<{ readonly value: T; readonly profileId: string | null }>;
  readonly profileOf?: (url: string) => Promise<ProfileIdLookup>;
  readonly clock: Pick<ClockPort, 'nowIso' | 'nowEpochMs'>;
  readonly newId: () => string;
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly logger?: FormatPreviewLogger;
}

interface ProbedMedia {
  readonly media: MediaInfo;
  readonly profileId: string | null;
}

interface InflightProbe {
  readonly key: string;
  readonly promise: Promise<ProbedMedia>;
  readonly abort: () => void;
  /** Active `preview()` callers sharing this one probe. */
  readonly waiters: Set<string>;
  /** Identity token: this slot's own settle-cleanup only removes itself. */
  readonly token: symbol;
}

export class FormatPreviewService implements FormatPreviewPort {
  private readonly options: FormatPreviewServiceOptions;
  private readonly cache: FormatPreviewCache;
  private readonly inflight = new Map<string, InflightProbe>();
  /** Generation guard: a probe settled after dispose() must never write back. */
  private generation = 0;

  constructor(options: FormatPreviewServiceOptions) {
    this.options = options;
    this.cache = new FormatPreviewCache({
      now: () => options.clock.nowEpochMs(),
      ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
      ...(options.maxEntries === undefined ? {} : { maxEntries: options.maxEntries }),
    });
  }

  get size(): number {
    return this.cache.size;
  }

  get pendingProbes(): number {
    return this.inflight.size;
  }

  async preview(rawUrl: unknown): Promise<FormatPreviewResult> {
    const url = normalizePreviewUrl(rawUrl);
    if (url === null) {
      return { ok: false, code: 'PREVIEW_INVALID_URL', message: '格式预览需要合法的 http(s) 链接' };
    }
    const waiter = this.options.newId();
    const generation = this.generation;
    let key = '';
    try {
      const slot = await this.joinProbe(url, waiter);
      key = slot.key;
      if (generation !== this.generation) {
        return { ok: false, code: 'PREVIEW_FAILED', message: '格式信息获取失败，请检查链接或网络后重试' };
      }
      const entry = this.cache.put({
        id: this.options.newId(),
        urlKey: url,
        media: slot.probe.media,
        profileId: slot.probe.profileId,
      });
      return { ok: true, preview: this.toDto(entry) };
    } catch (error) {
      this.reportFailure(error);
      return { ok: false, code: 'PREVIEW_FAILED', message: '格式信息获取失败，请检查链接或网络后重试' };
    } finally {
      this.leaveProbe(key, waiter);
    }
  }

  /** Release a ticket the user abandoned (URL changed, panel closed). */
  async cancel(previewId: string): Promise<FormatPreviewCancelResult> {
    return { ok: true, canceled: this.cache.cancel(previewId) };
  }

  consume(previewId: string, rawUrl: unknown): FormatPreviewConsumeResult {
    const url = normalizePreviewUrl(rawUrl);
    if (url === null) return { ok: false, code: 'PREVIEW_INVALID_URL' };
    const found = this.cache.consume(previewId, url);
    if (!found.ok) return found;
    return {
      ok: true,
      consumption: { media: found.entry.media, profileId: found.entry.profileId },
    };
  }

  /** Window close / app quit: drop tickets and in-flight probes. */
  dispose(): void {
    this.generation += 1;
    for (const slot of this.inflight.values()) slot.abort();
    this.inflight.clear();
    this.cache.clear();
  }

  private toDto(entry: FormatPreviewEntry): FormatPreviewDto {
    return projectFormatPreview({
      previewId: entry.id,
      media: entry.media,
      expiresAtMs: entry.expiresAtMs,
    });
  }

  private async joinProbe(
    url: string,
    waiter: string,
  ): Promise<{ readonly key: string; readonly probe: ProbedMedia }> {
    const key = await this.inflightKey(url);
    let slot = this.inflight.get(key);
    if (slot === undefined) {
      const abortControl = createProbeAbort();
      const control: ProbeControl = { signal: abortControl.signal };
      const token = Symbol('format-probe');
      const created: InflightProbe = {
        key,
        // Settled cleanup (success OR failure): a rejected probe must never
        // stay in the map, otherwise every later preview() for this
        // account+URL would inherit the same rejection and could never retry.
        // The slot is dropped the moment its probe settles; callers already
        // awaiting it still receive the settled result.
        promise: this.runProbe(url, control).finally(() => {
          const current = this.inflight.get(key);
          if (current !== undefined && current.token === token) this.inflight.delete(key);
        }),
        abort: () => abortControl.abort(),
        waiters: new Set<string>(),
        token,
      };
      this.inflight.set(key, created);
      slot = created;
    }
    slot.waiters.add(waiter);
    return { key, probe: await slot.promise };
  }

  private leaveProbe(key: string, waiter: string): void {
    if (key === '') return;
    const slot = this.inflight.get(key);
    if (slot === undefined) return;
    slot.waiters.delete(waiter);
    if (slot.waiters.size === 0 && this.inflight.get(key) === slot) {
      slot.abort();
      this.inflight.delete(key);
    }
  }

  private async runProbe(url: string, control: ProbeControl): Promise<ProbedMedia> {
    const withAuth = this.options.withAuth;
    if (withAuth === undefined) {
      return { media: await this.options.probe(url, undefined, control), profileId: null };
    }
    const result = await withAuth(url, (cookiesFile) => this.options.probe(
      url,
      cookiesFile === null ? undefined : cookiesFile,
      control,
    ));
    return { media: result.value, profileId: result.profileId };
  }

  private async inflightKey(url: string): Promise<string> {
    const profileOf = this.options.profileOf;
    if (profileOf === undefined) return `anon\u0000${url}`;
    const resolved = await profileOf(url);
    if (!resolved.ok) return `unresolved\u0000${url}`;
    return `profile:${resolved.profileId ?? ''}\u0000${url}`;
  }

  /** Log ONLY the error bucket — upstream messages quote URLs that may carry tokens. */
  private reportFailure(error: unknown): void {
    const code = (error as { code?: unknown } | null)?.code;
    const bucket = typeof code === 'string' ? code : 'UNKNOWN';
    const logger = this.options.logger;
    if (logger === undefined) return;
    void logger.info('format-preview', 'preview failed', { code: bucket }).catch(() => undefined);
  }
}

export function createFormatPreviewService(
  options: FormatPreviewServiceOptions,
): FormatPreviewService {
  return new FormatPreviewService(options);
}

/** Bind the format-preview service to the bundled engine + account seams. */
export function createEngineFormatPreviewService(deps: {
  readonly engine: DownloadEngine;
  readonly jsRuntimePath: string;
  readonly withAuth: FormatPreviewServiceOptions['withAuth'];
  readonly profileOf: FormatPreviewServiceOptions['profileOf'];
  readonly clock: FormatPreviewServiceOptions['clock'];
  readonly newId: () => string;
  readonly logger?: FormatPreviewLogger;
}): FormatPreviewService {
  return createFormatPreviewService({
    probe: (url, cookiesFile, control) => deps.engine.probe(url, {
      jsRuntimePath: deps.jsRuntimePath,
      noPlaylist: true,
      ...(cookiesFile === undefined ? {} : { cookiesFile }),
    }, control),
    ...(deps.withAuth === undefined ? {} : { withAuth: deps.withAuth }),
    ...(deps.profileOf === undefined ? {} : { profileOf: deps.profileOf }),
    clock: deps.clock,
    newId: deps.newId,
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
  });
}

/** Keep the engine URL whitelist reachable for callers that need to re-check. */
export { assertHttpUrl, normalizePreviewUrl };
