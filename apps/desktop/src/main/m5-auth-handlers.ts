/**
 * A1 · 认证域 IPC handler（D-342）—— 第七域，只经 `m5-channels.ts` 组合根注册。
 *
 * 四个通道的共同约束：
 *   - payload 过 `validateM5Payload` 白名单，多一个键直接抛错；
 *   - **绝不接受路径**：导入由主进程弹原生对话框，Renderer 只拿到不可预测的票据 id；
 *   - 只回非敏感 DTO 与稳定错误码，不回任何含 Cookie 值 / 文件名的自由文本；
 *   - `deps.auth` 缺席时回稳定码，不回落任何 fixture。
 */
import { IPC_CHANNELS } from '@ytvdlt/shared';
import { AUTH_ID_RE, AUTH_LIMITS } from './auth/auth-constants.js';
import type { AuthService } from './auth/auth-service.js';
import { validateM5Payload } from './m5-contracts.js';
import type { M5Handler, M5HandlerContext, M5HandlerMap } from './m5-channels.js';

/** 通道层需要的窄切片；实现是 `auth/auth-service.ts`。 */
export type AuthPortLike = AuthService;

const CONTROL_RE = /[\u0000-\u001F\u007F]/;

/**
 * 发起调用的 webContents id。
 *
 * bootstrap 已经用 `assertTrustedIpcSender` 把 sender 限制在本窗口主 frame 的可信本地页，
 * 这里再取一层 id 是为了让导入票据**绑定发起它的那个 webContents**：别的窗口即使
 * 猜到票据 id 也消费不了。拿不到 id 一律拒绝（fail-closed）。
 */
function senderIdOf(event: unknown): number | null {
  if (event === null || typeof event !== 'object') return null;
  const id = (event as { readonly sender?: { readonly id?: unknown } }).sender?.id;
  return typeof id === 'number' && Number.isInteger(id) ? id : null;
}

function assertId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !AUTH_ID_RE.test(value)) {
    throw new Error(`[m5-ipc] ${label} must be an opaque id`);
  }
  return value;
}

export function createAuthHandlers(ctx: M5HandlerContext): M5HandlerMap {
  const handlers = new Map<string, M5Handler>();
  const auth = ctx.deps.auth;

  handlers.set(IPC_CHANNELS.AUTH_PROFILE_LIST, async (payload) => {
    validateM5Payload(IPC_CHANNELS.AUTH_PROFILE_LIST, payload);
    if (auth === undefined) return { available: false, profiles: [], code: 'AUTH_UNAVAILABLE' };
    const result = await auth.list();
    return result.ok
      ? { available: true, profiles: result.value }
      : { available: true, profiles: [], code: result.code };
  });

  handlers.set(IPC_CHANNELS.AUTH_PROFILE_IMPORT, async (payload, event) => {
    validateM5Payload(IPC_CHANNELS.AUTH_PROFILE_IMPORT, payload);
    if (auth === undefined) return { ok: false, code: 'AUTH_UNAVAILABLE' };
    const result = await auth.beginImport(senderIdOf(event));
    return result.ok ? { ok: true, ...result.value } : { ok: false, code: result.code };
  });

  handlers.set(IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM, async (payload, event) => {
    const record = validateM5Payload(IPC_CHANNELS.AUTH_PROFILE_IMPORT_CONFIRM, payload);
    const importId = assertId(record['importId'], 'importId');
    const rawName = record['displayName'];
    if (rawName !== undefined) {
      if (typeof rawName !== 'string'
        || rawName.length > AUTH_LIMITS.maxDisplayNameChars
        || CONTROL_RE.test(rawName)) {
        throw new Error('[m5-ipc] displayName must be a short printable string');
      }
    }
    const rawDomains = record['domains'];
    let domains: readonly string[] | undefined;
    if (rawDomains !== undefined) {
      if (!Array.isArray(rawDomains)
        || rawDomains.length > AUTH_LIMITS.maxDomainsPerProfile
        || rawDomains.some((entry) => typeof entry !== 'string' || entry.length > 253)) {
        throw new Error('[m5-ipc] domains must be a bounded string array');
      }
      domains = rawDomains as readonly string[];
    }
    if (auth === undefined) return { ok: false, code: 'AUTH_UNAVAILABLE' };
    const result = await auth.confirmImport(senderIdOf(event), {
      importId,
      ...(rawName === undefined ? {} : { displayName: rawName as string }),
      ...(domains === undefined ? {} : { domains }),
    });
    return result.ok
      ? { ok: true, profile: result.value.profile, replaced: result.value.replaced }
      : { ok: false, code: result.code };
  });

  handlers.set(IPC_CHANNELS.AUTH_PROFILE_DELETE, async (payload) => {
    const record = validateM5Payload(IPC_CHANNELS.AUTH_PROFILE_DELETE, payload);
    const profileId = assertId(record['profileId'], 'profileId');
    if (auth === undefined) return { ok: false, code: 'AUTH_UNAVAILABLE' };
    const result = await auth.deleteProfile(profileId);
    return result.ok ? { ok: true } : { ok: false, code: result.code };
  });

  return handlers;
}
