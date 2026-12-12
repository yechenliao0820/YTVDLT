/**
 * A1 · 认证系统首版安全上限（D-342）。
 *
 * 集中定义：任何模块都不得再散落硬编码这些数值。上调必须先立决策记录，
 * 不允许因为「某个用户导不进去」就临时放宽。
 */
export const AUTH_LIMITS = Object.freeze({
  /** 导入票据有效期：5 分钟。 */
  importTicketTtlMs: 5 * 60 * 1000,
  /** Cookie 文件最大字节数：10 MiB（按字节，不是 JS 字符数）。 */
  maxFileBytes: 10 * 1024 * 1024,
  /** 最大物理行数（含空行与注释行）：100,000。 */
  maxPhysicalLines: 100_000,
  /** 最大有效 Cookie 记录数（只计解析出的记录）：50,000。 */
  maxCookieRecords: 50_000,
  /** 单行最大字节数：16 KiB（按字节）。 */
  maxLineBytes: 16 * 1024,
  /** 同时存活的导入票据上限；超出时淘汰最旧的一张。 */
  maxLiveTickets: 4,
  /** Profile 显示名上限（UTF-16 单位）。 */
  maxDisplayNameChars: 80,
  /** 单个 Profile 允许登记的域名数上限。 */
  maxDomainsPerProfile: 64,
  /** A3 · 单个 Provider 允许登记的来源数上限（导航来源与 Cookie 来源各算一份）。 */
  maxProviderOrigins: 32,
  /** A3 · Provider 标识长度上限（同时是 Session Partition 名的安全边界）。 */
  maxProviderIdChars: 64,
  /** A3 · 登录状态验证探测的超时上限。 */
  validationProbeTimeoutMs: 10_000,
});

export const AUTH_SCHEMA_VERSION = 1;

/** `<dataDir>/auth` —— Profile 元数据与加密凭据。 */
export const AUTH_DIR_NAME = 'auth';
/** `<dataDir>/auth/vault` —— 每 Profile 一个密文文件。 */
export const VAULT_DIR_NAME = 'vault';
export const PROFILES_FILE_NAME = 'profiles.json';
export const VAULT_FILE_SUFFIX = '.cookie.enc';

/**
 * `<dataDir>/auth-work` —— 运行期必须物化为明文的临时认证文件（A2 的任务租约）。
 * 与 `<dataDir>/work` 平级且完全独立：下载续传文件与凭据文件生命周期不同，
 * 绝不混放，也绝不为清理凭据去递归删 work。
 */
export const AUTH_WORK_DIR_NAME = 'auth-work';
/** A2 · 每个租约目录里的工作副本文件名（yt-dlp `--cookies` 直接消费）。 */
export const AUTH_COOKIE_FILE_NAME = 'cookies.txt';
/** A2 · 单次清扫 / 释放允许删除的租约目录上限（超出留待下次启动）。 */
export const AUTH_MAX_LEASE_REMOVALS = 200;

/** Profile / 票据标识形状：主进程颁发的 UUID，Renderer 只能原样回传。 */
export const AUTH_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * 认证状态机（A1 只写入 `imported`；A2 无验证策略；A3 起由 Provider 的策略写入）。
 *
 * `site-unavailable` 是 A3 追加的**持久化**状态：凭据已保存，但验证请求没能得到
 * 站点的答复（网络 / 5xx / 超时）。它不是「凭据无效」，因此仍可用于下载。
 * 「登录失败」不是持久化状态——登录失败时根本不保存 Profile，由稳定错误码表达。
 */
export type AuthValidationStatus =
  | 'imported'
  | 'verified'
  | 'expired'
  | 'validation-failed'
  | 'site-unavailable';

/** 稳定错误码：只回码，不回任何含 Cookie 值 / 路径的自由文本。 */
export type AuthCode =
  | 'AUTH_UNAVAILABLE'
  | 'AUTH_SENDER_UNKNOWN'
  | 'AUTH_ENCRYPTION_UNAVAILABLE'
  | 'AUTH_IMPORT_CANCELED'
  | 'AUTH_FILE_NOT_FOUND'
  | 'AUTH_FILE_TOO_LARGE'
  | 'AUTH_ENCODING_ERROR'
  | 'AUTH_TOO_MANY_LINES'
  | 'AUTH_LINE_TOO_LONG'
  | 'AUTH_TOO_MANY_COOKIES'
  | 'AUTH_MALFORMED'
  | 'AUTH_EMPTY'
  | 'AUTH_TICKET_INVALID'
  | 'AUTH_TICKET_EXPIRED'
  | 'AUTH_TICKET_SENDER_MISMATCH'
  | 'AUTH_DOMAIN_NOT_ALLOWED'
  | 'AUTH_VAULT_CORRUPT'
  | 'AUTH_PROFILE_NOT_FOUND'
  | 'AUTH_WRITE_FAILED'
  // A2 (D-343) · append-only. 租约链路专用，同样只回码、不回路径与值。
  | 'AUTH_CREDENTIAL_EXPIRED'
  | 'AUTH_NO_COOKIES_FOR_HOST'
  | 'AUTH_LEASE_FAILED'
  | 'AUTH_LEASE_CLEANUP_FAILED'
  // A3 (D-346) · append-only. 应用内登录链路专用，同样只回码、不回 URL / 路径 / 值。
  | 'AUTH_PROVIDER_UNKNOWN'
  | 'AUTH_PROVIDER_INVALID'
  | 'AUTH_LOGIN_NOT_SUPPORTED'
  | 'AUTH_LOGIN_ACTIVE'
  | 'AUTH_LOGIN_NOT_ACTIVE'
  | 'AUTH_LOGIN_WINDOW_FAILED'
  | 'AUTH_LOGIN_NO_CREDENTIALS'
  | 'AUTH_SESSION_READ_FAILED'
  | 'AUTH_LOGOUT_UNSUPPORTED'
  | 'AUTH_SESSION_CLEAR_FAILED';
