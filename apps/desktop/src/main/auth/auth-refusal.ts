/**
 * A2 · 入队前的认证解析结果与拒绝（D-343）。
 *
 * 入队是「解析只发生一次」的那个点：这里给出的绑定会被写进 `TaskRecord.auth`，
 * 下载期只按它签发租约。因此**解析失败必须拒绝入队**，绝不能「当作没有 Profile」
 * 继续——那正是业主确认要禁止的静默换账号。
 */
import type { AuthCode } from './auth-constants.js';

export interface AuthBinding {
  readonly profileId: string;
  readonly providerId: string;
}

export type AuthIntakeResolution =
  | { readonly ok: true; readonly binding: AuthBinding | null }
  | { readonly ok: false; readonly code: AuthCode; readonly message: string };

const REFUSAL_MESSAGES: Readonly<Partial<Record<AuthCode, string>>> = {
  AUTH_VAULT_CORRUPT: '凭据存储已损坏，无法判断本次下载应使用哪个账号，已取消本次下载',
  AUTH_PROFILE_NOT_FOUND: '指定的账号不存在，已取消本次下载',
  AUTH_DOMAIN_NOT_ALLOWED: '指定的账号不覆盖该链接的域名，已取消本次下载',
};

const DEFAULT_REFUSAL_MESSAGE = '认证凭据不可用，已取消本次下载';

/** The user-facing sentence for a refusal (the renderer may localise the code). */
export function authRefusalMessage(code: AuthCode): string {
  return REFUSAL_MESSAGES[code] ?? DEFAULT_REFUSAL_MESSAGE;
}

/** Tagged refusal error — same shape as the D-254 / D-279 root refusals. */
export function authRefusalError(code: AuthCode): Error {
  const error = new Error(authRefusalMessage(code));
  (error as Error & { code?: string }).code = code;
  return error;
}

export function authRefusalCode(error: unknown): AuthCode | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('AUTH_') ? (code as AuthCode) : null;
}

/**
 * Resolve the binding for ONE url. Throws the tagged refusal when the store
 * cannot answer — the three intakes turn that into a refusal (single) or a
 * per-item failure row (TXT / playlist), never into a silent anonymous run.
 */
export async function resolveBindingFor(
  resolveAuth: ((url: string) => Promise<AuthIntakeResolution>) | undefined,
  url: string,
): Promise<AuthBinding | null> {
  if (resolveAuth === undefined) return null;
  const resolved = await resolveAuth(url);
  if (!resolved.ok) throw authRefusalError(resolved.code);
  return resolved.binding;
}

/** Batch failure row text: `<code>：<message>`, the same shape as the D-279 rows. */
export function authRefusalReason(error: unknown): string {
  const code = authRefusalCode(error);
  if (code === null) return error instanceof Error ? error.message : String(error);
  return `${code}：${(error as Error).message}`;
}
