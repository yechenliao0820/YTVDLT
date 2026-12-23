/**
 * D-366 · runtime override layer (`apps/desktop/src/main/runtime-overrides.ts`).
 *
 * Pins the effective-engine decision:
 *   - a verified override whose recorded version is strictly newer than the
 *     bundled manifest wins (path + effective manifest item);
 *   - equal/older versions, a newer bundle, unparsable versions, missing/
 *     tampered/size-mismatched override files, or missing state fall back to
 *     the bundled engine (conservative, fail closed).
 */
import { describe, expect, it } from 'vitest';
import type { RuntimeItem, RuntimeManifest } from '@ytvdlt/shared';
import {
  RUNTIME_OVERRIDES_DIR_NAME, YTDLP_MANIFEST_PATH,
  compareNumericVersions, decideEffectiveYtdlp, isStrictlyNewerVersion,
  observeOverrideFile, overridePathFor, parseNumericVersion,
  resolveEffectiveYtdlpEngine, type OverrideFileObservation, type OverrideStateLike,
} from '../../apps/desktop/src/main/runtime-overrides.js';
import { createInMemoryPorts, sha256Of } from './helpers/in-memory-ports.js';

const BUNDLE_VERSION = '2026.10.26';
const NEWER_VERSION = '2026.11.23';
const NEWER_BUNDLE_VERSION = '2026.12.01';
const BUNDLE_BYTES = 'bundled-engine-2026.10.26';
const OVERRIDE_BYTES = 'override-engine-2026.11.23';
const BUNDLE_PATH = 'C:/install/resources/runtime/yt-dlp.exe';
const OVERRIDE_PATH = 'C:/data/runtime-overrides/yt-dlp.exe';
const DATA_DIR = 'C:/data';

function manifest(bundleVersion = BUNDLE_VERSION): RuntimeManifest {
  const item = (path: string, content: string, extra: Partial<RuntimeItem> = {}): RuntimeItem => ({
    path,
    sha256: sha256Of(content),
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    version: bundleVersion,
    sourceUrl: 'https://example.org/asset',
    releaseTag: bundleVersion,
    license: 'Unlicense',
    required: true,
    kind: 'ytdlp',
    group: 'ytdlp',
    ...extra,
  });
  return {
    schemaVersion: 1,
    platform: 'win-x64',
    generatedAt: '2026-10-26T00:00:00.000Z',
    toolVersions: { node: 'v24.22.2', npm: '10.9.9', pnpm: '9.15.9' },
    items: [
      item(YTDLP_MANIFEST_PATH, BUNDLE_BYTES),
      item('node.exe', 'node-binary', { version: 'v24.22.2', kind: 'node', group: 'node', license: 'MIT' }),
      item('ffmpeg/ffmpeg.exe', 'ffmpeg-binary', { version: 'n9.1', kind: 'ffmpeg', group: 'ffmpeg', license: 'LGPL-3.0' }),
      item('ffmpeg/ffprobe.exe', 'ffprobe-binary', { version: 'n9.1', kind: 'ffprobe', group: 'ffmpeg', license: 'LGPL-3.0' }),
    ],
  };
}

function stateFor(content = OVERRIDE_BYTES, version = NEWER_VERSION, overrides: Partial<{
  sha256: string; sizeBytes: number; version: string;
}> = {}): OverrideStateLike {
  return {
    entries: {
      [YTDLP_MANIFEST_PATH]: {
        sha256: sha256Of(content),
        sizeBytes: Buffer.byteLength(content, 'utf8'),
        version,
        ...overrides,
      },
    },
  };
}

function observation(content = OVERRIDE_BYTES, overrides: Partial<OverrideFileObservation> = {}): OverrideFileObservation {
  return {
    exists: true,
    isFile: true,
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    sha256: sha256Of(content),
    ...overrides,
  };
}

function decide(input: {
  manifestVersion?: string;
  state?: OverrideStateLike | null;
  override?: OverrideFileObservation | null;
}) {
  return decideEffectiveYtdlp({
    manifest: manifest(input.manifestVersion ?? BUNDLE_VERSION),
    state: input.state === undefined ? stateFor() : input.state,
    override: input.override === undefined ? observation() : input.override,
    bundlePath: BUNDLE_PATH,
    overridePath: OVERRIDE_PATH,
  });
}

describe('D-366 · overridePathFor', () => {
  it('places yt-dlp.exe under <dataDir>/runtime-overrides', () => {
    expect(overridePathFor(DATA_DIR)).toBe(OVERRIDE_PATH.replace(/\//g, process.platform === 'win32' ? '\\' : '/'));
    expect(RUNTIME_OVERRIDES_DIR_NAME).toBe('runtime-overrides');
  });
});

describe('D-366 · numeric version comparison', () => {
  it('compares dot-separated segments as numbers, not strings', () => {
    expect(parseNumericVersion('2026.10.26')).toEqual([2026, 10, 26]);
    expect(parseNumericVersion('v2026.9.30')).toEqual([2026, 9, 30]);
    expect(compareNumericVersions('2026.11.23', '2026.10.26')).toBe(1);
    expect(compareNumericVersions('2026.9.30', '2026.10.26')).toBe(-1);
    expect(compareNumericVersions('2026.10.26', '2026.10.26')).toBe(0);
    expect(compareNumericVersions('2026.10', '2026.10.0')).toBe(0);
    expect(isStrictlyNewerVersion('2026.11.23', '2026.10.26')).toBe(true);
    expect(isStrictlyNewerVersion('2026.10.26', '2026.10.26')).toBe(false);
  });

  it('returns null / false for unparsable versions instead of guessing', () => {
    for (const bad of ['', 'nightly', '2026.10.26-beta', '2026..26', '2026.10.26.1x', 'v']) {
      expect(parseNumericVersion(bad)).toBeNull();
      expect(compareNumericVersions(bad, BUNDLE_VERSION)).toBeNull();
      expect(isStrictlyNewerVersion(bad, BUNDLE_VERSION)).toBe(false);
    }
  });
});

describe('D-366 · decideEffectiveYtdlp', () => {
  it('selects a verified newer override and overlays only sha/size/version on the manifest item', () => {
    const base = manifest();
    const picked = decideEffectiveYtdlp({
      manifest: base, state: stateFor(), override: observation(),
      bundlePath: BUNDLE_PATH, overridePath: OVERRIDE_PATH,
    });
    expect(picked.useOverride).toBe(true);
    expect(picked.reason).toBe('override-selected');
    expect(picked.path).toBe(OVERRIDE_PATH);
    expect(picked.version).toBe(NEWER_VERSION);
    const effective = picked.manifest.items.find((item) => item.path === YTDLP_MANIFEST_PATH);
    expect(effective?.sha256).toBe(sha256Of(OVERRIDE_BYTES));
    expect(effective?.sizeBytes).toBe(Buffer.byteLength(OVERRIDE_BYTES, 'utf8'));
    expect(effective?.version).toBe(NEWER_VERSION);
    expect(effective?.required).toBe(true);
    expect(effective?.group).toBe('ytdlp');
    expect(base.items.find((item) => item.path === YTDLP_MANIFEST_PATH)?.version).toBe(BUNDLE_VERSION);
    // node/ffmpeg items are untouched.
    expect(picked.manifest.items.slice(1)).toEqual(base.items.slice(1));
  });

  it('falls back to the bundle for equal or older override versions', () => {
    for (const version of [BUNDLE_VERSION, '2026.9.30']) {
      const picked = decide({ state: stateFor(OVERRIDE_BYTES, version) });
      expect(picked.useOverride).toBe(false);
      expect(picked.path).toBe(BUNDLE_PATH);
      expect(picked.version).toBe(BUNDLE_VERSION);
      expect(picked.manifest.items[0]?.sha256).toBe(sha256Of(BUNDLE_BYTES));
      expect(picked.reason).toBe('bundle-not-older');
    }
  });

  it('lets a newer bundle win over a still-valid older override', () => {
    const picked = decide({ manifestVersion: NEWER_BUNDLE_VERSION });
    expect(picked.useOverride).toBe(false);
    expect(picked.path).toBe(BUNDLE_PATH);
    expect(picked.version).toBe(NEWER_BUNDLE_VERSION);
    expect(picked.reason).toBe('bundle-not-older');
  });

  it('0.3.7 → 0.3.8 carry-over: override still wins only while it is newer than the new bundle', () => {
    const carried = decide({ manifestVersion: BUNDLE_VERSION });
    expect(carried.useOverride).toBe(true);
    expect(carried.path).toBe(OVERRIDE_PATH);
    const newerBundle = decide({ manifestVersion: NEWER_BUNDLE_VERSION });
    expect(newerBundle.useOverride).toBe(false);
    expect(newerBundle.path).toBe(BUNDLE_PATH);
  });

  it('falls back to the bundle when either version is unparsable', () => {
    for (const input of [
      { state: stateFor(OVERRIDE_BYTES, 'nightly') },
      { manifestVersion: 'nightly', state: stateFor(OVERRIDE_BYTES, NEWER_VERSION) },
    ]) {
      const picked = decide(input);
      expect(picked.useOverride).toBe(false);
      expect(picked.path).toBe(BUNDLE_PATH);
      expect(picked.reason).toBe('version-unparsable');
    }
  });

  it('falls back on a missing, non-file, size-mismatched, or tampered override', () => {
    const cases: Array<[OverrideFileObservation | null, string]> = [
      [null, 'override-missing'],
      [{ exists: false, isFile: false, sizeBytes: 0, sha256: null }, 'override-missing'],
      [observation(OVERRIDE_BYTES, { isFile: false, sha256: null }), 'override-not-file'],
      [observation(OVERRIDE_BYTES, { sha256: sha256Of('tampered') }), 'override-sha-mismatch'],
      [observation(OVERRIDE_BYTES, { sha256: null }), 'override-sha-mismatch'],
      [observation(OVERRIDE_BYTES, { sizeBytes: 999 }), 'override-size-mismatch'],
    ];
    for (const [override, reason] of cases) {
      const picked = decide({ override });
      expect(picked.useOverride).toBe(false);
      expect(picked.path).toBe(BUNDLE_PATH);
      expect(picked.reason).toBe(reason);
      expect(picked.manifest.items[0]?.sha256).toBe(sha256Of(BUNDLE_BYTES));
    }
  });

  it('falls back when state is missing, the entry is absent, or the entry is malformed', () => {
    expect(decide({ state: null }).reason).toBe('no-state-entry');
    expect(decide({ state: { entries: {} } }).reason).toBe('no-state-entry');
    expect(decide({ state: stateFor(OVERRIDE_BYTES, NEWER_VERSION, { sha256: 'bad' }) }).reason).toBe('state-entry-invalid');
    expect(decide({ state: stateFor(OVERRIDE_BYTES, NEWER_VERSION, { sizeBytes: 0 }) }).reason).toBe('state-entry-invalid');
    expect(decide({ state: stateFor(OVERRIDE_BYTES, NEWER_VERSION, { version: 3 as never }) }).reason).toBe('state-entry-invalid');
  });

  it('falls back when the bundle manifest has no yt-dlp item', () => {
    const without = manifest();
    without.items = without.items.filter((item) => item.path !== YTDLP_MANIFEST_PATH);
    const picked = decideEffectiveYtdlp({
      manifest: without, state: stateFor(), override: observation(),
      bundlePath: BUNDLE_PATH, overridePath: OVERRIDE_PATH,
    });
    expect(picked.useOverride).toBe(false);
    expect(picked.reason).toBe('manifest-missing-ytdlp');
    expect(picked.path).toBe(BUNDLE_PATH);
  });
});

describe('D-366 · resolveEffectiveYtdlpEngine (injected I/O)', () => {
  it('observes the override through the ports and selects the newer verified file', async () => {
    const { ports, state } = createInMemoryPorts();
    state.files.set(OVERRIDE_PATH, OVERRIDE_BYTES);
    const picked = await resolveEffectiveYtdlpEngine({
      manifest: manifest(),
      state: stateFor(),
      bundlePath: BUNDLE_PATH,
      overridePath: OVERRIDE_PATH,
      io: { fs: ports.fs, hash: ports.hash },
    });
    expect(picked.useOverride).toBe(true);
    expect(picked.path).toBe(OVERRIDE_PATH);
  });

  it('does not probe/hash the override when no state entry exists', async () => {
    let stats = 0;
    const picked = await resolveEffectiveYtdlpEngine({
      manifest: manifest(),
      state: { entries: {} },
      bundlePath: BUNDLE_PATH,
      overridePath: OVERRIDE_PATH,
      io: {
        fs: { async stat() { stats += 1; throw new Error('ENOENT'); } },
        hash: { async sha256File() { throw new Error('should not hash'); } },
      },
    });
    expect(stats).toBe(0);
    expect(picked.useOverride).toBe(false);
    expect(picked.reason).toBe('no-state-entry');
  });

  it('treats probe/hash failures as missing or tampered and stays on the bundle', async () => {
    const missing = await resolveEffectiveYtdlpEngine({
      manifest: manifest(), state: stateFor(), bundlePath: BUNDLE_PATH, overridePath: OVERRIDE_PATH,
      io: {
        fs: { async stat() { throw new Error('ENOENT'); } },
        hash: { async sha256File() { throw new Error('ENOENT'); } },
      },
    });
    expect(missing.useOverride).toBe(false);
    expect(missing.reason).toBe('override-missing');

    const hashFailed = await observeOverrideFile(OVERRIDE_PATH, {
      fs: { async stat() { return { sizeBytes: 10, isFile: true }; } },
      hash: { async sha256File() { throw new Error('EIO'); } },
    });
    expect(hashFailed).toEqual({ exists: true, isFile: true, sizeBytes: 10, sha256: null });
  });
});
