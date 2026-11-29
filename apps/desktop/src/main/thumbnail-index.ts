/**
 * thumbnail-index — the pure index DTO layer of the cover cache (P8 8B, D-307).
 *
 * Extracted VERBATIM from `thumbnail-cache.ts`: the on-disk `index.json`
 * shapes (`IndexEntry` / `IndexFile`), the element-level quarantine parser
 * (D-276: a broken top-level file throws for the byte-level backup, a broken
 * ENTRY is dropped while the rest of the file survives), the cache-name guard
 * (`isSafeCacheName` — the ONLY names that may ever reach the trash port),
 * the image-format signature sniffing and the empty-index factory.
 *
 * No cache state lives here: the state machine (`index` / `byTask` /
 * `failedUntil` maps, write chain, cooldowns, prune / purge passes) stays in
 * `thumbnail-cache.ts`, which owns the only mutable copies and consumes these
 * pure helpers as imports.
 */

export const INDEX_NAME = 'index.json';

export const IMAGE_EXTENSIONS: readonly string[] = ['jpg', 'jpeg', 'png', 'webp', 'gif'];

export interface IndexEntry {
  bytes: number;
  lastUsedAt: number;
  taskIds: string[];
  /** Disk scan found this file but no index record (pre-D-103 cache). */
  untracked?: boolean;
  /**
   * D-252: a private-mode close proved this entry is owned only by tasks the
   * purge removed. Pure boolean, no private data — but it makes the next prune
   * pass recycle the file even with the auto-clean switch off.
   */
  purgePending?: true;
  /**
   * D-267: the `purgePending` mark above came from the
   * private-ensure PRE-mark (`ensure(..., { privateCover: true })`), not from
   * a close-time purge proof. Sticky: a plain ensure must not clear the mark
   * (privacy outranks the cache lifecycle — the live guard protects the file
   * while referenced, and once unreferenced it recycles regardless of the
   * switch). Lifted only when a prune pass really removes the entry. Pure
   * boolean, no private data. A CLOSE-time mark (D-252) never sets this and
   * keeps its "live re-attach clears it" semantics unchanged.
   */
  purgeSticky?: true;
}

export interface IndexFile {
  version: 1;
  entries: Record<string, IndexEntry>;
  lastPrunedAt: string | null;
}

interface ImageSignature {
  readonly ext: string;
  readonly test: (bytes: Uint8Array) => boolean;
}

const SIGNATURES: readonly ImageSignature[] = [
  { ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  {
    ext: 'webp',
    test: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
      && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
  },
  { ext: 'gif', test: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 },
];

/** Sniff the image format from the leading bytes; `null` when nothing matches. */
export function signatureOf(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  for (const signature of SIGNATURES) {
    if (signature.test(bytes)) return signature.ext;
  }
  return null;
}

export function emptyIndex(): IndexFile {
  return { version: 1, entries: {}, lastPrunedAt: null };
}

/**
 * Only cache images inside `dir` may ever be passed to the trash port. A video
 * file, a path traversal or a sibling directory can never satisfy this test.
 */
export function isSafeCacheName(name: string): boolean {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name === INDEX_NAME) return false;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return IMAGE_EXTENSIONS.includes(name.slice(dot + 1).toLowerCase());
}

export function parseIndex(raw: string): IndexFile {
  const parsed: unknown = JSON.parse(raw);
  // D-276: a TOP-LEVEL unusable file (unparsable JSON, or JSON that is not an
  // object) must reach the caller as a failure so the raw bytes get backed up
  // before recovery — silently returning an empty index here was exactly the
  // "markers evaporated without a trace" path. Per-ENTRY problems below stay
  // quarantined: one malformed entry never poisons the rest of the file.
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('thumbnail index: not a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  const rawEntries = record['entries'];
  const entries: Record<string, IndexEntry> = {};
  if (rawEntries !== null && typeof rawEntries === 'object' && !Array.isArray(rawEntries)) {
    for (const [name, value] of Object.entries(rawEntries as Record<string, unknown>)) {
      if (!isSafeCacheName(name) || value === null || typeof value !== 'object') continue;
      const item = value as Record<string, unknown>;
      const bytes = typeof item['bytes'] === 'number' && Number.isFinite(item['bytes']) ? item['bytes'] : 0;
      const lastUsedAt = typeof item['lastUsedAt'] === 'number' && Number.isFinite(item['lastUsedAt'])
        ? item['lastUsedAt'] : Date.now();
      const taskIds = Array.isArray(item['taskIds'])
        ? item['taskIds'].filter((id): id is string => typeof id === 'string') : [];
      entries[name] = {
        bytes: Math.max(0, bytes),
        lastUsedAt,
        taskIds,
        ...(item['untracked'] === true ? { untracked: true } : {}),
        ...(item['purgePending'] === true ? { purgePending: true } : {}),
        ...(item['purgeSticky'] === true ? { purgeSticky: true } : {}),
      };
    }
  }
  return {
    version: 1,
    entries,
    lastPrunedAt: typeof record['lastPrunedAt'] === 'string' ? record['lastPrunedAt'] : null,
  };
}
