#!/usr/bin/env node
/**
 * YTVDLT M1 runtime fetcher.
 *
 * Usage:
 *   node scripts/fetch-runtime.mjs --only=ytdlp|node|ffmpeg|all
 *   node scripts/fetch-runtime.mjs --only=<key> --verify-only
 *   node scripts/fetch-runtime.mjs --finalize          (write/refresh manifest)
 *
 * Long downloads are intended to be launched as background tasks, one
 * `--only=<key>` at a time, then each verified with `--verify-only`.
 * Downloads land in `resources/.cache/` and are atomically placed into
 * `resources/runtime/win-x64/`. Binaries are NOT committed to git.
 */
import { readFile, writeFile, mkdir, rm, rename, readdir, stat } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { downloadFile, fileSize } from './lib/download.mjs';
import { sha256File, verifyAgainstSums } from './lib/hash.mjs';
import { listZipEntries, readZipEntry } from './lib/zip.mjs';
import {
  readManifest, writeManifest, upsertItem, verifyManifestOnDisk,
  buildItem, fromManifestPath, MANIFEST_FILENAME,
} from './lib/manifest.mjs';
import {
  pickYtdlpRelease, mergeLock, parseLatestTagFromLocation, isStrictYtdlpTag, lockedYtdlpRelease,
} from './lib/runtime-lock.mjs';

const execFileAsync = promisify(execFile);
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const RUNTIME_DIR = join(ROOT, 'resources', 'runtime', 'win-x64');
/** D-322: committed record of what each build actually fetched. */
const LOCK_PATH = join(ROOT, 'resources', 'runtime-lock.json');
const YTDLP_LATEST_REDIRECT_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest';
const YTDLP_LATEST_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const YTDLP_RELEASE_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/download';
const FFMPEG_DIR = join(RUNTIME_DIR, 'ffmpeg');
const CACHE_DIR = join(ROOT, 'resources', '.cache');
const MANIFEST_PATH = join(RUNTIME_DIR, MANIFEST_FILENAME);

// D-365: pinned fallback only. The manifest's yt-dlp version / sourceUrl /
// releaseTag come from `resources/runtime-lock.json`, never from these.
const YTDLP_TAG = '2026.10.26';
const YTDLP_EXPECTED_SIZE = 23_575_744;

const NODE_TAG = 'v24.22.2';
const NODE_ZIP_URL = `https://nodejs.org/dist/${NODE_TAG}/node-${NODE_TAG}-win-x64.zip`;
const NODE_ZIP_ENTRY = `node-${NODE_TAG}-win-x64/node.exe`;

// D-312: BtbN/FFmpeg-Builds was transferred to the FFmpeg-Builds org (old-slug
// release asset URLs now 404) AND renamed its builds (n9.0 dropped; master
// unversioned + n8.1/n9.1 version lines).
//
// D-330: the `latest` tag is a ROLLING POINTER — upstream re-publishes it every
// few hours. Measured 2026-12-08: `latest` was re-published at 13:58:31Z, the
// CI job fetched at 13:59:18Z and got DIFFERENT bytes, so the committed
// manifest (D-326) failed with `ffmpeg HASH_MISMATCH` for the third time. A
// committed hash can only be stable against an IMMUTABLE source, so the
// fetcher now pins a DATED autobuild tag. Dated tags are created once per
// build and are not re-uploaded; upstream keeps a long window of them (36
// dated tags on 2026-12-08, oldest 2025-01-31), so a pin survives months.
//
// Bumping the pin (a normal, deliberate step — not something CI does):
//   1. pick the newest dated tag from `releases?per_page=5`;
//   2. read its `ffmpeg-n9.1-*-win64-lgpl-shared-9.1.zip` name + size;
//   3. update FFMPEG_TAG / FFMPEG_PINNED_ASSET / FFMPEG_PINNED_SIZE below;
//   4. `node scripts/fetch-runtime.mjs --only=ffmpeg` then `--finalize`,
//      commit the manifest together with this file.
const FFMPEG_REPO = 'FFmpeg-Builds/FFmpeg-Builds';
const FFMPEG_TAG = 'autobuild-2026-12-08-12-40';
const FFMPEG_RELEASE_API = `https://api.github.com/repos/${FFMPEG_REPO}/releases/tags/${FFMPEG_TAG}`;
const FFMPEG_RELEASE_BASE = `https://github.com/${FFMPEG_REPO}/releases/download/${FFMPEG_TAG}`;
const FFMPEG_PINNED_ASSET = 'ffmpeg-n9.1-15-gf808c539ae-win64-lgpl-shared-9.1.zip';
const FFMPEG_PINNED_SIZE = 82_801_119;
// Version-line builds carry a git hash in the name under a dated tag
// (`…-n9.1-15-gf808c539ae-…`), the rolling tag spelled them `-n9.1-latest-…`;
// both forms stay accepted so a half-updated constant pair fails loudly at the
// asset lookup instead of silently picking the wrong build.
const FFMPEG_ASSET_PATTERN = /^ffmpeg-(?:n\d+\.\d+(?:-latest|-\d+-g[0-9a-f]+)|master-latest|N-\d+-g[0-9a-f]+)-win64-lgpl-shared(?:-\d+\.\d+)?\.zip$/;
const FFMPEG_SIZE_MIN = 50_000_000;
const FFMPEG_SIZE_MAX = 150_000_000;

function log(...args) { console.log(...args); }
function fail(message) { console.error(`[fetch-runtime] ERROR: ${message}`); process.exitCode = 3; }

function parseArgs(argv) {
  const args = { only: 'all', verifyOnly: false, finalize: false, latest: false, requireLatest: false };
  for (const raw of argv) {
    if (raw.startsWith('--only=')) args.only = raw.slice('--only='.length);
    else if (raw === '--verify-only') args.verifyOnly = true;
    else if (raw === '--finalize') args.finalize = true;
    else if (raw === '--latest') args.latest = true;
    else if (raw === '--require-latest') args.requireLatest = true;
    else if (raw === '--json') args.json = true;
  }
  return args;
}

/** Spawn a bundled binary with argv[] (never a shell string). */
async function probeVersion(exePath, argv) {
  const { stdout, stderr } = await execFileAsync(exePath, argv, {
    windowsHide: true, timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
  });
  const text = `${stdout || ''}${stderr || ''}`.trim();
  return text.split(/\r?\n/)[0] ?? '';
}

async function resolvePinnedRelease() {
  try {
    // D-313: shared runner IPs hit the unauthenticated GitHub API ceiling
    // (60 req/h) quickly — this step runs on every CI job. The token is read
    // from the inherited child env, never passed as argv, so it cannot leak
    // through a process listing. Absent locally: the header is simply omitted.
    const script = [
      "const h={'User-Agent':'YTVDLT-M1'};",
      "if(process.env.GITHUB_TOKEN)h.Authorization='Bearer '+process.env.GITHUB_TOKEN;",
      `fetch('${FFMPEG_RELEASE_API}',{headers:h})`,
      '.then(r=>r.json())',
      '.then(j=>process.stdout.write(JSON.stringify({tag:j.tag_name,published:j.published_at,name:j.name,assets:(j.assets||[]).map(a=>({name:a.name,size:a.size}))})))',
      ".catch(()=>process.stdout.write('{}'))",
    ].join('');
    const { stdout } = await execFileAsync(
      process.execPath,
      ['-e', script],
      { windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout || '{}');
    if (parsed && parsed.tag) return parsed;
  } catch { /* fall through to static URL */ }
  return null;
}

function ytdlpAssetUrl(tag, assetName = 'yt-dlp.exe') {
  return `${YTDLP_RELEASE_BASE}/${encodeURIComponent(tag)}/${assetName}`;
}

/** HEAD a release asset and read content-length; null when unavailable. */
async function headContentLength(url) {
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
      headers: { 'User-Agent': 'YTVDLT-M1' },
    });
    if (!response.ok) return null;
    const length = Number(response.headers.get('content-length') ?? 0);
    return Number.isFinite(length) && length > 0 ? length : null;
  } catch {
    return null;
  }
}

function ytdlpPayload(tag, sizeBytes) {
  if (!isStrictYtdlpTag(tag)) return null;
  return { tag, assets: sizeBytes === null ? [] : [{ name: 'yt-dlp.exe', size: sizeBytes }] };
}

/**
 * D-365: ask GitHub for the newest yt-dlp release.
 *   1) `releases/latest` → 302 Location (no API quota), tag must be a strict
 *      date tag; asset size comes from HEAD content-length;
 *   2) fallback: api.github.com/releases/latest with token (never in argv),
 *      checking `res.ok` before touching JSON, and HEAD when asset.size is
 *      absent too.
 * Any failure returns null/insufficient payload so pickYtdlpRelease records a
 * fallback — `--require-latest` then turns that into a hard failure (exit 3).
 */
async function resolveYtdlpLatest() {
  let locationTag = null;
  try {
    const response = await fetch(YTDLP_LATEST_REDIRECT_URL, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
      headers: { 'User-Agent': 'YTVDLT-M1' },
    });
    locationTag = parseLatestTagFromLocation(response.headers.get('location'));
    if (locationTag !== null) {
      const sizeBytes = await headContentLength(ytdlpAssetUrl(locationTag));
      if (sizeBytes !== null) return ytdlpPayload(locationTag, sizeBytes);
    }
  } catch { /* fall through to the API */ }

  try {
    const headers = { 'User-Agent': 'YTVDLT-M1', Accept: 'application/vnd.github+json' };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const response = await fetch(YTDLP_LATEST_API, {
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return locationTag === null ? null : ytdlpPayload(locationTag, null);
    const payload = await response.json();
    const apiTag = typeof payload?.tag_name === 'string' ? payload.tag_name.trim() : '';
    const tag = locationTag ?? apiTag;
    if (!isStrictYtdlpTag(tag)) return null;
    let sizeBytes = null;
    if (tag === apiTag) {
      const assets = Array.isArray(payload?.assets) ? payload.assets : [];
      const asset = assets.find((item) => item && item.name === 'yt-dlp.exe');
      if (asset && typeof asset.size === 'number' && asset.size > 0) sizeBytes = asset.size;
    }
    if (sizeBytes === null) sizeBytes = await headContentLength(ytdlpAssetUrl(tag));
    return ytdlpPayload(tag, sizeBytes);
  } catch {
    return locationTag === null ? null : ytdlpPayload(locationTag, null);
  }
}

/** Merge one section into `resources/runtime-lock.json` (committed). */
async function writeRuntimeLock(section) {
  let existing = null;
  try {
    existing = JSON.parse(await readFile(LOCK_PATH, 'utf8'));
  } catch { /* first run in this checkout */ }
  const lock = mergeLock(existing, section, new Date().toISOString());
  await writeFile(LOCK_PATH, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
  return lock;
}

/** Fetch + place yt-dlp.exe and the official SHA2-256SUMS; cross-verify. */
async function fetchYtDlp(release, options = {}) {
  const exePath = join(RUNTIME_DIR, 'yt-dlp.exe');
  const sumsPath = join(RUNTIME_DIR, 'SHA2-256SUMS');
  const tag = release.tag;
  if (!isStrictYtdlpTag(tag)) throw new Error(`invalid yt-dlp tag: ${JSON.stringify(tag)}`);
  // D-365: cache entries are tag-isolated so the binary and its SHA2-256SUMS
  // can never come from two different releases (the old shared cache files
  // were reused across tags).
  const cachedExe = join(CACHE_DIR, `yt-dlp-${tag}.exe`);
  const cachedSums = join(CACHE_DIR, `yt-dlp-${tag}.SHA2-256SUMS`);
  const url = ytdlpAssetUrl(tag);
  const sumsUrl = ytdlpAssetUrl(tag, 'SHA2-256SUMS');

  await downloadFile(url, cachedExe, { label: `yt-dlp.exe (${tag})`, expectedSize: release.sizeBytes });
  await downloadFile(sumsUrl, cachedSums, { label: `SHA2-256SUMS (${tag})` });

  const check = await verifyAgainstSums(cachedSums, 'yt-dlp.exe', await sha256File(cachedExe));
  if (!check.ok) {
    throw new Error(`yt-dlp.exe official SHA2-256SUMS mismatch (${tag}): expected ${check.expected}, got ${check.actual}`);
  }
  await mkdir(RUNTIME_DIR, { recursive: true });
  await rm(exePath, { force: true });
  await rename(cachedExe, exePath);
  await rm(sumsPath, { force: true });
  await rename(cachedSums, sumsPath);

  // D-322 smoke gate: a binary that cannot print its own version never ships.
  // D-365: in strict mode (--require-latest) a version/tag mismatch is fatal.
  const probed = await probeVersion(exePath, ['--version']);
  if (probed === '') throw new Error(`yt-dlp.exe ${tag} did not answer --version; aborting`);
  if (probed !== tag) {
    if (options.strict === true) {
      throw new Error(`yt-dlp.exe ${tag} --version reported ${JSON.stringify(probed)}; strict mode refuses the mismatch`);
    }
    log(`[fetch-runtime] WARN yt-dlp ${tag} self-reports ${probed}`);
  }

  const sizeBytes = await fileSize(exePath);
  await writeRuntimeLock({
    ytdlp: {
      tag, version: probed, sha256: check.actual, sizeBytes,
      source: release.source, fallback: release.fallback === true, sourceUrl: url,
    },
  });
  log(`[fetch-runtime] ytdlp OK tag=${tag} (${release.source}) sha256=${check.actual} size=${sizeBytes} version=${probed}`);
  return { check, sumsText: await readFile(sumsPath, 'utf8') };
}

/** Fetch the Node zip and extract only node.exe. */
async function fetchNode() {
  const exePath = join(RUNTIME_DIR, 'node.exe');
  const zipPath = join(CACHE_DIR, 'node-win-x64.zip');
  await downloadFile(NODE_ZIP_URL, zipPath, { label: 'node win-x64 zip' });
  const buffer = await readFile(zipPath);
  const entry = listZipEntries(buffer).find((e) => e.name === NODE_ZIP_ENTRY);
  if (!entry) throw new Error(`node.exe entry not found in zip (${NODE_ZIP_ENTRY})`);
  const payload = readZipEntry(buffer, entry);
  const tmp = `${exePath}.tmp`;
  await mkdir(RUNTIME_DIR, { recursive: true });
  await writeFile(tmp, payload);
  await rm(exePath, { force: true });
  await rename(tmp, exePath);
  log(`[fetch-runtime] node OK sha256=${await sha256File(exePath)} size=${payload.length}`);
}

/** Fetch BtbN LGPL shared zip and place the ENTIRE bin/ verbatim. */
async function fetchFfmpeg() {
  const zipPath = join(CACHE_DIR, 'ffmpeg-lgpl-shared.zip');
  // Resolve the asset LIVE from the release asset list (D-312): the exact pin
  // first, then any current version-line / master shared build (highest
  // version first). The byte size comes straight from the API so the
  // exact-size integrity check survives rolling re-uploads; without the API
  // the pinned URL/size below is used as-is.
  const meta = await resolvePinnedRelease();
  const assets = Array.isArray(meta?.assets) ? meta.assets : [];
  const byName = (name) => assets.find((a) => a.name === name);
  const picked =
    byName(FFMPEG_PINNED_ASSET) ??
    assets.filter((a) => FFMPEG_ASSET_PATTERN.test(a.name))
      .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))[0] ??
    null;
  if (meta && picked === null) {
    throw new Error(`no win64-lgpl-shared build among ${meta.tag} assets (D-312): ${assets.map((a) => a.name).join(', ') || 'empty'}`);
  }
  const assetName = picked?.name ?? FFMPEG_PINNED_ASSET;
  const sourceUrl = `${FFMPEG_RELEASE_BASE}/${assetName}`;
  const expectedSize = picked && typeof picked.size === 'number' && picked.size > 0
    ? picked.size
    : (picked ? null : FFMPEG_PINNED_SIZE);
  const releaseTag = `${meta?.tag ?? FFMPEG_TAG}/${assetName}`;

  // A cached zip from a previous resolution must never be extracted when it
  // cannot be proven current (size changed upstream, or size unknown).
  const cachedSize = await fileSize(zipPath);
  if (cachedSize !== null && (expectedSize === null || cachedSize !== expectedSize)) {
    await rm(zipPath, { force: true });
  }

  try {
    await downloadFile(sourceUrl, zipPath, { label: `ffmpeg LGPL shared zip (${assetName})`, expectedSize });
  } catch (error) {
    if (expectedSize !== null) {
      // Upstream re-uploaded the rolling tag with a new size: retry unbound,
      // then validate against sanity bounds instead of failing the gate.
      log(`[fetch-runtime] exact size unavailable (${error.message}); retrying with sanity bounds only`);
      await rm(zipPath, { force: true });
      await downloadFile(sourceUrl, zipPath, { label: `ffmpeg LGPL shared zip (${assetName}, size unbound)` });
    } else {
      throw error;
    }
  }
  const zipSize = await fileSize(zipPath);
  if (zipSize === null || zipSize < FFMPEG_SIZE_MIN || zipSize > FFMPEG_SIZE_MAX) {
    throw new Error(`ffmpeg zip sanity bounds failed: ${zipSize ?? 'missing'} bytes (expected ${FFMPEG_SIZE_MIN}-${FFMPEG_SIZE_MAX})`);
  }

  const buffer = await readFile(zipPath);
  const entries = listZipEntries(buffer);
  const binEntries = entries.filter((e) => /(^|\/)bin\/[^/]+$/.test(e.name) && !e.name.endsWith('/'));
  if (binEntries.length < 2) throw new Error('ffmpeg zip bin/ is missing or empty');

  await mkdir(FFMPEG_DIR, { recursive: true });
  // Staging directory, then atomic-ish swap of the whole bin/ contents.
  const staging = join(CACHE_DIR, 'ffmpeg-bin-stage');
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  for (const entry of binEntries) {
    const payload = readZipEntry(buffer, entry);
    await writeFile(join(staging, basename(entry.name)), payload);
  }
  for (const name of await readdir(FFMPEG_DIR)) {
    await rm(join(FFMPEG_DIR, name), { recursive: true, force: true });
  }
  for (const name of await readdir(staging)) {
    await rename(join(staging, name), join(FFMPEG_DIR, name));
  }

  // Copy the license text shipped inside the zip as FFMPEG-LICENSE.txt.
  // Directory entries (trailing slash / zero size) must be skipped — the zip
  // root folder is itself named "*lgpl-shared*" and would otherwise match.
  const licenseEntry = entries.find((e) =>
    !e.name.endsWith('/') &&
    e.uncompressedSize > 100 &&
    e.uncompressedSize < 200_000 &&
    /^(LICENSE|COPYING|COPYING\.LESSER)(\.txt|\.md)?$/i.test(basename(e.name)),
  );
  const licensePath = join(RUNTIME_DIR, 'FFMPEG-LICENSE.txt');
  if (licenseEntry) {
    await writeFile(licensePath, readZipEntry(buffer, licenseEntry));
  } else if ((await fileSize(licensePath)) === null || (await fileSize(licensePath)) === 0) {
    await writeFile(licensePath, [
      'FFmpeg is licensed under the GNU Lesser General Public License (LGPL) version 2.1 or later.',
      'This build is BtbN FFmpeg-Builds *-win64-lgpl-shared (dynamic DLL linking, no --enable-gpl).',
      'Source and build scripts: https://github.com/BtbN/FFmpeg-Builds',
      'License text: https://www.gnu.org/licenses/old-licenses/lgpl-2.1.txt',
      `Asset: ${basename(sourceUrl)}`,
    ].join('\n') + '\n', 'utf8');
  }
  log(`[fetch-runtime] ffmpeg OK bin files=${binEntries.length} source=${sourceUrl}`);
  return { sourceUrl, releaseTag, binNames: binEntries.map((e) => basename(e.name)) };
}

/** Version metadata for manifest items. D-365: fail closed — no constants-instead-of-probe. */
async function collectVersions() {
  const ytdlp = (await probeVersion(join(RUNTIME_DIR, 'yt-dlp.exe'), ['--version'])).trim();
  if (ytdlp === '') throw new Error('yt-dlp.exe --version returned empty; refusing to finalize');
  const node = (await probeVersion(join(RUNTIME_DIR, 'node.exe'), ['--version'])).trim();
  if (node === '') throw new Error('node.exe --version returned empty; refusing to finalize');
  const ffmpegLine = await probeVersion(join(FFMPEG_DIR, 'ffmpeg.exe'), ['-version']);
  const match = /ffmpeg version (\S+)/i.exec(ffmpegLine);
  if (match === null) throw new Error(`ffmpeg -version did not report a version: ${JSON.stringify(ffmpegLine)}`);
  return { ytdlp, node, ffmpeg: match[1] };
}

async function toolVersions() {
  const nodeBinDir = dirname(process.execPath);
  const candidates = {
    node: [process.execPath, ['-v']],
    npm: [process.execPath, [join(nodeBinDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), '-v']],
    pnpm: [process.execPath, [join(nodeBinDir, 'node_modules', 'corepack', 'dist', 'pnpm.js'), '-v']],
  };
  const values = { node: process.version, npm: 'unknown', pnpm: 'unknown' };
  for (const key of ['node', 'npm', 'pnpm']) {
    const [file, argv] = candidates[key];
    try {
      const { stdout } = await execFileAsync(file, argv, { windowsHide: true, timeout: 20_000 });
      const text = stdout.trim();
      if (text.length > 0) values[key] = text;
    } catch { /* fall back to the package.json files below */ }
  }
  // Fallback: read the CLI package.json versions directly (Windows .cmd shims
  // cannot be spawned with execFile, so we resolve their real JS/package paths).
  for (const [key, rel] of [
    ['npm', ['node_modules', 'npm', 'package.json']],
    ['pnpm', ['node_modules', 'corepack', 'package.json']],
  ]) {
    if (values[key] !== 'unknown') continue;
    try {
      const pkg = JSON.parse(await readFile(join(nodeBinDir, ...rel), 'utf8'));
      if (typeof pkg.version === 'string') values[key] = key === 'pnpm' ? `${pkg.version} (corepack)` : pkg.version;
    } catch { /* keep unknown */ }
  }
  return values;
}

/** D-365: the committed lock is the only source of truth for the manifest's yt-dlp metadata. */
async function loadLockedYtdlpForFinalize() {
  let raw;
  try {
    raw = await readFile(LOCK_PATH, 'utf8');
  } catch {
    throw new Error(`runtime-lock.json is missing (${LOCK_PATH}); run fetch-runtime --only=ytdlp before --finalize`);
  }
  let lock;
  try {
    lock = JSON.parse(raw);
  } catch (error) {
    throw new Error(`runtime-lock.json is not valid JSON: ${error.message}`);
  }
  const ytdlp = lock !== null && typeof lock === 'object' ? lock.components?.ytdlp : null;
  if (ytdlp === null || typeof ytdlp !== 'object') throw new Error('runtime-lock.json is missing components.ytdlp; refusing to finalize');
  if (ytdlp.fallback === true) throw new Error('runtime-lock.json has fallback:true (latest lookup failed); refusing to write a formal manifest');
  if (!isStrictYtdlpTag(ytdlp.tag)) throw new Error(`runtime-lock.json ytdlp.tag is not a strict date tag: ${JSON.stringify(ytdlp.tag)}`);
  if (typeof ytdlp.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(ytdlp.sha256)) throw new Error(`runtime-lock.json ytdlp.sha256 is invalid: ${JSON.stringify(ytdlp.sha256)}`);
  if (!Number.isInteger(ytdlp.sizeBytes) || ytdlp.sizeBytes <= 0) throw new Error(`runtime-lock.json ytdlp.sizeBytes is invalid: ${JSON.stringify(ytdlp.sizeBytes)}`);
  if (typeof ytdlp.version !== 'string' || ytdlp.version.trim() === '') throw new Error('runtime-lock.json ytdlp.version is missing');
  const expectedUrl = ytdlpAssetUrl(ytdlp.tag);
  if (ytdlp.sourceUrl !== expectedUrl) throw new Error(`runtime-lock.json ytdlp.sourceUrl ${JSON.stringify(ytdlp.sourceUrl)} != ${expectedUrl}`);
  return ytdlp;
}

/** Build/refresh the full manifest from what is actually on disk. */
async function finalizeManifest() {
  const lockedYtdlp = await loadLockedYtdlpForFinalize();
  const ytdlpExe = join(RUNTIME_DIR, 'yt-dlp.exe');
  let ytdlpInfo;
  try {
    ytdlpInfo = await stat(ytdlpExe);
  } catch {
    throw new Error(`runtime yt-dlp.exe is missing (${ytdlpExe}); run fetch-runtime --only=ytdlp first`);
  }
  if (ytdlpInfo.size !== lockedYtdlp.sizeBytes) {
    throw new Error(`yt-dlp.exe size ${ytdlpInfo.size} != runtime-lock.json sizeBytes ${lockedYtdlp.sizeBytes}`);
  }
  const ytdlpSha = await sha256File(ytdlpExe);
  if (ytdlpSha !== lockedYtdlp.sha256) {
    throw new Error(`yt-dlp.exe sha256 ${ytdlpSha} != runtime-lock.json sha256 ${lockedYtdlp.sha256}`);
  }

  const versions = await collectVersions();
  if (versions.ytdlp !== lockedYtdlp.version) {
    throw new Error(`yt-dlp.exe --version ${JSON.stringify(versions.ytdlp)} != runtime-lock.json version ${JSON.stringify(lockedYtdlp.version)}`);
  }
  const tools = await toolVersions();
  const sumsText = await readFile(join(RUNTIME_DIR, 'SHA2-256SUMS'), 'utf8').catch(() => '');
  const sumsMap = new Map();
  for (const line of sumsText.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim());
    if (m) sumsMap.set(m[2].trim(), m[1].toLowerCase());
  }
  const readCacheText = async (name) => {
    try { return (await readFile(join(CACHE_DIR, name), 'utf8')).trim(); } catch { return ''; }
  };
  const ffmpegTagLine = (await readCacheText('ffmpeg-release-tag.txt')) || `${FFMPEG_TAG}/${FFMPEG_PINNED_ASSET}`;
  const ffmpegSourceUrl = (await readCacheText('ffmpeg-source-url.txt')) || `${FFMPEG_RELEASE_BASE}/${FFMPEG_PINNED_ASSET}`;

  let manifest;
  try { manifest = await readManifest(MANIFEST_PATH); } catch {
    manifest = { schemaVersion: 1, platform: 'win-x64', generatedAt: new Date().toISOString(), toolVersions: tools, items: [] };
  }
  manifest.toolVersions = tools;
  manifest.generatedAt = new Date().toISOString();

  const ytdlpMeta = {
    version: lockedYtdlp.version, sourceUrl: lockedYtdlp.sourceUrl, releaseTag: lockedYtdlp.tag,
    license: 'Unlicense', required: true, kind: 'ytdlp', group: 'ytdlp',
  };
  const nodeMeta = {
    version: versions.node, sourceUrl: NODE_ZIP_URL, releaseTag: NODE_TAG,
    license: 'MIT', required: true, kind: 'node', group: 'node',
  };
  const ffmpegMeta = {
    version: versions.ffmpeg, sourceUrl: ffmpegSourceUrl, releaseTag: ffmpegTagLine,
    // The shipped BtbN LGPL build carries LGPLv3 text (DECISIONS D-08).
    license: 'LGPL-3.0', required: true, kind: 'ffmpeg', group: 'ffmpeg',
  };

  upsertItem(manifest, await buildItem(RUNTIME_DIR, ytdlpExe, ytdlpMeta));
  const official = sumsMap.get('yt-dlp.exe');
  if (!official) throw new Error('runtime SHA2-256SUMS has no yt-dlp.exe entry; refusing to finalize');
  const item = manifest.items.find((i) => i.path === 'yt-dlp.exe');
  if (item && item.sha256 !== official) {
    throw new Error(`yt-dlp.exe manifest sha256 ${item.sha256} != official SUMS ${official}`);
  }

  upsertItem(manifest, await buildItem(RUNTIME_DIR, join(RUNTIME_DIR, 'node.exe'), nodeMeta));
  for (const name of await readdir(FFMPEG_DIR)) {
    if (!/\.(exe|dll)$/i.test(name)) continue;
    const kind = /^ffprobe/i.test(name) ? 'ffprobe' : 'ffmpeg';
    upsertItem(manifest, await buildItem(RUNTIME_DIR, join(FFMPEG_DIR, name), { ...ffmpegMeta, kind }));
  }
  await writeManifest(MANIFEST_PATH, manifest);
  log(`[fetch-runtime] manifest written: ${manifest.items.length} items`);
  return manifest;
}

async function verify(args) {
  const manifest = await readManifest(MANIFEST_PATH);
  const groupPaths = {
    ytdlp: ['yt-dlp.exe'],
    node: ['node.exe'],
    ffmpeg: manifest.items.filter((i) => i.group === 'ffmpeg').map((i) => i.path),
    all: manifest.items.map((i) => i.path),
  };
  const onlyPaths = groupPaths[args.only] ?? groupPaths.all;
  const results = await verifyManifestOnDisk(RUNTIME_DIR, manifest, onlyPaths);
  let ok = true;
  for (const r of results) {
    log(`[verify] ${r.status.padEnd(13)} ${r.path}`);
    if (r.status !== 'OK') ok = false;
  }
  if (args.only === 'ytdlp' || args.only === 'all') {
    try {
      const cross = await verifyAgainstSums(join(RUNTIME_DIR, 'SHA2-256SUMS'), 'yt-dlp.exe', await sha256File(join(RUNTIME_DIR, 'yt-dlp.exe')));
      log(`[verify] OFFICIAL_SUMS ${cross.ok ? 'OK' : 'FAIL'} expected=${cross.expected} actual=${cross.actual}`);
      if (!cross.ok) ok = false;
    } catch (error) {
      log(`[verify] OFFICIAL_SUMS FAIL ${error.message}`);
      ok = false;
    }
  }
  if (!ok) { fail('verification failed'); return false; }
  log(`[fetch-runtime] verify-only OK (${results.length} items)`);
  return true;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // D-367: this combination guard must run BEFORE the --verify-only / --finalize
  // early returns — behind them `--finalize --require-latest` was silently
  // accepted and the strict flag did nothing.
  if (args.requireLatest && !args.latest) throw new Error('--require-latest requires --latest');
  if (args.verifyOnly) {
    await verify(args);
    return;
  }
  if (args.finalize) {
    await finalizeManifest();
    return;
  }
  const keys = args.only === 'all' ? ['ytdlp', 'node', 'ffmpeg'] : [args.only];
  for (const key of keys) {
    if (!['ytdlp', 'node', 'ffmpeg'].includes(key)) throw new Error(`unknown --only key: ${key}`);
  }
  await mkdir(CACHE_DIR, { recursive: true });
  // D-322 / D-365: `--latest` resolves the newest upstream tag. A lookup
  // failure only falls back to the pinned tag for non-strict runs;
  // `--require-latest` turns the fallback into a hard failure (exit 3) so a
  // formal package can never silently ship the pinned tag. The chosen tag +
  // hash land in `resources/runtime-lock.json`.
  let ytdlpRelease;
  if (args.latest) {
    const payload = await resolveYtdlpLatest();
    ytdlpRelease = pickYtdlpRelease(payload, { tag: YTDLP_TAG, sizeBytes: YTDLP_EXPECTED_SIZE });
    if (ytdlpRelease.fallback) {
      if (args.requireLatest) {
        throw new Error(`latest yt-dlp lookup failed; refusing to fall back to pinned ${ytdlpRelease.tag} (--require-latest)`);
      }
      log(`[fetch-runtime] WARN latest lookup failed; falling back to pinned ${ytdlpRelease.tag}`);
    } else {
      log(`[fetch-runtime] ytdlp latest = ${ytdlpRelease.tag}`);
    }
  } else {
    // D-365: without --latest, prefer the committed runtime-lock.json tag (so
    // CI refetches the exact tag the manifest was built from; no lock => pinned).
    let lock = null;
    try { lock = JSON.parse(await readFile(LOCK_PATH, 'utf8')); } catch { /* no committed lock */ }
    const locked = lockedYtdlpRelease(lock);
    ytdlpRelease = locked ?? { tag: YTDLP_TAG, sizeBytes: YTDLP_EXPECTED_SIZE, source: 'pinned', fallback: false };
    if (locked) {
      log(`[fetch-runtime] ytdlp from runtime-lock.json = ${locked.tag}${locked.fallback ? ' (fallback lock)' : ''}`);
    }
  }
  for (const key of keys) {
    if (key === 'ytdlp') await fetchYtDlp(ytdlpRelease, { strict: args.requireLatest });
    if (key === 'node') await fetchNode();
    if (key === 'ffmpeg') {
      const result = await fetchFfmpeg();
      await writeFile(join(CACHE_DIR, 'ffmpeg-release-tag.txt'), result.releaseTag, 'utf8');
      await writeFile(join(CACHE_DIR, 'ffmpeg-source-url.txt'), result.sourceUrl, 'utf8');
    }
  }
}

main().catch((error) => {
  fail(error.stack || error.message);
});
