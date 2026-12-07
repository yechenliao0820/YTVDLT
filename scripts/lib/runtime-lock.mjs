/**
 * runtime-lock.mjs — 打包时「取最新组件」的纯决策层（D-322）。
 *
 * 为什么单独一层：`fetch-runtime.mjs` 会真的下载二进制，没法在单测里跑；
 * 而「这次到底该拿哪个 tag / 拿不到时回落到什么 / lock 文件长什么样」全是纯函数。
 * 把它们放这里，脚本只负责 IO，测试只跑决策。
 *
 * 规则（业主 2026-12-04 定）：
 *   - 打包默认取上游 **latest**，用户装完即最新；
 *   - latest 解析失败（API 限流 / 断网 / 字段缺失）→ 回落到**钉住的 tag**，
 *     打包不能因为上游抽风而卡死；
 *   - 每次取到的确切版本写进 `resources/runtime-lock.json`（入库），
 *     这样「最新」仍然是**可追溯**的：任一历史版本都能按 lock 精确重抓。
 */
export const RUNTIME_LOCK_SCHEMA_VERSION = 1;

/**
 * Pick the release to fetch from a GitHub `/releases/latest` payload.
 *
 * `pinned` is the always-available fallback: a malformed/empty payload must
 * never turn into "fetch latest" with an undefined tag.
 */
export function pickYtdlpRelease(payload, pinned) {
  const fallback = { tag: pinned.tag, sizeBytes: pinned.sizeBytes, source: 'pinned', fallback: true };
  if (payload === null || typeof payload !== 'object') return fallback;
  const tag = typeof payload.tag === 'string' ? payload.tag.trim() : '';
  if (tag === '') return fallback;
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
