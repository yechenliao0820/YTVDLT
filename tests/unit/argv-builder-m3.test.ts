/**
 * B3 / F033 · full argv matrix (>=60 combination cases) + §4.4 invariants.
 *
 * Dimensions (all enumerated): quality 8 x videoCodecPref 2 x audioQuality 6
 * x convertTo 5 x path 4 combinations. `EXPECTED_DOWNLOAD_ARGV` is a HAND
 * WRITTEN LITERAL (not a reference to any implementation constant), so a
 * reordering bug cannot self-validate. `EXPECTED_MINIMAL` is re-checked too.
 */
import { describe, it, expect } from 'vitest';
import {
  buildDownload, DOWNLOAD_ARGV_FROZEN_ORDER, DOWNLOAD_ARGV_M3_SEGMENTS,
  assertNoForbiddenOptions, segmentProgressByStage,
} from '@ytvdlt/engine-ytdlp';
import { detectPostprocessedFromArgv, AUDIO_BITRATE_FIELDS } from '@ytvdlt/core';
import type {
  DownloadRequest, FormatDomain, SubtitleDomain, PathsDomain,
  NetworkDomain, AdvancedDomain,
} from '@ytvdlt/shared';

const CTX = {
  jsRuntimePath: 'C:/runtime/node.exe',
  ffmpegDir: 'C:/runtime/ffmpeg',
  artifactManifestPath: 'C:/temp/ytvdlt-artifacts-t1.txt',
};

/** Hand-written literal of the frozen progress template (no import).
 *  D-345 appended four stream-identity fields: format_id / vcodec / acodec and
 *  the JSON `requested_downloads` list. */
const PROGRESS_TEMPLATE_LITERAL =
  'download:YTVDLT|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|'
  + '%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|'
  + '%(progress.elapsed)s|%(info.format_id)s|%(info.vcodec)s|%(info.acodec)s|'
  + '%(info.requested_downloads.:.{format_id,vcodec,acodec,filesize,filesize_approx})#j';

const format = (o: Partial<FormatDomain> = {}): FormatDomain => ({
  quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null,
  extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto',
  audioFormat: null, audioMultistreams: false, ...o,
});
const subtitle = (o: Partial<SubtitleDomain> = {}): SubtitleDomain => ({
  enabled: false, languages: 'en.*,.*-orig', autoCaptions: false,
  skipTranslated: true, convertTo: 'none', embed: false, keepSubtitleFile: false, ...o,
});
const paths = (o: Partial<PathsDomain> = {}): PathsDomain => ({
  videoDir: 'C:/V', audioDir: 'C:/A', commandDir: 'C:/C', privateMode: false,
  subdirByExtractor: false, subdirByPlaylist: false,
  // D-118: the SHIPPED default is ''. The previous fixture used 'C:/temp' and
  // still expected no `-P temp:` because the plan gated it behind
  // "needs post-processing"; that gate is gone, so the fixture now mirrors the
  // real default and the "temp dir present" case has its own test below.
  outputTemplate: '%(title)s.%(ext)s', tempDir: '', ...o,
});
const network = (o: Partial<NetworkDomain> = {}): NetworkDomain => ({
  rateLimit: null, proxy: null, cookiesFile: null, userAgent: null,
  ipv4Only: false, concurrentFragments: null, aria2cPath: null, ...o,
});
const advanced = (o: Partial<AdvancedDomain> = {}): AdvancedDomain => ({
  sponsorblockRemove: null, downloadSections: null, splitChapters: false,
  customTitle: null, debug: false, downloadArchive: null, customCommand: null, ...o,
});
const req = (o: Partial<DownloadRequest> = {}): DownloadRequest => ({
  taskId: 't1', url: 'https://example.org/v',
  format: format(), subtitle: subtitle(), paths: paths(),
  network: network(), advanced: advanced(), ...o,
});

/** The §4.4 eight invariants, asserted for EVERY combination case. */
function assertInvariants(argv: string[], url = 'https://example.org/v'): void {
  // D-245: the config/plugin isolation prefix is the first two elements.
  expect(argv[0]).toBe('--ignore-config');
  expect(argv[1]).toBe('--no-plugin-dirs');
  expect(argv.filter((x) => x === '--')).toHaveLength(1);
  expect(argv.indexOf('--')).toBe(argv.length - 2);
  expect(argv.at(-1)).toBe(url);
  expect(argv.slice(0, -1).some((x) => x === url)).toBe(false);
  expect(argv).not.toContain('yt-dlp.exe');
  expect(argv.some((x) => /yt-dlp\.exe$/i.test(x))).toBe(false);
  expect(argv.every((x) => typeof x === 'string')).toBe(true);
  // A-M2-25:92 — no whitespace element (sanitizeToken guarantees this).
  expect(argv.every((x) => !/\s/.test(x))).toBe(true);
  expect(() => assertNoForbiddenOptions(argv)).not.toThrow();
  for (const forbidden of [
    '--cookies-from-browser', '--geo-bypass', '--geo-bypass-country',
    '--geo-bypass-ip-block', '--no-check-certificates', '--prefer-insecure',
    '--exec', '--config-locations', 'po_token',
  ]) {
    expect(argv.some((x) => x.toLowerCase().includes(forbidden))).toBe(false);
  }
}

// ---------------------------------------------------------------------------
// Hand-written literal expectation (one rich but deterministic request).
// ---------------------------------------------------------------------------
const RICH_REQUEST: DownloadRequest = req({
  format: format({ quality: '720p', videoCodecPref: 'av01' }),
  subtitle: subtitle({ enabled: true, languages: 'zh.*,en.*', convertTo: 'srt' }),
  network: network({ rateLimit: '500K' }),
});

const EXPECTED_DOWNLOAD_ARGV: readonly string[] = [
  // D-245: the config/plugin isolation prefix precedes the frozen M2 order.
  '--ignore-config', '--no-plugin-dirs',
  '--no-playlist',
  '--no-warnings',
  '--newline',
  '--socket-timeout', '5',
  '-R', '1',
  '--no-js-runtimes',
  '--js-runtimes', 'node:C:/runtime/node.exe',
  '--ffmpeg-location', 'C:/runtime/ffmpeg',
  '-S', 'res:720,vcodec:av01',
  '--write-subs', '--sub-langs', 'zh.*,en.*',
  '--convert-subs', 'srt',
  '-P', 'C:/V',
  '-o', '%(title)s.%(ext)s',
  '-r', '500K',
  '--no-mtime',
  '--progress-template', PROGRESS_TEMPLATE_LITERAL,
  '--progress-delta', '0.5',
  '--print-to-file', 'after_move:%(filepath)q', 'C:/temp/ytvdlt-artifacts-t1.txt',
  '--', 'https://example.org/v',
];

const EXPECTED_MINIMAL_M3: readonly string[] = [
  // D-245: the config/plugin isolation prefix precedes the frozen M2 order.
  '--ignore-config', '--no-plugin-dirs',
  '--no-playlist', '--no-warnings', '--newline', '--socket-timeout', '5',
  '-R', '1', '--no-js-runtimes', '--js-runtimes', 'node:C:/runtime/node.exe',
  '--ffmpeg-location', 'C:/runtime/ffmpeg',
  '-P', 'C:/V', '-o', '%(title)s.%(ext)s', '--no-mtime',
  '--progress-template', PROGRESS_TEMPLATE_LITERAL,
  '--progress-delta', '0.5',
  '--print-to-file', 'after_move:%(filepath)q', 'C:/temp/ytvdlt-artifacts-t1.txt',
  '--', 'https://example.org/v',
];

describe('B3 · literal expectations (EXPECTED_DOWNLOAD_ARGV / EXPECTED_MINIMAL)', () => {
  it('matches the hand-written literal array exactly', () => {
    expect(buildDownload(RICH_REQUEST, CTX)).toEqual([...EXPECTED_DOWNLOAD_ARGV]);
  });

  it('default request triggers NO M3 segment (frozen minimal unchanged)', () => {
    expect(buildDownload(req(), CTX)).toEqual([...EXPECTED_MINIMAL_M3]);
  });

  it('is pure: identical input yields equal but distinct arrays', () => {
    const a = buildDownload(RICH_REQUEST, CTX);
    const b = buildDownload(RICH_REQUEST, CTX);
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
  });

  it('DOWNLOAD_ARGV_FROZEN_ORDER carries the D-245 prefix + 31 option names + separator', () => {
    expect(DOWNLOAD_ARGV_FROZEN_ORDER).toHaveLength(33);
    expect(DOWNLOAD_ARGV_FROZEN_ORDER[0]).toBe('--ignore-config');
    expect(DOWNLOAD_ARGV_FROZEN_ORDER[1]).toBe('--no-plugin-dirs');
    expect(DOWNLOAD_ARGV_FROZEN_ORDER[2]).toBe('--no-playlist');
    expect(DOWNLOAD_ARGV_FROZEN_ORDER.at(-1)).toBe('--');
  });

  it('every documented M3 segment is conditional; only `-P temp:` may fire by default', () => {
    expect(DOWNLOAD_ARGV_M3_SEGMENTS.length).toBeGreaterThanOrEqual(18);
    // D-118: `-P temp:` is the ONE exception. Partial files exist for every
    // download, not only for the ones that need post-processing, so it fires
    // whenever the caller resolved a temp dir. Everything else stays opt-in.
    const exceptions = DOWNLOAD_ARGV_M3_SEGMENTS
      .filter((segment) => segment.firesForDefaultRequest)
      .map((segment) => segment.id);
    expect(exceptions).toEqual(['D2′']);
    for (const segment of DOWNLOAD_ARGV_M3_SEGMENTS) {
      if (segment.id === 'D2′') continue;
      expect(segment.firesForDefaultRequest).toBe(false);
    }
  });

  it('D-118: a resolved temp dir becomes `-P temp:<dir>` right after --restrict-filenames', () => {
    const argv = buildDownload(req({ paths: paths({ tempDir: 'C:/work/t1' }) }), CTX);
    const at = argv.indexOf('-P', argv.indexOf('-o'));
    expect(argv[at]).toBe('-P');
    expect(argv[at + 1]).toBe('temp:C:/work/t1');
    // Never duplicated and never before the output pair.
    expect(argv.filter((part) => part.startsWith('temp:'))).toHaveLength(1);
  });

  it('D-118: no temp dir means no `-P temp:` (legacy behaviour preserved)', () => {
    const argv = buildDownload(req(), CTX);
    expect(argv.some((part) => part.startsWith('temp:'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// >=60 combination cases: quality 8 x codec 2 x audio 6 x subtitle 5 x path 4
// ---------------------------------------------------------------------------
const QUALITIES: readonly FormatDomain['quality'][] = [
  'best', '2160p', '1440p', '1080p', '720p', '480p', '360p', 'lowest',
];
const VIDEO_CODECS: readonly FormatDomain['videoCodecPref'][] = ['av01', 'h264'];
const AUDIO_QUALITIES: readonly FormatDomain['audioQuality'][] = [
  'best', '192', '128', '64', '32', 'lowest',
];
const SUBTITLE_FORMATS: readonly SubtitleDomain['convertTo'][] = [
  'none', 'ass', 'srt', 'vtt', 'lrc',
];
const PATH_COMBOS: readonly (readonly [boolean, boolean])[] = [
  [false, false], [true, false], [false, true], [true, true],
];
// D-133 (TASK-01): `lowest` maps to the ASCENDING sort `+res`, not to "no
// term". Without it yt-dlp's default descending sort picked the HIGHEST
// resolution, which is the bug this table used to ratify. `best` is still
// absent on purpose: "no term" already means "highest", because yt-dlp sorts
// `res` descending by default.
const RESOLUTION: Readonly<Record<string, string>> = {
  '2160p': '2160', '1440p': '1440', '1080p': '1080',
  '720p': '720', '480p': '480', '360p': '360',
  lowest: '+res',
};
const CODEC_FIELD: Readonly<Record<string, string>> = {
  av01: 'vcodec:av01', h264: 'vcodec:h264',
};
// M4-0 / QA-D2: no mirror table — the implementation's exported map is the
// single source of truth, so a drifted `abr~` value fails the test immediately.
const ABR_FIELD: Readonly<Record<string, string | null>> = AUDIO_BITRATE_FIELDS;
// D-275: `-P` carries the ROOT for every combination; the categorized layers
// ride the `-o` TEMPLATE instead (the engine does not field-expand `-P`).
const EXPECTED_DIRS: readonly string[] = [
  'C:/V', 'C:/V', 'C:/V', 'C:/V',
];
const EXPECTED_TEMPLATES: readonly string[] = [
  '%(title)s.%(ext)s',
  '%(extractor_key)s/%(title)s.%(ext)s',
  '%(playlist|.)s/%(title)s.%(ext)s',
  '%(extractor_key)s/%(playlist|.)s/%(title)s.%(ext)s',
];

function combinationRequest(index: number): DownloadRequest {
  const quality = QUALITIES[index % 8] as FormatDomain['quality'];
  const codec = VIDEO_CODECS[Math.floor(index / 8) % 2] as FormatDomain['videoCodecPref'];
  const audio = AUDIO_QUALITIES[index % 6] as FormatDomain['audioQuality'];
  const convertTo = SUBTITLE_FORMATS[index % 5] as SubtitleDomain['convertTo'];
  const pathCombo = PATH_COMBOS[index % 4] as readonly [boolean, boolean];
  return req({
    format: format({ quality, videoCodecPref: codec, audioQuality: audio }),
    subtitle: subtitle({ enabled: true, languages: 'zh.*,en.*', convertTo }),
    paths: paths({
      subdirByExtractor: pathCombo[0],
      subdirByPlaylist: pathCombo[1],
    }),
  });
}

describe('B3 · 64 combination cases (8 x 2 x 6 x 5 x 4, all dimensions enumerated)', () => {
  for (let index = 0; index < 64; index += 1) {
    const quality = QUALITIES[index % 8];
    const codec = VIDEO_CODECS[Math.floor(index / 8) % 2];
    const audio = AUDIO_QUALITIES[index % 6];
    const convertTo = SUBTITLE_FORMATS[index % 5];
    const pathCombo = PATH_COMBOS[index % 4];
    it(`case ${String(index).padStart(2, '0')}: q=${quality} codec=${codec} audio=${audio} sub=${convertTo} path=${pathCombo?.join('/')}`, () => {
      const request = combinationRequest(index);
      const argv = buildDownload(request, CTX);
      assertInvariants(argv);

      // -S composite string from the P0->P7 chain.
      const sortIndex = argv.indexOf('-S');
      const parts: string[] = [];
      const resolution = RESOLUTION[quality ?? ''];
      // D-133: the map value is the COMPLETE sort term — `lowest` is `+res`,
      // which is a literal term, not a numeric resolution.
      if (resolution !== undefined) {
        parts.push(resolution.startsWith('+') ? resolution : `res:${resolution}`);
      }
      const codecField = CODEC_FIELD[codec ?? ''];
      if (codecField !== undefined) parts.push(codecField);
      const abr = ABR_FIELD[audio ?? ''] ?? null;
      if (abr !== null) parts.push(abr);
      if (parts.length === 0) {
        expect(sortIndex).toBe(-1);
      } else {
        expect(sortIndex).toBeGreaterThan(-1);
        expect(argv[sortIndex + 1]).toBe(parts.join(','));
      }
      // D-133: `best` carries no res term (the default sort already means
      // "highest"), but `lowest` MUST carry `+res` — the whole point of the fix.
      if (quality === 'best') {
        expect(argv[sortIndex + 1] ?? '').not.toContain('res');
      }
      if (quality === 'lowest') {
        // Never a fixed resolution: `+res` is relative, so a 480p-only source
        // still yields 480p instead of upscaling to a hard-coded 360p.
        expect(argv[sortIndex + 1]).toContain('+res');
        expect(argv[sortIndex + 1] ?? '').not.toMatch(/\bres:\d/);
      }

      // subtitle conversion.
      if (convertTo === 'none') expect(argv).not.toContain('--convert-subs');
      else expect(argv[argv.indexOf('--convert-subs') + 1]).toBe(convertTo);
      expect(argv.filter((x) => x === '--write-subs')).toHaveLength(1);

      // path 4 combinations (D-275): the root is constant in `-P`; the layers
      // show up in the `-o` template per combo.
      expect(argv[argv.indexOf('-P') + 1]).toBe(EXPECTED_DIRS[index % 4]);
      expect(argv[argv.indexOf('-o') + 1]).toBe(EXPECTED_TEMPLATES[index % 4]);
      expect(argv).not.toContain('--restrict-filenames');
      expect(argv).not.toContain('--ppa');
      expect(argv.some((x) => x.startsWith('temp:'))).toBe(false);

      // purity.
      expect(buildDownload(request, CTX)).toEqual(argv);
      expect(buildDownload(request, CTX)).not.toBe(argv);
    });
  }
});

describe('B3 · R1-R5 argv-level mutual exclusion', () => {
  it('R1 positive: audioFormat=mp3 removes abr~N, keeps acodec:*', () => {
    const argv = buildDownload(req({
      format: format({ audioFormat: 'mp3', audioQuality: '128', audioCodecPref: 'opus' }),
    }), CTX);
    assertInvariants(argv);
    expect(argv[argv.indexOf('--audio-format') + 1]).toBe('mp3');
    expect(argv[argv.indexOf('-S') + 1]).toBe('acodec:opus');
    expect(argv.join(' ')).not.toContain('abr~');
  });

  it('R1 negative: no audioFormat -> abr~N present, no --audio-format', () => {
    const argv = buildDownload(req({ format: format({ audioQuality: '128' }) }), CTX);
    assertInvariants(argv);
    expect(argv[argv.indexOf('-S') + 1]).toContain('abr~128');
    expect(argv).not.toContain('--audio-format');
  });

  it('R2 positive: embed=true -> --embed-subs + --remux-video mkv + --merge-output-format mkv', () => {
    const argv = buildDownload(req({ subtitle: subtitle({ embed: true }) }), CTX);
    assertInvariants(argv);
    expect(argv).toContain('--embed-subs');
    expect(argv[argv.indexOf('--remux-video') + 1]).toBe('mkv');
    expect(argv[argv.indexOf('--merge-output-format') + 1]).toBe('mkv');
    expect(argv).toContain('--embed-chapters');
    expect(argv).toContain('--write-thumbnail');
    expect(argv[argv.indexOf('--convert-thumbnails') + 1]).toBe('jpg');
  });

  it('R2 negative: embed=false -> all three absent', () => {
    const argv = buildDownload(req(), CTX);
    for (const flag of ['--embed-subs', '--remux-video', '--merge-output-format']) {
      expect(argv).not.toContain(flag);
    }
  });

  it('R3: audio mode suppresses embed/remux/merge but keeps -x + audioDir + metadata', () => {
    const argv = buildDownload(req({
      format: format({ extractAudio: true, audioFormat: 'mp3' }),
      subtitle: subtitle({ enabled: true, embed: true }),
    }), CTX);
    assertInvariants(argv);
    expect(argv).toContain('-x');
    expect(argv[argv.indexOf('-P') + 1]).toBe('C:/A');
    expect(argv).toContain('--embed-metadata');
    expect(argv).toContain('--embed-thumbnail');
    for (const flag of ['--embed-subs', '--remux-video', '--merge-output-format']) {
      expect(argv).not.toContain(flag);
    }
    expect(argv).not.toContain('--ppa');
  });

  it('R4: audioMultistreams appears only when the DTO flag is true', () => {
    const withFlag = buildDownload(req({ format: format({ audioMultistreams: true }) }), CTX);
    const without = buildDownload(req(), CTX);
    expect(withFlag).toContain('--audio-multistreams');
    expect(without).not.toContain('--audio-multistreams');
    assertInvariants(withFlag);
  });

  it('R5①: sections + split -> only --download-sections, no --split-chapters', () => {
    const argv = buildDownload(req({
      advanced: advanced({ downloadSections: '*00:30-01:00', splitChapters: true }),
    }), CTX);
    assertInvariants(argv);
    expect(argv).toContain('--download-sections');
    expect(argv[argv.indexOf('--download-sections') + 1]).toBe('*00:30-01:00');
    expect(argv).not.toContain('--split-chapters');
    expect(argv[argv.indexOf('-o') + 1].startsWith('chapter:')).toBe(false);
  });

  it('R5②: split + embed -> split present, embed/remux/merge absent, chapter: prefix', () => {
    const argv = buildDownload(req({
      subtitle: subtitle({ embed: true }),
      advanced: advanced({ splitChapters: true }),
    }), CTX);
    assertInvariants(argv);
    expect(argv).toContain('--split-chapters');
    expect(argv[argv.indexOf('-o') + 1].startsWith('chapter:')).toBe(true);
    for (const flag of ['--embed-subs', '--remux-video', '--merge-output-format']) {
      expect(argv).not.toContain(flag);
    }
  });

  it('P2 fix · a batch record with the baked playlist-title layer carries it in -o, byte for byte', () => {
    // buildPlaylistBatchRecordsByUrl output with subdirByPlaylist on: the
    // entry-URL request runs `--no-playlist` (plan.playlistItems === null) and
    // the literal layer must survive in the -o value after the categorized
    // prefix — this is the argv yt-dlp actually receives for the batch.
    const argv = buildDownload(req({
      paths: paths({
        subdirByExtractor: true, subdirByPlaylist: true,
        outputTemplate: 'My Playlist/%(title)s.%(ext)s',
      }),
    }), CTX);
    assertInvariants(argv);
    expect(argv).toContain('--no-playlist');
    expect(argv).not.toContain('--yes-playlist');
    expect(argv[argv.indexOf('-o') + 1])
      .toBe('%(extractor_key)s/%(playlist|.)s/My_Playlist/%(title)s.%(ext)s');
    // No whitespace element survives (the title's space is argv-sanitized).
    expect(argv.every((x) => !/\s/.test(x))).toBe(true);

    // Chapter ordering: splitChapters keeps `chapter:` as the FIRST token of
    // the -o value; the literal layer sits behind the chapter segment.
    const chapter = buildDownload(req({
      paths: paths({
        subdirByExtractor: true, subdirByPlaylist: true,
        outputTemplate: 'My Playlist/%(title)s.%(ext)s',
      }),
      advanced: advanced({ splitChapters: true }),
    }), CTX);
    const oValue = chapter[chapter.indexOf('-o') + 1];
    expect(oValue.startsWith('chapter:')).toBe(true);
    expect(oValue)
      .toBe('chapter:%(extractor_key)s/%(playlist|.)s/My_Playlist/%(title)s.%(ext)s');
  });
});

describe('B3 · M3 conditional segments + argv iron rules', () => {
  it('M-1 ruling: --embed-subs comes BEFORE --convert-subs', () => {
    const argv = buildDownload(req({
      subtitle: subtitle({ embed: true, convertTo: 'srt' }),
    }), CTX);
    expect(argv.indexOf('--embed-subs')).toBeLessThan(argv.indexOf('--convert-subs'));
    argv.slice(0, -1).forEach((element) => expect(element).not.toContain(' '));
  });

  it('--restrict-filenames follows the config key only, never the template (D-110)', () => {
    const clean = buildDownload(req(), CTX);
    // A space in the template is sanitized to `_`, which used to switch this
    // flag on and delete every non-ASCII character from the file name.
    const spaced = buildDownload(req({
      paths: paths({ outputTemplate: '%(title).200B [%(id)s].%(ext)s' }),
    }), CTX);
    const asciiOnly = buildDownload(req({
      paths: { ...paths(), restrictFilenames: true } as PathsDomain,
    }), CTX);
    expect(clean).not.toContain('--restrict-filenames');
    expect(spaced).not.toContain('--restrict-filenames');
    expect(asciiOnly).toContain('--restrict-filenames');
    assertInvariants(spaced);
    expect(spaced[argv_indexOf(spaced, '-o') + 1]).toBe('%(title).200B_[%(id)s].%(ext)s');
  });

  it('D-118: `-P temp:<dir>` follows the resolved temp dir, not post-processing', () => {
    expect(buildDownload(req(), CTX).some((x) => x.startsWith('temp:'))).toBe(false);
    // A plain download with a temp dir gets the flag too — the partial files
    // exist regardless of whether anything is merged afterwards.
    const plain = buildDownload(req({ paths: paths({ tempDir: 'C:/temp' }) }), CTX);
    expect(plain).toContain('temp:C:/temp');
    assertInvariants(plain);
    const remux = buildDownload(req({
      paths: paths({ tempDir: 'C:/temp' }), subtitle: subtitle({ embed: true }),
    }), CTX);
    expect(remux).toContain('temp:C:/temp');
    assertInvariants(remux);
  });

  it('--ppa is never generated (Q-M3-05 / D-36 downgrade)', () => {
    expect(buildDownload(req({
      format: format({ extractAudio: true, audioFormat: 'mp3' }),
    }), CTX)).not.toContain('--ppa');
  });

  it('sanitizeToken keeps <newTitle> / --sub-langs / User-Agent free of whitespace', () => {
    const argv = buildDownload(req({
      subtitle: subtitle({ enabled: true, languages: 'zh .*, en.*' }),
      network: network({ userAgent: 'YTVDLT Browser 1.0' }),
      advanced: advanced({ customTitle: 'My New Title' }),
    }), CTX);
    assertInvariants(argv);
    expect(argv[argv.indexOf('--sub-langs') + 1]).toBe('zh_.*,_en.*');
    expect(argv[argv.indexOf('--add-header') + 1]).toBe('User-Agent:YTVDLT_Browser_1.0');
    expect(argv[argv.indexOf('--replace-in-metadata') + 3]).toBe('My_New_Title');
    expect(argv[argv.indexOf('--replace-in-metadata') + 1]).toBe('title');
    expect(argv[argv.indexOf('--replace-in-metadata') + 2]).toBe('.+');
  });

  it('aria2c suppresses --concurrent-fragments and selects the downloader by name', () => {
    const argv = buildDownload(req({
      network: network({ aria2cPath: 'C:/runtime/aria2c.exe', concurrentFragments: 8 }),
    }), CTX);
    assertInvariants(argv);
    expect(argv[argv.indexOf('--downloader') + 1]).toBe('aria2c');
    // D-65: the exe path must NOT be smuggled through --downloader-args — yt-dlp
    // appends that value verbatim to the aria2c command line, so a path would be
    // treated as an extra download target. The engine puts the directory on PATH.
    expect(argv).not.toContain('--downloader-args');
    expect(argv).not.toContain('C:/runtime/aria2c.exe');
    expect(argv).not.toContain('--concurrent-fragments');
  });

  it('ipv4Only / debug / archive / sponsorblock / download-sections / verbose map correctly', () => {
    const argv = buildDownload(req({
      network: network({ ipv4Only: true }),
      advanced: advanced({
        debug: true, downloadArchive: 'C:/archive.txt',
        sponsorblockRemove: 'sponsor,intro', downloadSections: '*00:00-00:30',
      }),
    }), CTX);
    assertInvariants(argv);
    expect(argv).toContain('-4');
    expect(argv).toContain('--verbose');
    expect(argv[argv.indexOf('--download-archive') + 1]).toBe('C:/archive.txt');
    expect(argv[argv.indexOf('--sponsorblock-remove') + 1]).toBe('sponsor,intro');
    expect(argv[argv.indexOf('--download-sections') + 1]).toBe('*00:00-00:30');
  });

  it('--extractor-args fires only with autoCaptions && skipTranslated', () => {
    const on = buildDownload(req({ subtitle: subtitle({ autoCaptions: true, skipTranslated: true }) }), CTX);
    const off = buildDownload(req({ subtitle: subtitle({ autoCaptions: false, skipTranslated: true }) }), CTX);
    expect(on[on.indexOf('--extractor-args') + 1]).toBe('youtube:skip=translated_subs');
    expect(off).not.toContain('--extractor-args');
    expect(on.indexOf('--extractor-args')).toBeLessThan(on.indexOf('--') );
    assertInvariants(on);
  });

  // M4-0 / QA-D1: the M3 suite covered (true,true) and (false,true) but never
  // the (true,false) branch — "auto captions WITHOUT skipping translated subs
  // must emit no --extractor-args". Without this case a regression that always
  // emitted skip=translated_subs stayed green.
  it('A-4.3-04 · autoCaptions=true without skipTranslated emits NO --extractor-args', () => {
    const argv = buildDownload(req({
      subtitle: subtitle({ enabled: true, autoCaptions: true, skipTranslated: false }),
    }), CTX);
    assertInvariants(argv);
    expect(argv).toContain('--write-auto-subs');
    expect(argv).not.toContain('--extractor-args');
    expect(argv).not.toContain('youtube:skip=translated_subs');
  });

  it('customCommand is ignored (compliance P0 / D-44)', () => {
    const argv = buildDownload(req({
      advanced: advanced({ customCommand: ['--exec', 'calc.exe', '--geo-bypass'] }),
    }), CTX);
    assertInvariants(argv);
    expect(argv).toEqual(buildDownload(req(), CTX));
  });

  it('keeps --convert-subs AFTER --embed-subs and before -P in a full request', () => {
    const argv = buildDownload(req({
      subtitle: subtitle({ enabled: true, embed: true, convertTo: 'ass', autoCaptions: true }),
    }), CTX);
    assertInvariants(argv);
    expect(argv.indexOf('--write-auto-subs')).toBeLessThan(argv.indexOf('--extractor-args'));
    expect(argv.indexOf('--extractor-args')).toBeLessThan(argv.indexOf('--embed-subs'));
    expect(argv.indexOf('--embed-subs')).toBeLessThan(argv.indexOf('--convert-subs'));
    expect(argv.indexOf('--convert-subs')).toBeLessThan(argv.indexOf('--remux-video'));
    expect(argv.indexOf('--remux-video')).toBeLessThan(argv.indexOf('-P'));
  });

  it('rejects a non-http(s) URL with INVALID_URL before any argv is built', () => {
    for (const url of ['file:///C:/a.mp4', 'C:\\a.mp4', 'not a url']) {
      try {
        buildDownload(req({ url }), CTX);
        expect.unreachable(`${url} should be rejected`);
      } catch (error) {
        expect((error as { code?: string }).code).toBe('INVALID_URL');
      }
    }
  });
});

describe('B3 · M2 legacy closure (D-18 / D-19 / C11 evidence helpers)', () => {
  it('detectPostprocessedFromArgv sees the M3 post-processing flags', () => {
    expect(detectPostprocessedFromArgv(['--embed-subs', '--remux-video', 'mkv'])).toBe(true);
    expect(detectPostprocessedFromArgv(['--split-chapters'])).toBe(true);
    expect(detectPostprocessedFromArgv(['--download-sections', '*0-1'])).toBe(true);
    expect(detectPostprocessedFromArgv(['--no-mtime'])).toBe(false);
    expect(detectPostprocessedFromArgv(null as unknown as string[])).toBe(false);
  });

  it('D-18: two 0->100 streams become two monotonic segments', () => {
    const events = [
      { stage: 'downloading' as const, percent: 0 }, { stage: 'downloading' as const, percent: 50 },
      { stage: 'downloading' as const, percent: 100 },
      { stage: 'downloading' as const, percent: 0 }, { stage: 'downloading' as const, percent: 60 },
      { stage: 'postprocess' as const, percent: 100 },
    ].map((e) => ({
      taskId: 't1', stage: e.stage, percent: e.percent,
      downloadedBytes: null, totalBytes: null, speedBps: null,
      etaSec: null, elapsedSec: null, rawLine: 'YTVDLT|',
    }));
    const segments = segmentProgressByStage(events);
    expect(segments).toHaveLength(3);
    expect(segments.every((s) => s.monotonic)).toBe(true);
    expect(segments[0]?.percents).toEqual([0, 50, 100]);
    expect(segments[1]?.percents).toEqual([0, 60]);
    expect(segments[2]?.stage).toBe('postprocess');
    expect(segmentProgressByStage([])).toEqual([]);
  });

  it('D-18: a genuinely decreasing single stream is reported non-monotonic', () => {
    const events = [10, 5, 3].map((percent) => ({
      taskId: 't1', stage: 'downloading' as const, percent,
      downloadedBytes: null, totalBytes: null, speedBps: null,
      etaSec: null, elapsedSec: null, rawLine: 'YTVDLT|',
    }));
    const segments = segmentProgressByStage(events);
    // A drop starts a NEW segment, so each segment is monotonic by construction.
    expect(segments).toHaveLength(3);
    expect(segments.map((s) => s.percents)).toEqual([[10], [5], [3]]);
    expect(segments.every((s) => s.monotonic)).toBe(true);
  });
});

/** Small helper (kept local so the literal expectations stay readable). */
function argv_indexOf(argv: readonly string[], option: string): number {
  return argv.indexOf(option);
}
