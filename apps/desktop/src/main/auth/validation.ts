/**
 * A2 / A3 · 认证状态机（D-343 / D-346）。
 *
 * 状态词表只有一处：`imported` / `verified` / `expired` / `validation-failed`
 * / `site-unavailable`。A2 没有验证策略（不联网探测账号），所以那一阶段只写
 * `imported`；A3 起由 Provider 声明的策略写入其余状态——但**读取方必须尊重
 * 它们**：绑定到一个已失效的 Profile 属于「凭据失效」，必须明确报错，而不是
 * 悄悄按匿名下载。
 *
 * 硬规则：**Cookie 文件存在 ≠ 已验证**。任何路径都不得因为文件存在就写
 * `verified`；「Cookie 数量 > 0」同样不是登录成功——只有验证策略给出肯定结论
 * （探测返回 2xx）才升 `verified`。
 */
import type { AuthValidationStatus } from './auth-constants.js';
import type { AuthValidationStrategy } from './auth-provider-registry.js';

export const AUTH_VALIDATION_STATUSES: readonly AuthValidationStatus[] = [
  'imported', 'verified', 'expired', 'validation-failed', 'site-unavailable',
] as const;

/**
 * 凭据是否还能用于签发租约。
 *
 * `expired` 是唯一的硬拒绝：验证策略已经确认这份 Cookie 全部失效。
 * `validation-failed` 只代表「验证过程本身失败」（网络 / 引擎 / 解析），
 * `site-unavailable` 只代表「站点暂时没给答复」，凭据本身都没有被判无效，
 * 因此仍可使用——拒绝它们等于把一次网络抖动变成「账号不可用」。
 * `imported`（已配置未验证）与 `verified` 照常可用。
 */
export function isCredentialUsable(status: AuthValidationStatus): boolean {
  return status !== 'expired';
}

/** What a validation probe managed to observe. Never a cookie value, never a URL. */
export type AuthProbeOutcome =
  | { readonly kind: 'status'; readonly status: number }
  /** Network failure, timeout or 5xx: the site could not answer right now. */
  | { readonly kind: 'unavailable' }
  /** Our own policy refused the request (off-origin redirect, non-public address). */
  | { readonly kind: 'blocked' };

/**
 * Map one login outcome onto the persisted status.
 *
 * `cookie-presence-plus-probe` needs BOTH halves: at least one exported cookie
 * AND a 2xx answer from the provider's own validation endpoint. Presence alone
 * can only ever produce `imported`.
 */
export function classifyValidation(input: {
  readonly strategy: AuthValidationStrategy;
  readonly cookieCount: number;
  readonly probe?: AuthProbeOutcome;
}): AuthValidationStatus {
  // Nothing to verify with: saved, honestly unverified.
  if (input.strategy === 'none' || input.cookieCount <= 0) return 'imported';
  // The strategy asks for a probe and this build has none: the verification
  // FAILED, which is not the same as "the site is temporarily unavailable".
  if (input.probe === undefined) return 'validation-failed';
  if (input.probe.kind === 'unavailable') return 'site-unavailable';
  if (input.probe.kind === 'blocked') return 'validation-failed';
  const status = input.probe.status;
  if (status >= 200 && status < 300) return 'verified';
  // 401 / 403 from an authenticated-only endpoint is the one positive signal
  // that the stored credentials no longer work.
  if (status === 401 || status === 403) return 'expired';
  if (status >= 500) return 'site-unavailable';
  return 'validation-failed';
}
