/**
 * P8 8A (D-306) · subtitle-ownership — the D-131/D-209 ownership triple-check,
 * extracted verbatim from `TaskQueue.discardEmbeddedSubtitleArtifacts` /
 * `isArtifactSharedWithOtherTasks`.
 *
 * The class-level integration (recycle wired into the run, artifact list
 * reconciliation) stays pinned in subtitle-discard.test.ts and
 * artifact-verifier-subtitles.test.ts; here the OWNERSHIP decision itself is
 * exercised directly with an injected recycler and sharing probe.
 */
import { describe, it, expect } from 'vitest';
import {
  pathKeyOf, isArtifactSharedWithOtherTasks, discardEmbeddedSubtitleArtifacts,
  resolveDownloadPlan,
} from '@ytvdlt/core';
import type { DownloadRequest, SubtitleFileLink, TaskRecord } from '@ytvdlt/shared';

const VIDEO_DIR = 'C:/Videos';

const request = (subtitleOverride: Partial<DownloadRequest['subtitle']> = {}): DownloadRequest => ({
  taskId: 't1', url: 'https://example.org/v',
  format: { quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null, extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto', audioFormat: null, audioMultistreams: false },
  subtitle: { enabled: true, languages: 'en.*', autoCaptions: false, skipTranslated: true, convertTo: 'none', embed: true, keepSubtitleFile: false, ...subtitleOverride },
  paths: { videoDir: VIDEO_DIR, audioDir: 'C:/Music', commandDir: 'C:/cmd', privateMode: false, subdirByExtractor: false, subdirByPlaylist: false, outputTemplate: '%(title)s.%(ext)s', tempDir: 'C:/temp/t1' },
  network: { rateLimit: null, proxy: null, cookiesFile: null, userAgent: null, ipv4Only: false, concurrentFragments: null, aria2cPath: null },
  advanced: { sponsorblockRemove: null, downloadSections: null, splitChapters: false, customTitle: null, debug: false, downloadArchive: null, customCommand: null },
});

const record = (requestOverride: DownloadRequest | null = request()): TaskRecord => ({
  id: 't1', url: 'https://example.org/v', kind: 'video', state: 'Running',
  createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z',
  mediaInfo: null, request: requestOverride,
  artifacts: [`${VIDEO_DIR}/clip.mp4`], lastPercent: null, error: null,
  privateMode: false, postprocessed: false,
});

const link = (path: string, mediaPath: string, language = 'en'): SubtitleFileLink => ({
  path, mediaPath, language, ext: 'srt', source: 'automatic',
});

const embedPlan = resolveDownloadPlan(request());
const keepPlan = resolveDownloadPlan(request({ keepSubtitleFile: true }));
const externalPlan = resolveDownloadPlan(request({ embed: false, enabled: true }));

describe('P8 8A · subtitle ownership (D-131/D-209, pure core)', () => {
  it('pathKeyOf: Windows path equality — case-insensitive, slash-insensitive', () => {
    expect(pathKeyOf('C:/Videos/Clip.SRT')).toBe(pathKeyOf('c:\\videos\\clip.srt'));
    expect(pathKeyOf('C:/A/b')).toBe('c:\\a\\b');
  });

  it('isArtifactSharedWithOtherTasks: same physical file referenced by another task', () => {
    const records = new Map<string, TaskRecord>([
      ['t1', record()],
      ['t2', record()],
    ]);
    records.get('t2')!.artifacts = ['C:\\VIDEOS\\clip.mp4', 'C:/Videos/t2only.mp4'];
    expect(isArtifactSharedWithOtherTasks(records, 'C:/Videos/clip.mp4', 't1')).toBe(true);
    // Only the owner holding a file does not make it "shared" — t1 never
    // references t2only.mp4, so from t2's perspective it is unshared.
    expect(isArtifactSharedWithOtherTasks(records, 'C:/Videos/t2only.mp4', 't2')).toBe(false);
    expect(isArtifactSharedWithOtherTasks(records, 'C:/Videos/other.mp4', 't1')).toBe(false);
    // A record without artifacts cannot share anything.
    records.get('t2')!.artifacts = [];
    expect(isArtifactSharedWithOtherTasks(records, 'C:/Videos/clip.mp4', 't1')).toBe(false);
  });

  const artifacts = [`${VIDEO_DIR}/clip.mp4`, `${VIDEO_DIR}/clip.en.srt`];
  const links = [link(`${VIDEO_DIR}/clip.en.srt`, `${VIDEO_DIR}/clip.mp4`, 'en')];
  const recycleOk = async (paths: readonly string[]) => [...paths];

  it('no recycler wired → pre-D-131 behaviour, everything unchanged', async () => {
    const result = await discardEmbeddedSubtitleArtifacts(
      record(), artifacts, links, embedPlan, { recycle: undefined, isShared: () => false },
    );
    expect(result).toEqual({ artifacts, links });
  });

  it('external-subtitle download (no embed) → nothing is recycled', async () => {
    const result = await discardEmbeddedSubtitleArtifacts(
      record(), artifacts, links, externalPlan, { recycle: recycleOk, isShared: () => false },
    );
    expect(result).toEqual({ artifacts, links });
  });

  it('keepSubtitleFile=true → the standalone copies are the product, kept', async () => {
    const result = await discardEmbeddedSubtitleArtifacts(
      record(), artifacts, links, keepPlan, { recycle: recycleOk, isShared: () => false },
    );
    expect(result).toEqual({ artifacts, links });
  });

  it('no subtitle links → nothing to clean', async () => {
    const result = await discardEmbeddedSubtitleArtifacts(
      record(), artifacts, [], embedPlan, { recycle: recycleOk, isShared: () => false },
    );
    expect(result).toEqual({ artifacts, links: [] });
  });

  it('D-209 fail-closed: unprovable roots (request-less record) skip the cleanup', async () => {
    let recycleCalled = false;
    const result = await discardEmbeddedSubtitleArtifacts(
      record(null), artifacts, links, embedPlan, {
        recycle: async (paths) => { recycleCalled = true; return [...paths]; },
        isShared: () => false,
      },
    );
    expect(recycleCalled).toBe(false);
    expect(result).toEqual({ artifacts, links });
  });

  it('ownership filters: other-task media, unlabelled language and shared files are spared', async () => {
    const otherMediaLink = link(`${VIDEO_DIR}/other.en.srt`, `${VIDEO_DIR}/other.mp4`, 'en');
    const unlabelledLink = link(`${VIDEO_DIR}/clip.srt`, `${VIDEO_DIR}/clip.mp4`, '');
    const sharedLink = link(`${VIDEO_DIR}/shared.en.srt`, `${VIDEO_DIR}/clip.mp4`, 'en');
    const ownedLink = link(`${VIDEO_DIR}/clip.en.srt`, `${VIDEO_DIR}/clip.mp4`, 'en');
    const allLinks = [otherMediaLink, unlabelledLink, sharedLink, ownedLink];
    const allArtifacts = [`${VIDEO_DIR}/clip.mp4`, ...allLinks.map((item) => item.path)];
    const result = await discardEmbeddedSubtitleArtifacts(
      record(), allArtifacts, allLinks, embedPlan, {
        recycle: recycleOk,
        isShared: (path) => path === sharedLink.path,
      },
    );
    // Only the owned, labelled, unshared link is recycled; the spared links
    // stay in the artifact list AND the link list untouched.
    expect(result.artifacts).toEqual([
      `${VIDEO_DIR}/clip.mp4`, otherMediaLink.path, unlabelledLink.path, sharedLink.path,
    ]);
    expect(result.links).toEqual([otherMediaLink, unlabelledLink, sharedLink]);
  });

  it('recycled paths leave both the artifact list and the links; errors keep everything', async () => {
    const result = await discardEmbeddedSubtitleArtifacts(
      record(), artifacts, links, embedPlan, { recycle: recycleOk, isShared: () => false },
    );
    expect(result.artifacts).toEqual([`${VIDEO_DIR}/clip.mp4`]);
    expect(result.links).toEqual([]);

    const failed = await discardEmbeddedSubtitleArtifacts(
      record(), artifacts, links, embedPlan, {
        recycle: async () => { throw new Error('EACCES'); },
        isShared: () => false,
      },
    );
    // Cleanup is cosmetic — a failure never mutates a verified download.
    expect(failed).toEqual({ artifacts, links });
  });

  it('a recycler that removes nothing (missing files) changes nothing', async () => {
    const result = await discardEmbeddedSubtitleArtifacts(
      record(), artifacts, links, embedPlan, {
        recycle: async () => [], // ENOENT-as-clean semantics: nothing actually removed
        isShared: () => false,
      },
    );
    expect(result).toEqual({ artifacts, links });
  });
});
