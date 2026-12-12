/**
 * A3 · 登录状态验证探测的适配器（D-346）。
 *
 * 走的是项目**唯一**的出站路径 `http-policy.ts::fetchFollowingRedirects`
 * （D-143：逐跳解析、全部地址过公网判定、socket 钉在已验证地址上），不新增
 * 第二条网络栈。
 *
 * 两条边界：
 *   - **只允许这一个 URL**：`policy.allow` 只放行探测地址本身，因此任何重定向
 *     都会在下一跳被拒——我们手工带上的 `Cookie` 头永远到不了第二个来源；
 *   - **不读响应体**：只取状态码，读完立刻取消 body，响应再大也占不住内存。
 *
 * 探测地址由 Provider 声明，且必须是「只有已登录才会返回 2xx」的普通页面；
 * 付费 / 年龄限制 / DRM 内容一律不得用作验证。
 */
import { fetchFollowingRedirects, publicHttpsOnly, type RedirectPolicy } from './http-policy.js';
import { AUTH_LIMITS } from '../auth/auth-constants.js';
import type { AuthValidationProbePort } from '../auth/auth-login-service.js';
import type { AuthProbeOutcome } from '../auth/validation.js';

/** `http-policy.ts` 自己抛的策略拒绝：与「站点没答复」是两回事。 */
const POLICY_REFUSALS = [
  'blocked outbound URL',
  'blocked resolved address',
  'no resolved address',
  'redirect loop detected',
];

export function createAuthValidationProbe(): AuthValidationProbePort {
  return {
    async probe({ url, cookieHeader }): Promise<AuthProbeOutcome> {
      const guard = publicHttpsOnly.allowResolvedAddress;
      const policy: RedirectPolicy = {
        // Exactly this URL and nothing else: a redirect is never followed, so
        // the Cookie header we carry can never reach a second origin.
        allow: (raw) => raw === url,
        ...(guard === undefined ? {} : { allowResolvedAddress: guard }),
      };
      try {
        const response = await fetchFollowingRedirects(
          url,
          {
            method: 'GET',
            headers: { cookie: cookieHeader, accept: '*/*' },
            signal: AbortSignal.timeout(AUTH_LIMITS.validationProbeTimeoutMs),
          },
          policy,
        );
        const status = response.status;
        await response.body?.cancel().catch(() => undefined);
        return { kind: 'status', status };
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        return POLICY_REFUSALS.some((prefix) => message.startsWith(prefix))
          ? { kind: 'blocked' }
          : { kind: 'unavailable' };
      }
    },
  };
}
