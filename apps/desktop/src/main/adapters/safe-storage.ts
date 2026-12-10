/**
 * Electron 45.2.2 `safeStorage` 适配器（唯一 import electron 的认证适配器之一）。
 *
 * 只用异步三件套：Electron 45 里三个同步 API 已全部 `@deprecated`。
 * `getSelectedStorageBackend()` 是 `@platform linux`，Windows 上不可调用；
 * `setUsePlainTextEncryption()` 会把加密降级成明文，本项目**不调用**——
 * 加密不可用时由 `cookie-vault.ts` fail-closed 拒绝，而不是悄悄降级。
 */
import { safeStorage } from 'electron';
import type { SafeStoragePort } from '../auth/cookie-vault.js';

export function createSafeStoragePort(): SafeStoragePort {
  return {
    isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: (plainText: string) => safeStorage.encryptStringAsync(plainText),
    async decrypt(cipher: Uint8Array) {
      const result = await safeStorage.decryptStringAsync(Buffer.from(cipher));
      return { value: result.result, shouldReEncrypt: result.shouldReEncrypt };
    },
  };
}
