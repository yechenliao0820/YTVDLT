/**
 * runtime-lock.mjs — 打包时「取最新组件」的纯决策层（D-322 / D-365）。
 *
 * 为什么单独一层：`fetch-runtime.mjs` 会真的下载二进制，没法在单测里跑；
 * 而「这次到底该拿哪个 tag / 拿不到时回落到什么 / lock 与 manifest 是否自洽」
 * 全是纯函数。把它们放这里，脚本只负责 IO，测试只跑决策。
 *
 * 规则（业主 2026-12-04 定，D-365 收紧）：
 *   - 打包默认取上游 **latest**，用户装完即最新；
 *   - latest 解析优先走 `releases/latest` 的 302 Location（不吃 API 配额），
 *     失败再用 api.github.com（带 token、必须 res.ok）兜底；
 *   - 解析结果必须是严格日期 tag（YYYY.MM.DD，拒绝编码/畸形值）；
 *   - latest 解析失败才回落到钉住的 tag；正式打包（--require-latest）命中回落
 *     必须失败，不再静默继续；
 *   - 每次取到的确切版本写进 `resources/runtime-lock.json`（入库）；
 *     打包前 `packLockIssues` 要求 lock 与 manifest 的 yt-dlp 记录逐项一致，
 *     且 fallback:true 的 lock 不得通过正式打包。
 */
export const RUNTIME_LOCK_SCHEMA_VERSION = 1;

const DATE_TAG_RE = /^(\d{4})\.(\d{2})\.(\d{2})$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const YTDLP_REPO_PATH_PREFIX = '/yt-dlp/yt-dlp/releases/tag/';
export const YTDLP_DOWNLOAD_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/download';

/** True only for a real calendar date tag written exactly as YYYY.MM.DD. */
export function isStrictYtdlpTag(value) {
  if (typeof value !== 'string') return false;
  const match = DATE_TAG_RE.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

/**
 * Parse the tag out of the `Location` header of
 * `https://github.com/yt-dlp/yt-dlp/releases/latest`.
 *
 * Strict: HTTPS github.com only, exact repo/tag path, no query/hash/port,
 * no percent-encoding (so `2026%2E12%2E18` is rejected rather than decoded),
 * and the final segment must be a strict date tag. Anything else returns null.
 */
export function parseLatestTagFromLocation(location) {
  if (typeof location !== 'string') return null;
  if (location === '' || /\s/.test(location)) return null;
  // Reject explicit default ports / uppercase hosts that WHATWG URL would
  // normalise away: the redirect we accept is exactly this canonical origin.
  if (!location.startsWith('https://github.com/')) return null;
  let url;
  try {
    url = new URL(location);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com') return null;
  if (url.port !== '' || url.username !== '' || url.password !== '') return null;
  if (url.search !== '' || url.hash !== '') return null;
  if (!url.pathname.startsWith(YTDLP_REPO_PATH_PREFIX)) return null;
  const rawTag = url.pathname.slice(YTDLP_REPO_PATH_PREFIX.length);
  if (rawTag.includes('/') || rawTag.includes('%')) return null;
  return isStrictYtdlpTag(rawTag) ? rawTag : null;
}

/**
 * Pick the release to fetch from a GitHub `/releases/latest` payload.
 *
 * `pinned` is the always-available fallback: a malformed/empty payload must
 * never turn into "fetch latest" with an undefined tag. The tag itself must
 * also be a strict date tag (an API reply with a bogus tag falls back).
 */
export function pickYtdlpRelease(payload, pinned) {
  const fallback = { tag: pinned.tag, sizeBytes: pinned.sizeBytes, source: 'pinned', fallback: true };
  if (payload === null || typeof payload !== 'object') return fallback;
  const tag = typeof payload.tag === 'string' ? payload.tag : '';
  if (!isStrictYtdlpTag(tag)) return fallback;
  const assets = Array.isArray(payload.assets) ? payload.assets : [];
  const asset = assets.find((item) => item && item.name === 'yt-dlp.exe');
  const size = asset !== undefined && typeof asset.size === 'number' && asset.size > 0
    ? asset.size
    : null;
  // A latest tag without a yt-dlp.exe asset is not usable (release pages do
  // exist without binaries); fall back rather than download a 404.
  if (size === null) return fallback;
  return { tag, sizeBytes: size, source: 'latest', fallback: false };
}

/**
 * Derive the fetch selection from a committed `resources/runtime-lock.json`.
 * Returns null when the lock is missing/corrupt or its ytdlp section cannot be
 * trusted for a download; callers then use the pinned tag.
 */
export function lockedYtdlpRelease(lock) {
  if (lock === null || typeof lock !== 'object' || Array.isArray(lock)) return null;
  const components = lock.components;
  const ytdlp = components !== null && typeof components === 'object' ? components.ytdlp : null;
  if (ytdlp === null || typeof ytdlp !== 'object' || Array.isArray(ytdlp)) return null;
  if (!isStrictYtdlpTag(ytdlp.tag)) return null;
  if (!Number.isInteger(ytdlp.sizeBytes) || ytdlp.sizeBytes <= 0) return null;
  const source = typeof ytdlp.source === 'string' && ytdlp.source !== '' ? ytdlp.source : 'lock';
  return { tag: ytdlp.tag, sizeBytes: ytdlp.sizeBytes, source, fallback: ytdlp.fallback === true };
}

function readJsonInput(value, label, issues, missingCode, corruptCode) {
  if (value === undefined || value === null) {
    issues.push(`${missingCode}: ${label} is missing`);
    return { value: null, ok: false };
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return { value: parsed, ok: true };
    } catch (error) {
      issues.push(`${corruptCode}: ${label} is not valid JSON (${error.message})`);
      return { value: null, ok: false };
    }
  }
  return { value, ok: true };
}

/**
 * Pure consistency check for formal packaging (D-365).
 *
 * Compares the committed runtime lock (`resources/runtime-lock.json`) with the
 * on-disk manifest (`resources/runtime/win-x64/runtime-manifest.json`) for the
 * `yt-dlp.exe` item. Returns human-readable issue strings; an empty array
 * means OK. Inputs may be parsed objects or raw JSON text (raw text lets a
 * corrupt file be reported as CORRUPT rather than MISSING).
 */
export function packLockIssues(lockInput, manifestInput) {
  const issues = [];
  let lockRaw = lockInput;
  let manifestRaw = manifestInput;
  if (
    lockInput !== null && typeof lockInput === 'object' && !Array.isArray(lockInput)
    && 'lock' in lockInput && 'manifest' in lockInput && manifestInput === undefined
  ) {
    lockRaw = lockInput.lock;
    manifestRaw = lockInput.manifest;
  }

  const lockRead = readJsonInput(lockRaw, 'runtime-lock.json', issues, 'LOCK_MISSING', 'LOCK_CORRUPT');
  if (!lockRead.ok) return issues;
  const lock = lockRead.value;
  if (lock === null || typeof lock !== 'object' || Array.isArray(lock)) {
    issues.push('LOCK_CORRUPT: runtime-lock.json must be a JSON object');
    return issues;
  }
  if (lock.schemaVersion !== RUNTIME_LOCK_SCHEMA_VERSION) {
    issues.push(`LOCK_SCHEMA: schemaVersion must be ${RUNTIME_LOCK_SCHEMA_VERSION} (got ${JSON.stringify(lock.schemaVersion)})`);
  }
  const components = lock.components;
  const ytdlp = components !== null && typeof components === 'object' ? components.ytdlp : null;
  if (ytdlp === null || typeof ytdlp !== 'object' || Array.isArray(ytdlp)) {
    issues.push('LOCK_YTDLP_MISSING: components.ytdlp is missing');
    return issues;
  }

  if (ytdlp.fallback === true) {
    issues.push('LOCK_FALLBACK: components.ytdlp.fallback is true (latest lookup fell back to the pinned tag); formal packaging refuses fallback locks');
  } else if (ytdlp.fallback !== false) {
    issues.push(`LOCK_FALLBACK_INVALID: components.ytdlp.fallback must be boolean false (got ${JSON.stringify(ytdlp.fallback)})`);
  }
  if (!isStrictYtdlpTag(ytdlp.tag)) {
    issues.push(`LOCK_TAG_INVALID: components.ytdlp.tag is not a strict date tag (got ${JSON.stringify(ytdlp.tag)})`);
  }
  if (typeof ytdlp.sha256 !== 'string' || !SHA256_RE.test(ytdlp.sha256)) {
    issues.push(`LOCK_SHA_INVALID: components.ytdlp.sha256 must be lowercase 64-char hex (got ${JSON.stringify(ytdlp.sha256)})`);
  }
  if (!Number.isInteger(ytdlp.sizeBytes) || ytdlp.sizeBytes <= 0) {
    issues.push(`LOCK_SIZE_INVALID: components.ytdlp.sizeBytes must be a positive integer (got ${JSON.stringify(ytdlp.sizeBytes)})`);
  }
  if (typeof ytdlp.version !== 'string' || ytdlp.version.trim() === '') {
    issues.push(`LOCK_VERSION_INVALID: components.ytdlp.version must be a non-empty string (got ${JSON.stringify(ytdlp.version)})`);
  }
  // D-367: the version a binary self-reports must be the tag it was fetched
  // from; a lock that recorded something else was produced by a non-strict run
  // and must not pass formal verification.
  if (isStrictYtdlpTag(ytdlp.tag) && typeof ytdlp.version === 'string' && ytdlp.version !== ytdlp.tag) {
    issues.push(`LOCK_VERSION_TAG_MISMATCH: components.ytdlp.version ${JSON.stringify(ytdlp.version)} != components.ytdlp.tag ${JSON.stringify(ytdlp.tag)}`);
  }
  // D-367: only a `--latest` resolution may back a formal package. A lock
  // carrying `source: 'pinned'` (or anything else) with `fallback:false` was
  // generated WITHOUT `--latest` and could otherwise slip past a standalone
  // `verify-pack-runtime` run.
  if (typeof ytdlp.source !== 'string' || ytdlp.source.trim() === '') {
    issues.push(`LOCK_SOURCE_INVALID: components.ytdlp.source must be a non-empty string (got ${JSON.stringify(ytdlp.source)})`);
  } else if (ytdlp.source !== 'latest') {
    issues.push(`LOCK_SOURCE_NOT_LATEST: components.ytdlp.source must be "latest" for formal packaging (got ${JSON.stringify(ytdlp.source)}); regenerate with \`node scripts/fetch-runtime.mjs --only=all --latest --require-latest\``);
  }
  if (typeof ytdlp.sourceUrl !== 'string' || ytdlp.sourceUrl === '') {
    issues.push(`LOCK_SOURCE_URL_INVALID: components.ytdlp.sourceUrl must be a non-empty string (got ${JSON.stringify(ytdlp.sourceUrl)})`);
  } else if (isStrictYtdlpTag(ytdlp.tag)) {
    const expectedUrl = `${YTDLP_DOWNLOAD_BASE}/${ytdlp.tag}/yt-dlp.exe`;
    if (ytdlp.sourceUrl !== expectedUrl) {
      issues.push(`LOCK_SOURCE_URL_MISMATCH: components.ytdlp.sourceUrl ${JSON.stringify(ytdlp.sourceUrl)} != ${expectedUrl}`);
    }
  }

  const manifestRead = readJsonInput(manifestRaw, 'runtime-manifest.json', issues, 'MANIFEST_MISSING', 'MANIFEST_CORRUPT');
  if (!manifestRead.ok) return issues;
  const manifest = manifestRead.value;
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    issues.push('MANIFEST_CORRUPT: runtime-manifest.json must be a JSON object');
    return issues;
  }
  if (manifest.schemaVersion !== 1) {
    issues.push(`MANIFEST_SCHEMA: schemaVersion must be 1 (got ${JSON.stringify(manifest.schemaVersion)})`);
  }
  if (!Array.isArray(manifest.items)) {
    issues.push('MANIFEST_CORRUPT: manifest.items must be an array');
    return issues;
  }
  const item = manifest.items.find((entry) => entry && entry.path === 'yt-dlp.exe');
  if (item === undefined) {
    issues.push('MANIFEST_YTDLP_MISSING: manifest has no yt-dlp.exe item');
    return issues;
  }

  if (item.sha256 !== ytdlp.sha256) {
    issues.push(`ITEM_SHA_MISMATCH: manifest yt-dlp.exe sha256 ${JSON.stringify(item.sha256)} != lock ${JSON.stringify(ytdlp.sha256)}`);
  }
  if (item.sizeBytes !== ytdlp.sizeBytes) {
    issues.push(`ITEM_SIZE_MISMATCH: manifest yt-dlp.exe sizeBytes ${JSON.stringify(item.sizeBytes)} != lock ${JSON.stringify(ytdlp.sizeBytes)}`);
  }
  if (item.version !== ytdlp.version) {
    issues.push(`ITEM_VERSION_MISMATCH: manifest yt-dlp.exe version ${JSON.stringify(item.version)} != lock ${JSON.stringify(ytdlp.version)}`);
  }
  if (item.releaseTag !== ytdlp.tag) {
    issues.push(`ITEM_RELEASE_TAG_MISMATCH: manifest yt-dlp.exe releaseTag ${JSON.stringify(item.releaseTag)} != lock tag ${JSON.stringify(ytdlp.tag)}`);
  }
  if (item.sourceUrl !== ytdlp.sourceUrl) {
    issues.push(`ITEM_SOURCE_URL_MISMATCH: manifest yt-dlp.exe sourceUrl ${JSON.stringify(item.sourceUrl)} != lock ${JSON.stringify(ytdlp.sourceUrl)}`);
  }
  return issues;
}

/**
 * Merge one run's facts into the lock file. Append-only in spirit: older
 * sections survive, and every write records when it happened.
 */
export function mergeLock(existing, section, nowIso) {
  const base = existing !== null && typeof existing === 'object' ? existing : {};
  const previous = base.components !== null && typeof base.components === 'object'
    ? base.components
    : {};
  return {
    schemaVersion: RUNTIME_LOCK_SCHEMA_VERSION,
    updatedAt: nowIso,
    components: { ...previous, ...section },
  };
}
