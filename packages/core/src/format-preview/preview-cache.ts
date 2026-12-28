/**
 * FormatPreviewCache (Task 3) — main-process ticket store for format previews.
 *
 * Deliberately a separate cache from `SubtitlePreviewCache`: the two tickets
 * have independent lifetimes, different consumers and must never substitute for
 * each other (see the dual-ticket rule in the audit §7.2). Four invariants,
 * each covered by a test:
 *
 *   1. URL-bound: `consume()` refuses a ticket from a different target URL.
 *   2. Single-use: consuming writes a tombstone so a replay is `PREVIEW_CONSUMED`.
 *   3. Short-lived: TTL against an injected clock (no timer in core).
 *   4. Bounded: capacity ceiling evicts the oldest ticket.
 *
 * No probe, no spawn, no disk — those belong to the desktop service.
 */
import type { FormatPreviewConsumeResult, FormatPreviewFailureCode, MediaInfo } from '@ytvdlt/shared';
import { DEFAULT_PREVIEW_MAX_ENTRIES, DEFAULT_PREVIEW_TTL_MS } from '../subtitle-preview/preview-cache.js';

export interface FormatPreviewEntry {
  readonly id: string;
  /** Normalised target URL; never leaves the main process. */
  readonly urlKey: string;
  /** Full probe result, signed URLs included. Main-process memory ONLY. */
  readonly media: MediaInfo;
  /** Account the probe ran under (`null` = anonymous). */
  readonly profileId: string | null;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

export type FormatPreviewLookup =
  | { readonly ok: true; readonly entry: FormatPreviewEntry }
  | { readonly ok: false; readonly code: FormatPreviewFailureCode };

export interface FormatPreviewCacheOptions {
  readonly now: () => number;
  readonly ttlMs?: number;
  readonly maxEntries?: number;
}

export class FormatPreviewCache {
  private readonly entries = new Map<string, FormatPreviewEntry>();
  private readonly consumed = new Map<string, number>();
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly maxEntries: number;

  constructor(options: FormatPreviewCacheOptions) {
    this.now = options.now;
    this.ttl = Math.max(1_000, Math.trunc(options.ttlMs ?? DEFAULT_PREVIEW_TTL_MS));
    this.maxEntries = Math.max(1, Math.trunc(options.maxEntries ?? DEFAULT_PREVIEW_MAX_ENTRIES));
  }

  get ttlMs(): number {
    return this.ttl;
  }

  get size(): number {
    return this.entries.size;
  }

  put(input: {
    readonly id: string;
    readonly urlKey: string;
    readonly media: MediaInfo;
    readonly profileId?: string | null;
  }): FormatPreviewEntry {
    this.purgeExpired();
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.oldestId();
      if (oldest === null) break;
      this.entries.delete(oldest);
    }
    const createdAtMs = this.now();
    const entry: FormatPreviewEntry = {
      id: input.id,
      urlKey: input.urlKey,
      media: input.media,
      profileId: input.profileId ?? null,
      createdAtMs,
      expiresAtMs: createdAtMs + this.ttl,
    };
    this.entries.set(entry.id, entry);
    return entry;
  }

  peek(id: string): FormatPreviewLookup {
    const entry = this.entries.get(id);
    if (entry === undefined) {
      return { ok: false, code: this.consumed.has(id) ? 'PREVIEW_CONSUMED' : 'PREVIEW_UNKNOWN' };
    }
    if (this.now() >= entry.expiresAtMs) {
      this.entries.delete(id);
      this.consumed.delete(id);
      return { ok: false, code: 'PREVIEW_EXPIRED' };
    }
    return { ok: true, entry };
  }

  /** Spend a ticket; a URL mismatch leaves it intact. */
  consume(id: string, urlKey: string): FormatPreviewLookup {
    const found = this.peek(id);
    if (!found.ok) return found;
    if (found.entry.urlKey !== urlKey) return { ok: false, code: 'PREVIEW_URL_MISMATCH' };
    this.entries.delete(id);
    this.consumed.set(id, found.entry.expiresAtMs);
    return found;
  }

  cancel(id: string): boolean {
    return this.entries.delete(id);
  }

  clear(): void {
    this.entries.clear();
    this.consumed.clear();
  }

  purgeExpired(): number {
    const now = this.now();
    let removed = 0;
    for (const [id, entry] of [...this.entries]) {
      if (now >= entry.expiresAtMs) {
        this.entries.delete(id);
        removed += 1;
      }
    }
    for (const [id, expiresAtMs] of [...this.consumed]) {
      if (now >= expiresAtMs) this.consumed.delete(id);
    }
    return removed;
  }

  private oldestId(): string | null {
    let oldest: FormatPreviewEntry | null = null;
    for (const entry of this.entries.values()) {
      if (oldest === null || entry.createdAtMs < oldest.createdAtMs) oldest = entry;
    }
    return oldest === null ? null : oldest.id;
  }
}

/** Narrow a successful lookup to the main-process-only consumption payload. */
export function toFormatConsumption(found: FormatPreviewLookup): FormatPreviewConsumeResult {
  if (!found.ok) return found;
  return {
    ok: true,
    consumption: { media: found.entry.media, profileId: found.entry.profileId },
  };
}
