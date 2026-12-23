/**
 * D-322 · 打包取最新组件的决策层（`scripts/lib/runtime-lock.mjs`）。
 *
 * 真正下载的脚本没法在单测里跑，但「拿哪个 tag、拿不到怎么办、lock 长什么样」
 * 是纯函数。这里钉死三条：
 *   1. 正常响应 → 用上游 latest 的 tag + 资产尺寸；
 *   2. 缺 yt-dlp.exe 资产 / tag 为空 / 响应畸形 → **回落到钉住的版本**（打包不能卡死）；
 *   3. lock 是合并写入，历史区块不丢，并记录本次时间。
 */
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  pickYtdlpRelease, mergeLock, RUNTIME_LOCK_SCHEMA_VERSION,
  parseLatestTagFromLocation, isStrictYtdlpTag, lockedYtdlpRelease, packLockIssues,
  YTDLP_DOWNLOAD_BASE,
} from '../../scripts/lib/runtime-lock.mjs';

const PINNED = { tag: '2026.10.26', sizeBytes: 23_575_744 };

describe('D-322 · pickYtdlpRelease', () => {
  it('uses the newest tag and the asset size when the payload is usable', () => {
    const picked = pickYtdlpRelease({
      tag: '2026.11.23',
      assets: [{ name: 'yt-dlp.exe', size: 23_627_865 }, { name: 'yt-dlp.tar.gz', size: 1 }],
    }, PINNED);
    expect(picked).toEqual({ tag: '2026.11.23', sizeBytes: 23_627_865, source: 'latest', fallback: false });
  });

  it('falls back to the pinned tag when the release has no yt-dlp.exe asset', () => {
    const picked = pickYtdlpRelease({ tag: '2026.11.23', assets: [{ name: 'yt-dlp.tar.gz', size: 1 }] }, PINNED);
    expect(picked).toEqual({ tag: PINNED.tag, sizeBytes: PINNED.sizeBytes, source: 'pinned', fallback: true });
  });

  it('falls back on an empty tag, a non-object payload, or a missing size', () => {
    for (const payload of [
      { tag: '', assets: [{ name: 'yt-dlp.exe', size: 10 }] },
      null,
      {},
      { tag: '2026.11.23', assets: [{ name: 'yt-dlp.exe' }] },
    ]) {
      const picked = pickYtdlpRelease(payload, PINNED);
      expect(picked.tag).toBe(PINNED.tag);
      expect(picked.fallback).toBe(true);
    }
  });
});

describe('D-322 · mergeLock', () => {
  it('keeps earlier sections and records the new one', () => {
    const now = '2026-12-04T08:00:00.000Z';
    const merged = mergeLock(
      { schemaVersion: 1, updatedAt: '2026-11-26T00:00:00.000Z', components: { node: { tag: 'v24.22.2' } } },
      { ytdlp: { tag: '2026.11.23' } },
      now,
    );
    expect(merged.schemaVersion).toBe(RUNTIME_LOCK_SCHEMA_VERSION);
    expect(merged.updatedAt).toBe(now);
    expect(merged.components.node).toEqual({ tag: 'v24.22.2' });
    expect(merged.components.ytdlp).toEqual({ tag: '2026.11.23' });
  });

  it('starts a fresh lock when the file is missing or corrupt', () => {
    for (const existing of [null, 'not-an-object']) {
      const merged = mergeLock(existing as never, { ytdlp: { tag: '2026.11.23' } }, '2026-12-04T08:00:00.000Z');
      expect(merged.components).toEqual({ ytdlp: { tag: '2026.11.23' } });
    }
  });
});

const GOOD_LOCATION = 'https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.18';

describe('D-365 · parseLatestTagFromLocation', () => {
  it('extracts the strict date tag from a GitHub releases/latest redirect', () => {
    expect(parseLatestTagFromLocation(GOOD_LOCATION)).toBe('2026.12.18');
    expect(isStrictYtdlpTag('2026.12.18')).toBe(true);
  });

  it('returns null for non-URLs, wrong hosts/paths, query/hash, and malformed tags', () => {
    const bad = [
      null, undefined, 42, '', 'not a url',
      'http://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.18',
      'https://example.com/yt-dlp/yt-dlp/releases/tag/2026.12.18',
      'https://github.com/other/repo/releases/tag/2026.12.18',
      'https://github.com/yt-dlp/yt-dlp/releases/latest',
      'https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.18/',
      'https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.18?x=1',
      'https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.18#frag',
      'https://github.com/yt-dlp/yt-dlp/releases/tag/2026.1.2',
      'https://github.com/yt-dlp/yt-dlp/releases/tag/2026.13.01',
      'https://github.com/yt-dlp/yt-dlp/releases/tag/2026.02.30',
      'https://github.com/yt-dlp/yt-dlp/releases/tag/nightly',
      'https://github.com/yt-dlp/yt-dlp/releases/tag/../../evil',
      'https://github.com:443/yt-dlp/yt-dlp/releases/tag/2026.12.18',
      ` ${GOOD_LOCATION}`,
    ];
    for (const location of bad) expect(parseLatestTagFromLocation(location)).toBeNull();
  });

  it('rejects percent-encoded tags instead of decoding them', () => {
    for (const tag of ['2026%2E12%2E18', '2026%2e12%2e18', '%32%30%32%36.12.18', '2026.12.%31%38']) {
      expect(parseLatestTagFromLocation(`https://github.com/yt-dlp/yt-dlp/releases/tag/${tag}`)).toBeNull();
    }
  });

  it('pickYtdlpRelease treats a non-date API tag as unusable and falls back', () => {
    const picked = pickYtdlpRelease({ tag: 'nightly', assets: [{ name: 'yt-dlp.exe', size: 10 }] }, PINNED);
    expect(picked).toEqual({ tag: PINNED.tag, sizeBytes: PINNED.sizeBytes, source: 'pinned', fallback: true });
    expect(pickYtdlpRelease({ tag: '2026%2E12%2E18', assets: [{ name: 'yt-dlp.exe', size: 10 }] }, PINNED).fallback).toBe(true);
  });
});

describe('D-365 · lockedYtdlpRelease', () => {
  const lock = {
    schemaVersion: RUNTIME_LOCK_SCHEMA_VERSION,
    components: { ytdlp: { tag: '2026.12.18', sizeBytes: 23_000_000, source: 'latest', fallback: false } },
  };

  it('derives the fetch selection from a usable committed lock', () => {
    expect(lockedYtdlpRelease(lock)).toEqual({
      tag: '2026.12.18', sizeBytes: 23_000_000, source: 'latest', fallback: false,
    });
    const fallbackLock = { components: { ytdlp: { ...lock.components.ytdlp, fallback: true } } };
    expect(lockedYtdlpRelease(fallbackLock)).toMatchObject({ tag: '2026.12.18', fallback: true });
    const noSource = { components: { ytdlp: { tag: '2026.12.18', sizeBytes: 1 } } };
    expect(lockedYtdlpRelease(noSource)).toMatchObject({ source: 'lock', fallback: false });
  });

  it('returns null when the lock is missing, corrupt, or lacks a usable ytdlp section', () => {
    const bad = [
      null, undefined, 'lock', 7, [],
      {},
      { components: null },
      { components: {} },
      { components: { ytdlp: null } },
      { components: { ytdlp: { tag: 'nightly', sizeBytes: 10 } } },
      { components: { ytdlp: { tag: '2026.12.18', sizeBytes: 0 } } },
      { components: { ytdlp: { tag: '2026.12.18', sizeBytes: 10.5 } } },
    ];
    for (const candidate of bad) expect(lockedYtdlpRelease(candidate)).toBeNull();
  });
});

describe('D-365 · packLockIssues', () => {
  const TAG = '2026.12.18';
  const SHA = 'a'.repeat(64);
  const SOURCE_URL = `${YTDLP_DOWNLOAD_BASE}/${TAG}/yt-dlp.exe`;
  const makeLock = (ytdlpOverrides: Record<string, unknown> = {}) => ({
    schemaVersion: RUNTIME_LOCK_SCHEMA_VERSION,
    updatedAt: '2026-12-20T00:00:00.000Z',
    components: {
      ytdlp: {
        tag: TAG, version: TAG, sha256: SHA, sizeBytes: 23_000_000,
        source: 'latest', fallback: false, sourceUrl: SOURCE_URL,
        ...ytdlpOverrides,
      },
    },
  });
  const makeManifest = (itemOverrides: Record<string, unknown> = {}) => ({
    schemaVersion: 1,
    platform: 'win-x64',
    items: [{
      path: 'yt-dlp.exe', sha256: SHA, sizeBytes: 23_000_000,
      version: TAG, sourceUrl: SOURCE_URL, releaseTag: TAG,
      ...itemOverrides,
    }],
  });

  it('returns no issues when lock and manifest agree (objects, raw JSON, or wrapper)', () => {
    expect(packLockIssues(makeLock(), makeManifest())).toEqual([]);
    expect(packLockIssues(JSON.stringify(makeLock()), JSON.stringify(makeManifest()))).toEqual([]);
    const wrapped = { lock: makeLock(), manifest: makeManifest() } as never;
    expect(packLockIssues(wrapped)).toEqual([]);
  });

  it('reports missing or corrupt lock/manifest inputs', () => {
    expect(packLockIssues(null, makeManifest()).join('\n')).toContain('LOCK_MISSING');
    expect(packLockIssues(undefined, makeManifest()).join('\n')).toContain('LOCK_MISSING');
    expect(packLockIssues('{not json', makeManifest()).join('\n')).toContain('LOCK_CORRUPT');
    expect(packLockIssues([], makeManifest()).join('\n')).toContain('LOCK_CORRUPT');
    expect(packLockIssues({ schemaVersion: 2, components: {} }, makeManifest()).join('\n')).toContain('LOCK_SCHEMA');
    expect(packLockIssues({ components: {} }, makeManifest()).join('\n')).toContain('LOCK_YTDLP_MISSING');
    expect(packLockIssues(makeLock(), null).join('\n')).toContain('MANIFEST_MISSING');
    expect(packLockIssues(makeLock(), '{"broken"').join('\n')).toContain('MANIFEST_CORRUPT');
    expect(packLockIssues(makeLock(), { schemaVersion: 1, items: [] }).join('\n')).toContain('MANIFEST_YTDLP_MISSING');
  });

  it('refuses a fallback:true lock and non-boolean fallback', () => {
    expect(packLockIssues(makeLock({ fallback: true }), makeManifest()).join('\n')).toContain('LOCK_FALLBACK');
    expect(packLockIssues(makeLock({ fallback: null }), makeManifest()).join('\n')).toContain('LOCK_FALLBACK_INVALID');
  });

  it.each([
    ['sha256', 'b'.repeat(64), 'ITEM_SHA_MISMATCH'],
    ['sizeBytes', 23_000_001, 'ITEM_SIZE_MISMATCH'],
    ['version', '2026.12.19', 'ITEM_VERSION_MISMATCH'],
    ['releaseTag', '2026.12.19', 'ITEM_RELEASE_TAG_MISMATCH'],
    ['sourceUrl', 'https://example.com/yt-dlp.exe', 'ITEM_SOURCE_URL_MISMATCH'],
  ])('reports %s mismatch between manifest and lock', (field, value, code) => {
    const issues = packLockIssues(makeLock(), makeManifest({ [field]: value }));
    expect(issues.join('\n')).toContain(code);
  });

  it('reports invalid lock fields and a non-canonical lock sourceUrl', () => {
    expect(packLockIssues(makeLock({ tag: 'nightly' }), makeManifest()).join('\n')).toContain('LOCK_TAG_INVALID');
    expect(packLockIssues(makeLock({ sha256: 'xyz' }), makeManifest()).join('\n')).toContain('LOCK_SHA_INVALID');
    expect(packLockIssues(makeLock({ sizeBytes: 0 }), makeManifest()).join('\n')).toContain('LOCK_SIZE_INVALID');
    expect(packLockIssues(makeLock({ version: ' ' }), makeManifest()).join('\n')).toContain('LOCK_VERSION_INVALID');
    expect(packLockIssues(makeLock({ sourceUrl: 'https://example.com/yt-dlp.exe' }), makeManifest()).join('\n'))
      .toContain('LOCK_SOURCE_URL_MISMATCH');
  });

  it('D-367 · refuses a lock whose version disagrees with its tag', () => {
    const issues = packLockIssues(makeLock({ version: '2026.12.19' }), makeManifest({ version: '2026.12.19' }));
    expect(issues.join('\n')).toContain('LOCK_VERSION_TAG_MISMATCH');
  });

  it('D-367 · refuses a lock that was not resolved from --latest', () => {
    expect(packLockIssues(makeLock({ source: 'pinned' }), makeManifest()).join('\n'))
      .toContain('LOCK_SOURCE_NOT_LATEST');
    expect(packLockIssues(makeLock({ source: 'lock' }), makeManifest()).join('\n'))
      .toContain('LOCK_SOURCE_NOT_LATEST');
    expect(packLockIssues(makeLock({ source: '' }), makeManifest()).join('\n'))
      .toContain('LOCK_SOURCE_INVALID');
    expect(packLockIssues(makeLock({ source: undefined }), makeManifest()).join('\n'))
      .toContain('LOCK_SOURCE_INVALID');
    // The happy path must stay clean.
    expect(packLockIssues(makeLock(), makeManifest())).toEqual([]);
  });
});

describe('D-365 · fetch-runtime.mjs guards', () => {
  const scriptPath = fileURLToPath(new URL('../../scripts/fetch-runtime.mjs', import.meta.url));
  const source = readFileSync(scriptPath, 'utf8');

  it('finalize fallback uses the defined FFMPEG constants, not legacy undefined names', () => {
    expect(source).not.toMatch(/\bFFMPEG_ASSET\b/);
    expect(source).not.toMatch(/\bFFMPEG_URL\b/);
    expect(source).toContain('FFMPEG_PINNED_ASSET');
    expect(source).toContain('FFMPEG_RELEASE_BASE');
  });

  it('manifest metadata comes from runtime-lock.json, not hardcoded YTDLP_URL/YTDLP_TAG (static guard)', () => {
    expect(source).not.toContain('sourceUrl: YTDLP_URL');
    expect(source).not.toContain('releaseTag: YTDLP_TAG');
    expect(source).toContain('loadLockedYtdlpForFinalize');
    expect(source).toContain('--require-latest');
  });

  it('rejects --require-latest without --latest with exit code 3 (no network touched)', () => {
    const result = spawnSync(process.execPath, [scriptPath, '--only=all', '--require-latest'], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 15_000, windowsHide: true,
    });
    expect(result.status).toBe(3);
    expect(`${result.stdout}${result.stderr}`).toContain('--require-latest requires --latest');
  });

  it('D-367 · the guard also covers the --finalize / --verify-only early returns', () => {
    for (const mode of ['--finalize', '--verify-only']) {
      const result = spawnSync(process.execPath, [scriptPath, mode, '--require-latest'], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 15_000, windowsHide: true,
      });
      expect(result.status, mode).toBe(3);
      expect(`${result.stdout}${result.stderr}`, mode).toContain('--require-latest requires --latest');
    }
  });
});
