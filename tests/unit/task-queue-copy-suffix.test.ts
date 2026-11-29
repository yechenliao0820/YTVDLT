/**
 * P8 8A (D-306) · queue-side copy-suffix policy — free functions extracted
 * verbatim from `TaskQueue` (withCopySuffix / bounded tree scan / flat
 * readdir / D-237 twin claims). The path-resolver primitives
 * (`nextCopySuffix` / `applyCopySuffix`) stay covered by copy-suffix.test.ts;
 * here the QUEUE decision is exercised directly: scan selection (flat vs
 * tree vs the D-275 categorized switches), twin claims, the claim
 * reservation write and the honest no-`%(ext)s` claim.
 *
 * Naming fact the assertions below rely on (D-270): the queue sanitises the
 * template (whitespace → `_`) BEFORE yt-dlp sees it, so `nextCopySuffix`
 * emits the on-disk separator form `_(n)` directly and the twin claims store
 * that same shape.
 *
 * All filesystem / log access is injected fakes — no real I/O, offline.
 */
import { describe, it, expect } from 'vitest';
import {
  syntheticCopySuffixNames, readOutputDirForCopySuffix, scanOutputTreeForCopySuffix,
  withCopySuffix, COPY_SUFFIX_SCAN_MAX_DIRS, COPY_SUFFIX_SCAN_MAX_ENTRIES,
} from '@ytvdlt/core';
import type { CopySuffixIo, CopySuffixClaim } from '@ytvdlt/core';
import type { DownloadRequest, MediaInfo, TaskRecord } from '@ytvdlt/shared';

const VIDEO_DIR = 'C:/Videos';
const AUDIO_DIR = 'C:/Music';
const TEMPLATE = '%(title)s [%(id)s].%(ext)s';

const request = (template: string, overrides: Partial<DownloadRequest['paths']> = {}): DownloadRequest => ({
  taskId: 't1', url: 'https://example.org/v',
  format: { quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null, extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto', audioFormat: null, audioMultistreams: false },
  subtitle: { enabled: false, languages: 'en.*', autoCaptions: false, skipTranslated: true, convertTo: 'none', embed: false, keepSubtitleFile: false },
  paths: { videoDir: VIDEO_DIR, audioDir: AUDIO_DIR, commandDir: 'C:/cmd', privateMode: false, subdirByExtractor: false, subdirByPlaylist: false, outputTemplate: template, tempDir: 'C:/temp/t1', ...overrides },
  network: { rateLimit: null, proxy: null, cookiesFile: null, userAgent: null, ipv4Only: false, concurrentFragments: null, aria2cPath: null },
  advanced: { sponsorblockRemove: null, downloadSections: null, splitChapters: false, customTitle: null, debug: false, downloadArchive: null, customCommand: null },
});

const mediaInfo = (id = 'vid'): MediaInfo => ({
  id, title: 'fixture', uploader: 'chan', uploader_id: null, duration: 10,
  thumbnail: null, webpage_url: 'http://127.0.0.1:1/fixture.mp4', extractor_key: 'generic',
  description: null, upload_date: null, ext: 'mp4',
  formats: [{ format_id: '0', ext: 'mp4', width: 320, height: 240, vcodec: 'h264', acodec: 'aac', filesize: 1, filesize_approx: null, tbr: 1, fps: 25, format_note: null }],
  subtitles: {}, automatic_captions: {}, chapters: null, _type: 'video',
});

const record = (mediaId: string | null = 'vid'): TaskRecord => ({
  id: 't1', url: 'https://example.org/v', kind: 'video', state: 'Running',
  createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z',
  mediaInfo: mediaId === null ? null : mediaInfo(mediaId), request: request(TEMPLATE),
  artifacts: [], lastPercent: null, error: null, privateMode: false, postprocessed: false,
});

/** Fake filesystem: readdir over a literal tree (missing dir = ENOENT throw). */
const fakeIo = (
  tree: Record<string, string[]>,
  log: string[] = [],
): CopySuffixIo => ({
  readdir: async (dir: string) => {
    const names = tree[dir.replace(/\\/g, '/')];
    if (names === undefined) throw new Error('ENOENT');
    return [...names];
  },
  appendJsonl: async (line: string) => { log.push(line); },
  nowIso: () => '2026-11-29T00:00:00.000Z',
});

describe('P8 8A · copy-suffix queue policy (D-101/D-237/D-273/D-275/D-278, pure core)', () => {
  it('syntheticCopySuffixNames: only same-dir same-media twins, never self', () => {
    const claims = new Map<string, CopySuffixClaim>([
      ['t2', { dir: VIDEO_DIR, mediaId: 'vid', suffix: '_(1)' }],
      ['t1', { dir: VIDEO_DIR, mediaId: 'vid', suffix: '_(3)' }], // self — excluded
      ['t3', { dir: 'C:/Elsewhere', mediaId: 'vid', suffix: '_(2)' }], // other dir
      ['t4', { dir: VIDEO_DIR, mediaId: 'other', suffix: '_(4)' }], // other media
    ]);
    expect(syntheticCopySuffixNames(claims, VIDEO_DIR, 'vid', 't1')).toEqual(['[vid]_(1).mp4']);
  });

  it('syntheticCopySuffixNames: an empty suffix renders the bare base name', () => {
    const claims = new Map<string, CopySuffixClaim>([
      ['t2', { dir: VIDEO_DIR, mediaId: 'vid', suffix: '' }],
    ]);
    expect(syntheticCopySuffixNames(claims, VIDEO_DIR, 'vid', 't1')).toEqual(['[vid].mp4']);
  });

  it('readOutputDirForCopySuffix: names on success, [] when the dir cannot be read', async () => {
    expect(await readOutputDirForCopySuffix(VIDEO_DIR, fakeIo({ [VIDEO_DIR]: ['a.mp4'] })))
      .toEqual(['a.mp4']);
    expect(await readOutputDirForCopySuffix('C:/Missing', fakeIo({}))).toEqual([]);
  });

  it('tree scan: BFS order collects bare names; the depth bound stops DESCENDING below depth 3', async () => {
    const tree = {
      [VIDEO_DIR]: ['Sub', 'root-old [vid].mp4'],
      [`${VIDEO_DIR}/Sub`]: ['Deeper', 'deep [vid].mp4'],
      [`${VIDEO_DIR}/Sub/Deeper`]: ['EvenDeeper', 'deepest [vid].mp4'],
      [`${VIDEO_DIR}/Sub/Deeper/EvenDeeper`]: ['TooDeep', 'unreachable [vid].mp4'],
      [`${VIDEO_DIR}/Sub/Deeper/EvenDeeper/TooDeep`]: ['never [vid].mp4'],
    };
    const log: string[] = [];
    const names = await scanOutputTreeForCopySuffix(VIDEO_DIR, fakeIo(tree, log));
    // Depth 0..3 are all READ (EvenDeeper at depth 3 included); pushing its
    // children is what the bound blocks, so TooDeep (depth 4) is never read.
    expect(names).toContain('root-old [vid].mp4');
    expect(names).toContain('deep [vid].mp4');
    expect(names).toContain('deepest [vid].mp4');
    expect(names).toContain('unreachable [vid].mp4');
    expect(names).not.toContain('never [vid].mp4');
    expect(log).toEqual([]); // no truncation at these sizes
  });

  it('tree scan: an ENOTDIR entry costs no directory budget (D-273)', async () => {
    // COPY_SUFFIX_SCAN_MAX_DIRS - 1 junk entries whose readdir throws + one
    // real target subdir: with per-attempt budgeting the target would starve;
    // with per-success counting it is still read inside the bound.
    const tree: Record<string, string[]> = { [VIDEO_DIR]: [] };
    for (let index = 0; index < COPY_SUFFIX_SCAN_MAX_DIRS - 1; index += 1) {
      tree[VIDEO_DIR].push(`junk-${index}`);
    }
    tree[VIDEO_DIR].push('target');
    tree[`${VIDEO_DIR}/target`] = ['old [vid].mp4'];
    const log: string[] = [];
    const names = await scanOutputTreeForCopySuffix(VIDEO_DIR, fakeIo(tree, log));
    expect(names).toContain('old [vid].mp4');
    expect(log).toEqual([]); // no truncation — the junk attempts ate nothing
  });

  it(`tree scan: truncation at ${COPY_SUFFIX_SCAN_MAX_DIRS} real directories emits the WARNING`, async () => {
    const tree: Record<string, string[]> = { [VIDEO_DIR]: [] };
    for (let index = 0; index < COPY_SUFFIX_SCAN_MAX_DIRS + 1; index += 1) {
      tree[VIDEO_DIR].push(`dir-${index}`);
      tree[`${VIDEO_DIR}/dir-${index}`] = [];
    }
    const log: string[] = [];
    const names = await scanOutputTreeForCopySuffix(VIDEO_DIR, fakeIo(tree, log));
    // The root's own MAX_DIRS+1 entries were all collected; the bound cut the
    // walk after MAX_DIRS real directories were read (root + MAX_DIRS-1 children).
    expect(names.length).toBe(COPY_SUFFIX_SCAN_MAX_DIRS + 1);
    expect(log).toHaveLength(1);
    const line = JSON.parse(log[0]) as {
      level: string; scope: string; event: string;
      payload: { visited: number; limit: number; depth: number; collected: number; encountered: number; entryLimit: number };
    };
    expect(line.level).toBe('WARNING');
    expect(line.scope).toBe('task-queue');
    expect(line.event).toBe('copySuffix.scanTruncated');
    expect(line.payload).toMatchObject({
      visited: COPY_SUFFIX_SCAN_MAX_DIRS,
      limit: COPY_SUFFIX_SCAN_MAX_DIRS,
      depth: 3,
      collected: COPY_SUFFIX_SCAN_MAX_DIRS + 1,
      entryLimit: COPY_SUFFIX_SCAN_MAX_ENTRIES,
    });
  });

  it('tree scan: a single huge directory stops at the entry bound and warns (D-278)', async () => {
    const huge = Array.from({ length: COPY_SUFFIX_SCAN_MAX_ENTRIES + 1 }, (_, index) => `n${index}`);
    const log: string[] = [];
    const names = await scanOutputTreeForCopySuffix(VIDEO_DIR, fakeIo({ [VIDEO_DIR]: huge }, log));
    // Names stop at the bound; the 10001 pushed children trip the bound at the
    // next loop iteration — the truncation is reported, never silent.
    expect(names).toHaveLength(COPY_SUFFIX_SCAN_MAX_ENTRIES);
    expect(log).toHaveLength(1);
    const line = JSON.parse(log[0]) as { event: string; payload: { visited: number; collected: number; encountered: number } };
    expect(line.event).toBe('copySuffix.scanTruncated');
    expect(line.payload).toMatchObject({ visited: 1, collected: COPY_SUFFIX_SCAN_MAX_ENTRIES, encountered: COPY_SUFFIX_SCAN_MAX_ENTRIES });
  });

  it('withCopySuffix: no media id or no [%(id)s] token leaves the request untouched', async () => {
    const claims = new Map<string, CopySuffixClaim>();
    const req = request(TEMPLATE);
    const noId = await withCopySuffix(record(null), req, fakeIo({}), claims);
    expect(noId).toBe(req); // identity — untouched
    expect(claims.size).toBe(0);

    const claims2 = new Map<string, CopySuffixClaim>();
    const plainReq = request('%(title)s.%(ext)s');
    const plain = await withCopySuffix(record(), plainReq, fakeIo({ [VIDEO_DIR]: ['old [vid].mp4'] }), claims2);
    expect(plain).toBe(plainReq);
    expect(claims2.size).toBe(0);
  });

  it('withCopySuffix: flat template — highest existing (n) + 1, claim reserved', async () => {
    const claims = new Map<string, CopySuffixClaim>();
    const effective = await withCopySuffix(
      record(), request(TEMPLATE),
      fakeIo({ [VIDEO_DIR]: ['[vid].mp4', '[vid]_(1).mp4'] }), claims,
    );
    expect(effective.paths.outputTemplate).toBe('%(title)s [%(id)s]_(2).%(ext)s');
    expect(claims.get('t1')).toEqual({ dir: VIDEO_DIR, mediaId: 'vid', suffix: '_(2)' });
  });

  it('withCopySuffix: first duplicate takes _(1)', async () => {
    const claims = new Map<string, CopySuffixClaim>();
    const effective = await withCopySuffix(
      record(), request(TEMPLATE),
      fakeIo({ [VIDEO_DIR]: ['[vid].mp4'] }), claims,
    );
    expect(effective.paths.outputTemplate).toBe('%(title)s [%(id)s]_(1).%(ext)s');
    expect(claims.get('t1')?.suffix).toBe('_(1)');
  });

  it('withCopySuffix: an empty output dir still reserves the honest empty claim', async () => {
    const claims = new Map<string, CopySuffixClaim>();
    const req = request(TEMPLATE);
    const effective = await withCopySuffix(
      record(), req, fakeIo({ [VIDEO_DIR]: [] }), claims,
    );
    expect(effective).toBe(req); // nothing to rename — identity return
    // D-237: the reservation exists from the first attempt on, so a twin
    // started right after this one sees the collision coming.
    expect(claims.get('t1')).toEqual({ dir: VIDEO_DIR, mediaId: 'vid', suffix: '' });
  });

  it('withCopySuffix: a RUNNING twin\'s claim joins the scan (D-237, disk-blind)', async () => {
    const claims = new Map<string, CopySuffixClaim>([
      ['t2', { dir: VIDEO_DIR, mediaId: 'vid', suffix: '_(1)' }],
    ]);
    const effective = await withCopySuffix(
      record(), request(TEMPLATE),
      fakeIo({}), claims, // empty disk — the twin's partials are invisible to readdir
    );
    expect(effective.paths.outputTemplate).toBe('%(title)s [%(id)s]_(2).%(ext)s');
    expect(claims.get('t1')?.suffix).toBe('_(2)');
  });

  it('withCopySuffix: a separator template descends into the subtree (D-273)', async () => {
    const claims = new Map<string, CopySuffixClaim>();
    const effective = await withCopySuffix(
      record(), request('Sub/%(title)s [%(id)s].%(ext)s'),
      fakeIo({
        [VIDEO_DIR]: ['Sub', 'other.mp4'],
        [`${VIDEO_DIR}/Sub`]: ['[vid].mp4'],
      }), claims,
    );
    expect(effective.paths.outputTemplate).toBe('Sub/%(title)s [%(id)s]_(1).%(ext)s');
    expect(claims.get('t1')?.suffix).toBe('_(1)');
  });

  it('withCopySuffix: the D-275 categorized switches trigger the tree scan on a flat template', async () => {
    const claims = new Map<string, CopySuffixClaim>();
    const effective = await withCopySuffix(
      record(), request(TEMPLATE, { subdirByExtractor: true, subdirByPlaylist: true }),
      fakeIo({ [VIDEO_DIR]: ['Generic'], [`${VIDEO_DIR}/Generic`]: ['[vid].mp4'] }), claims,
    );
    // The request template itself is flat — only the switch makes the walk
    // see the categorized subdir the plan's `-o` prefix will actually write.
    expect(effective.paths.outputTemplate).toBe('%(title)s [%(id)s]_(1).%(ext)s');
    expect(claims.get('t1')?.suffix).toBe('_(1)');
  });

  it('withCopySuffix: audio downloads scan the audio dir, not the video dir', async () => {
    const claims = new Map<string, CopySuffixClaim>();
    const req = request(TEMPLATE);
    const audioReq: DownloadRequest = { ...req, format: { ...req.format, extractAudio: true } };
    const effective = await withCopySuffix(
      record(), audioReq,
      fakeIo({ [AUDIO_DIR]: ['[vid].mp4'], [VIDEO_DIR]: ['[vid].mp4', '[vid]_(1).mp4', '[vid]_(2).mp4'] }), claims,
    );
    // Audio dir holds one copy → _(1); the busy video dir is never consulted.
    expect(effective.paths.outputTemplate).toBe('%(title)s [%(id)s]_(1).%(ext)s');
    expect(claims.get('t1')).toEqual({ dir: AUDIO_DIR, mediaId: 'vid', suffix: '_(1)' });
  });

  it('withCopySuffix: a template without %(ext)s claims the honest empty suffix', async () => {
    const claims = new Map<string, CopySuffixClaim>();
    const effective = await withCopySuffix(
      record(), request('%(title)s [%(id)s]'), // no %(ext)s — applyCopySuffix returns null
      fakeIo({ [VIDEO_DIR]: ['[vid].mp4'] }), claims,
    );
    // The rendered name would be the BASE name — the reservation must claim ''
    // so the next twin still sees a collision.
    expect(effective.paths.outputTemplate).toBe('%(title)s [%(id)s]');
    expect(claims.get('t1')).toEqual({ dir: VIDEO_DIR, mediaId: 'vid', suffix: '' });
  });
});
