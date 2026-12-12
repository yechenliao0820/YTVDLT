/**
 * Ordered keyword → ErrorCode rule table (ARCHITECTURE §4.7).
 * `map()` returns on the FIRST hit, which makes the four network classes
 * (429 / 403 / DNS / TIMEOUT) mutually exclusive (A-4.5-05).
 * Pure data: no I/O, no imports beyond the shared ErrorCode type.
 */
import type { ErrorCode } from '@ytvdlt/shared';

export interface ErrorRule {
  code: ErrorCode;
  patterns: readonly RegExp[];
  retryable: boolean;
  message: string;
}

export const ORDERED_RULES: readonly ErrorRule[] = [
  {
    code: 'HTTP_429',
    patterns: [/HTTP Error 429/i, /Too Many Requests/i, /\b429\b/],
    retryable: true,
    message: '请求过于频繁，请稍后重试',
  },
  {
    code: 'HTTP_403',
    patterns: [/HTTP Error 403/i, /403:\s*Forbidden/i],
    retryable: false,
    message: '该内容当前不可访问',
  },
  {
    code: 'DNS_FAILURE',
    patterns: [
      /getaddrinfo/i, /Name or service not known/i,
      /Temporary failure in name resolution/i, /\bDNS\b/i,
    ],
    retryable: true,
    message: '域名解析失败，请检查网络连接',
  },
  {
    code: 'NETWORK_TIMEOUT',
    patterns: [/timed out/i, /Read timed out/i, /socket\.timeout/i, /\btimeout\b/i],
    retryable: true,
    message: '网络超时，可重试',
  },
  // D-348 · what the engine said about a signed-in download. Every pattern is
  // anchored to the `ERROR:` line: yt-dlp prints login hints on WARNING lines
  // too ("Subtitles are only available when logged in"), and a warning must
  // never become the reason a download is reported as failed. Wording is taken
  // from the bundled engine's own sources (2026.10.26), not guessed.
  //
  // D-349 ordered the buckets by what the user can actually DO, which is not
  // the same as the order the words appear in:
  //   MEMBERSHIP → an entitlement this account does not have;
  //   CONTENT    → the video is not reachable at all (private / gone / geo);
  //   AUTH       → the credential is missing or stale.
  // CONTENT therefore runs BEFORE AUTH: "You need to log in as its owner"
  // contains the words "log in", so the generic AUTH pattern would claim it and
  // tell the user to re-authenticate — but the account is fine, the video is
  // private to somebody else (or to another account). It is a content verdict,
  // not a credential one.
  {
    code: 'MEMBERSHIP_REQUIRED',
    patterns: [
      /ERROR:[^\n]*premium member/i,
      /ERROR:[^\n]*members[- ]only/i,
      /ERROR:[^\n]*available to subscribers only/i,
      /ERROR:[^\n]*supporter-only/i,
      /ERROR:[^\n]*You need to purchase/i,
      /ERROR:[^\n]*大会员/,
    ],
    retryable: false,
    message: '当前账号无法取得该资源（需要会员或单独购买）',
  },
  {
    code: 'CONTENT_UNAVAILABLE',
    patterns: [
      /ERROR:[^\n]*Private video/i,
      /ERROR:[^\n]*Video unavailable/i,
      /ERROR:[^\n]*video is unavailable/i,
      /ERROR:[^\n]*may be deleted or geo-restricted/i,
      /ERROR:[^\n]*not available from your location/i,
      // D-349: private / owner-only content. Matched here (before AUTH) so the
      // "log in" wording below cannot turn it into a sign-in prompt.
      /ERROR:[^\n]*log ?in as its owner/i,
      /ERROR:[^\n]*This video is private/i,
      /ERROR:[^\n]*inappropriate for some users/i,
    ],
    retryable: false,
    message: '视频不可访问（可能已删除、设为私享或受地区限制）',
  },
  {
    code: 'AUTH_REQUIRED',
    patterns: [
      /ERROR:[^\n]*Sign in to confirm/i,
      /ERROR:[^\n]*only available for registered users/i,
      /ERROR:[^\n]*Login details are needed/i,
      /ERROR:[^\n]*You need to log ?in/i,
      /ERROR:[^\n]*requires login/i,
      /ERROR:[^\n]*only works when logged-in/i,
      /ERROR:[^\n]*Authentication may be needed/i,
      /ERROR:[^\n]*HTTP Error 401/i,
    ],
    retryable: false,
    message: '该网站要求登录，请重新登录账号后重试',
  },
  {
    code: 'NO_FORMATS',
    patterns: [/ERROR:[^\n]*No video formats found/i],
    retryable: false,
    message: '没有可下载的视频格式',
  },
  {
    code: 'SITE_UNAVAILABLE',
    patterns: [
      /ERROR:[^\n]*HTTP Error 5\d\d/i,
      /ERROR:[^\n]*Internal Server Error/i,
      /ERROR:[^\n]*Service Unavailable/i,
      /ERROR:[^\n]*Bad Gateway/i,
      /ERROR:[^\n]*Gateway Time-?out/i,
      /ERROR:[^\n]*rate-limited by YouTube/i,
    ],
    retryable: true,
    message: '网站暂时不可用，请稍后重试',
  },
  {
    code: 'UNSUPPORTED_SITE',
    patterns: [
      /Unsupported URL/i, /is not a valid URL/i, /unsupported site/i,
      /no suitable extractor/i, /example\.invalid/i,
    ],
    retryable: false,
    message: '不支持的链接或站点',
  },
  {
    code: 'FORMAT_UNAVAILABLE',
    patterns: [/Requested format is not available/i, /format not available/i],
    retryable: false,
    message: '所选格式不可用',
  },
  {
    code: 'ALREADY_DOWNLOADED',
    patterns: [/already been recorded in the archive/i, /already downloaded/i],
    retryable: false,
    message: '已下载过（归档去重）',
  },
  {
    code: 'DISK_FULL',
    patterns: [/No space left on device/i, /disk full/i],
    retryable: false,
    message: '磁盘空间不足',
  },
  {
    code: 'PERMISSION_DENIED',
    patterns: [/Permission denied/i, /Access is denied/i, /\bEACCES\b/, /\bEPERM\b/],
    retryable: false,
    message: '无写入权限',
  },
  {
    code: 'ENGINE_MISSING',
    patterns: [/yt-dlp\.exe[^\n]*not found/i, /\bENOENT\b/, /yt-dlp[^\n]*is not installed/i],
    retryable: false,
    message: '下载引擎缺失，请前往运行时自检',
  },
  {
    code: 'JS_RUNTIME_MISSING',
    patterns: [/No JS runtime/i, /JS runtime/i, /node\.exe[^\n]*missing/i],
    retryable: false,
    message: 'JS 运行时缺失，请前往运行时自检',
  },
  {
    code: 'EJS_FAILED',
    patterns: [/\bEJS\b/i, /remote component[^\n]*failed/i],
    retryable: true,
    message: 'EJS 组件失败，可重试或升级引擎',
  },
  {
    code: 'FFMPEG_MISSING',
    patterns: [
      /ffmpeg[^\n]*(?:not found|not installed)/i,
      /ffprobe[^\n]*(?:not found|not installed)/i,
      /(?:not found|not installed)[^\n]*ffmpeg/i,
    ],
    retryable: false,
    message: 'FFmpeg 缺失，请前往运行时自检',
  },
  {
    code: 'CUSTOM_COMMAND_REJECTED',
    patterns: [/CUSTOM_COMMAND_REJECTED/],
    retryable: false,
    message: '命令含禁用选项，已拒绝执行',
  },
  {
    code: 'ARTIFACT_INCOMPLETE',
    patterns: [/ARTIFACT_INCOMPLETE/],
    retryable: true,
    message: '产物不完整，可重试',
  },
  {
    code: 'INVALID_URL',
    patterns: [/^__YTVDLT_INVALID_URL_PRECHECK__$/],
    retryable: false,
    message: '请输入合法的 http(s) 链接',
  },
] as const;

/** Fallback for unmatched stderr. */
export const UNKNOWN_RULE: ErrorRule = {
  code: 'UNKNOWN',
  patterns: [],
  retryable: true,
  message: '未知错误，详见错误报告',
};

/** Metadata for ALL codes, used by `fromCode()` (no patterns needed). */
export const CODE_META: Readonly<Record<ErrorCode, { message: string; retryable: boolean }>> = {
  INVALID_URL: { message: '请输入合法的 http(s) 链接', retryable: false },
  UNSUPPORTED_SITE: { message: '不支持的链接或站点', retryable: false },
  FORMAT_UNAVAILABLE: { message: '所选格式不可用', retryable: false },
  NETWORK_TIMEOUT: { message: '网络超时，可重试', retryable: true },
  DNS_FAILURE: { message: '域名解析失败，请检查网络连接', retryable: true },
  HTTP_403: { message: '该内容当前不可访问', retryable: false },
  HTTP_429: { message: '请求过于频繁，请稍后重试', retryable: true },
  ALREADY_DOWNLOADED: { message: '已下载过（归档去重）', retryable: false },
  DISK_FULL: { message: '磁盘空间不足', retryable: false },
  PERMISSION_DENIED: { message: '无写入权限', retryable: false },
  ENGINE_MISSING: { message: '下载引擎缺失，请前往运行时自检', retryable: false },
  JS_RUNTIME_MISSING: { message: 'JS 运行时缺失，请前往运行时自检', retryable: false },
  FFMPEG_MISSING: { message: 'FFmpeg 缺失，请前往运行时自检', retryable: false },
  EJS_FAILED: { message: 'EJS 组件失败，可重试或升级引擎', retryable: true },
  ARTIFACT_INCOMPLETE: { message: '产物不完整，可重试', retryable: true },
  CUSTOM_COMMAND_REJECTED: { message: '命令含禁用选项，已拒绝执行', retryable: false },
  UNKNOWN: { message: '未知错误，详见错误报告', retryable: true },
  // A2 (D-343) · append-only. Never produced from stderr — only from the
  // credential resolver / lease, so no ORDERED_RULES entry exists.
  AUTH_PROFILE_MISSING: { message: '任务绑定的账号已被删除，请重新导入凭据后重试', retryable: false },
  AUTH_CREDENTIAL_UNAVAILABLE: { message: '账号凭据不可用（已损坏、无法解密或无有效 Cookie）', retryable: false },
  AUTH_COOKIE_FILE_UNAVAILABLE: { message: '配置的 Cookie 文件不可用，已拒绝匿名下载', retryable: false },
  // D-348 · append-only. Produced from the engine's own ERROR line, so they
  // carry the same sentence as the rule above.
  AUTH_REQUIRED: { message: '该网站要求登录，请重新登录账号后重试', retryable: false },
  MEMBERSHIP_REQUIRED: { message: '当前账号无法取得该资源（需要会员或单独购买）', retryable: false },
  CONTENT_UNAVAILABLE: { message: '视频不可访问（可能已删除、设为私享或受地区限制）', retryable: false },
  NO_FORMATS: { message: '没有可下载的视频格式', retryable: false },
  SITE_UNAVAILABLE: { message: '网站暂时不可用，请稍后重试', retryable: true },
};
