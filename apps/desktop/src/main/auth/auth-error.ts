import type { AuthCode } from './auth-constants.js';

/**
 * 认证链路的内部错误：只带稳定码。
 *
 * 刻意不带 `detail` / 原始异常消息：凭据路径、Cookie 值、文件名都可能出现在
 * Node 的 errno 消息里，而这条链路的错误会经 IPC 回到 Renderer，也会进日志。
 */
export class AuthError extends Error {
  readonly code: AuthCode;

  constructor(code: AuthCode) {
    super(code);
    this.name = 'AuthError';
    this.code = code;
  }
}

export function isAuthError(error: unknown): error is AuthError {
  return error instanceof AuthError;
}
