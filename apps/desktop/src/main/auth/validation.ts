/**
 * A2 · 认证状态机（D-343）。
 *
 * 状态词表只有一处：`imported` / `verified` / `expired` / `validation-failed`。
 * A2 没有验证策略（不联网探测账号），所以本阶段只写 `imported`，其余状态由
 * 后续阶段的验证策略写入——但**读取方必须尊重它们**：绑定到一个已失效的
 * Profile 属于「凭据失效」，必须明确报错，而不是悄悄按匿名下载。
 *
 * 硬规则：**Cookie 文件存在 ≠ 已验证**。任何路径都不得因为文件存在就写 `verified`。
 */
import type { AuthValidationStatus } from './auth-constants.js';

export const AUTH_VALIDATION_STATUSES: readonly AuthValidationStatus[] = [
  'imported', 'verified', 'expired', 'validation-failed',
] as const;

/**
 * 凭据是否还能用于签发租约。
 *
 * `expired` 是唯一的硬拒绝：验证策略已经确认这份 Cookie 全部失效。
 * `validation-failed` 只代表「验证过程本身失败」（网络 / 引擎 / 解析），
 * 凭据本身没有被判无效，因此仍可使用——拒绝它等于把一次网络抖动变成
 * 「账号不可用」。`imported`（已配置未验证）与 `verified` 照常可用。
 */
export function isCredentialUsable(status: AuthValidationStatus): boolean {
  return status !== 'expired';
}
