/**
 * runtime-overrides.ts — user-data engine override layer (D-366).
 *
 * Why this exists: an in-app engine update used to overwrite
 * `<installDir>/resources/runtime/yt-dlp.exe` in place. The install directory
 * is replaced on every NSIS upgrade, and on a read-only install no write is
 * possible at all; `runtime-state.json` then referenced a binary that had just
 * been wiped (D-319 / D-332). Updates now land in the writable data dir:
 *
 *   <dataDir>/runtime-overrides/yt-dlp.exe
 *
 * The bundled `<runtimeDir>/yt-dlp.exe` stays the immutable baseline. An
 * override is effective ONLY when all of these hold:
 *   1. `runtime-state.json` has a well-formed `yt-dlp.exe` entry;
 *   2. the override file exists, is a regular file, and its real size + sha256
 *      exactly equal the recorded entry;
 *   3. the recorded version is a strictly newer dotted-numeric version than
 *      the BUNDLED manifest item's version.
 *
 * Otherwise the bundled engine wins. In particular a newer install package
 * (bundle version >= override version) beats a stale override, while a valid
 * newer override keeps working across unrelated app upgrades (D-332 adapted).
 * A missing/corrupt/tampered override never causes the app to trust it — it
 * simply falls back to the bundled manifest (fail closed).
 *
 * Pure decision core + injected I/O observation; no direct filesystem access.
 */
import { join } from 'node:path';
import type { RuntimeItem, RuntimeManifest } from '@ytvdlt/shared';

export const RUNTIME_OVERRIDES_DIR_NAME = 'runtime-overrides';
export const YTDLP_OVERRIDE_FILE_NAME = 'yt-dlp.exe';
export const YTDLP_MANIFEST_PATH = 'yt-dlp.exe';

/** Absolute override path for yt-dlp inside the user data directory. */
export function overridePathFor(dataDir: string): string {
  return join(dataDir, RUNTIME_OVERRIDES_DIR_NAME, YTDLP_OVERRIDE_FILE_NAME);
}

/**
 * Parse a strict dotted numeric version (`2026.10.26`, optional leading `v`).
 * Anything else — suffix, empty, garbage — returns null so callers choose the
 * conservative bundle instead of guessing an ordering.
 */
export function parseNumericVersion(raw: string): number[] | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim().replace(/^v/i, '');
  if (!/^\d+(?:\.\d+)*$/.test(text)) return null;
  const parts = text.split('.').map((part) => Number(part));
  return parts.every((part) => Number.isSafeInteger(part)) ? parts : null;
}

/** Segment-by-segment numeric comparison; null when either side is unparsable. */
export function compareNumericVersions(left: string, right: string): number | null {
  const a = parseNumericVersion(left);
  const b = parseNumericVersion(right);
  if (a === null || b === null) return null;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** True only when both versions parse and `candidate` is strictly newer. */
export function isStrictlyNewerVersion(candidate: string, base: string): boolean {
  const verdict = compareNumericVersions(candidate, base);
  return verdict !== null && verdict > 0;
}

/** What was observed about the override file on disk. */
export interface OverrideFileObservation {
  readonly exists: boolean;
  readonly isFile: boolean;
  readonly sizeBytes: number;
  /** Lowercase sha256 or null when hashing failed / the path is not a file. */
  readonly sha256: string | null;
}

/** Structural subset of `RuntimeStateEntry` needed by the decision. */
export interface OverrideEntryLike {
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly version: string;
}

/** Structural subset of `RuntimeStateFile` needed by the decision. */
export interface OverrideStateLike {
  readonly entries: Readonly<Record<string, OverrideEntryLike>>;
}

export type YtdlpEngineReason =
  | 'override-selected'
  | 'manifest-missing-ytdlp'
  | 'no-state-entry'
  | 'state-entry-invalid'
  | 'override-missing'
  | 'override-not-file'
  | 'override-sha-mismatch'
  | 'override-size-mismatch'
  | 'version-unparsable'
  | 'bundle-not-older';

export interface EffectiveYtdlpEngine {
  /** Absolute path the engine must actually be launched / probed / verified from. */
  readonly path: string;
  /** Effective version (override entry version or bundle manifest version). */
  readonly version: string;
  readonly useOverride: boolean;
  readonly reason: YtdlpEngineReason;
  readonly bundlePath: string;
  readonly overridePath: string;
  /** Manifest to verify against: yt-dlp item overlaid only when override wins. */
  readonly manifest: RuntimeManifest;
  readonly bundleItem: RuntimeItem | null;
  readonly entry: OverrideEntryLike | null;
}

export interface DecideEffectiveYtdlpInput {
  readonly manifest: RuntimeManifest;
  readonly state: OverrideStateLike | null | undefined;
  readonly override: OverrideFileObservation | null | undefined;
  readonly bundlePath: string;
  readonly overridePath: string;
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Pure effective-engine resolution. Never throws: every malformed input falls
 * back to the bundled manifest/path.
 */
export function decideEffectiveYtdlp(input: DecideEffectiveYtdlpInput): EffectiveYtdlpEngine {
  const { manifest, state, override, bundlePath, overridePath } = input;
  const bundleItem = manifest.items.find((item) => item.path === YTDLP_MANIFEST_PATH) ?? null;
  const bundle = (reason: YtdlpEngineReason, entry: OverrideEntryLike | null = null): EffectiveYtdlpEngine => ({
    path: bundlePath,
    version: bundleItem?.version ?? '',
    useOverride: false,
    reason,
    bundlePath,
    overridePath,
    manifest,
    bundleItem,
    entry,
  });
  if (bundleItem === null) return bundle('manifest-missing-ytdlp');

  const entry = state?.entries?.[YTDLP_MANIFEST_PATH] ?? null;
  if (entry === null) return bundle('no-state-entry');
  if (typeof entry.sha256 !== 'string' || !SHA256_PATTERN.test(entry.sha256)
    || !Number.isInteger(entry.sizeBytes) || entry.sizeBytes <= 0
    || typeof entry.version !== 'string') {
    return bundle('state-entry-invalid', entry);
  }
  if (override === null || override === undefined || !override.exists) return bundle('override-missing', entry);
  if (!override.isFile) return bundle('override-not-file', entry);
  if (override.sha256 === null || override.sha256.toLowerCase() !== entry.sha256) {
    return bundle('override-sha-mismatch', entry);
  }
  if (override.sizeBytes !== entry.sizeBytes) return bundle('override-size-mismatch', entry);

  const verdict = compareNumericVersions(entry.version, bundleItem.version);
  if (verdict === null) return bundle('version-unparsable', entry);
  if (verdict <= 0) return bundle('bundle-not-older', entry);

  const effectiveItem: RuntimeItem = {
    ...bundleItem,
    sha256: entry.sha256,
    sizeBytes: entry.sizeBytes,
    version: entry.version,
  };
  return {
    path: overridePath,
    version: entry.version,
    useOverride: true,
    reason: 'override-selected',
    bundlePath,
    overridePath,
    manifest: {
      ...manifest,
      items: manifest.items.map((item) => (item.path === YTDLP_MANIFEST_PATH ? effectiveItem : item)),
    },
    bundleItem,
    entry,
  };
}

export interface OverrideProbeIo {
  readonly fs: {
    stat(path: string): Promise<{ sizeBytes: number; isFile: boolean }>;
  };
  readonly hash: {
    sha256File(path: string): Promise<string>;
  };
}

/** Observe the override file through injected ports; failures become null. */
export async function observeOverrideFile(
  path: string,
  io: OverrideProbeIo,
): Promise<OverrideFileObservation | null> {
  try {
    const stat = await io.fs.stat(path);
    if (!stat.isFile) {
      return { exists: true, isFile: false, sizeBytes: stat.sizeBytes, sha256: null };
    }
    let sha256: string | null = null;
    try {
      sha256 = (await io.hash.sha256File(path)).toLowerCase();
    } catch {
      sha256 = null;
    }
    return { exists: true, isFile: true, sizeBytes: stat.sizeBytes, sha256 };
  } catch {
    return null;
  }
}

/**
 * Async wrapper: only touches the override when a state entry exists, so a
 * missing state file costs no hashing. The decision itself is pure above.
 */
export async function resolveEffectiveYtdlpEngine(input: {
  readonly manifest: RuntimeManifest;
  readonly state: OverrideStateLike | null | undefined;
  readonly bundlePath: string;
  readonly overridePath: string;
  readonly io: OverrideProbeIo;
}): Promise<EffectiveYtdlpEngine> {
  const entry = input.state?.entries?.[YTDLP_MANIFEST_PATH];
  const override = entry === undefined
    ? null
    : await observeOverrideFile(input.overridePath, input.io);
  return decideEffectiveYtdlp({
    manifest: input.manifest,
    state: input.state,
    override,
    bundlePath: input.bundlePath,
    overridePath: input.overridePath,
  });
}
