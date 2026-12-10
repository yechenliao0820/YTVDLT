/**
 * A1 · Cookie Vault（D-342）—— 凭据的加密落盘。
 *
 * 零 `electron` import：safeStorage 经 `SafeStoragePort` 注入，所以本文件可离线单测。
 * 加密不可用一律 fail-closed，绝不降级明文；密文损坏只报稳定码，不覆盖写。
 */
import { join } from 'node:path';
import type { FileSystemPort } from '@ytvdlt/shared';
import { isMissingFileError } from '@ytvdlt/core';
import { AUTH_ID_RE, VAULT_FILE_SUFFIX } from './auth-constants.js';
import { AuthError } from './auth-error.js';

/**
 * Electron 45.2.2 `safeStorage` 的窄切片。
 *
 * 只用异步三件套：Electron 45 里 `isEncryptionAvailable` / `encryptString` /
 * `decryptString` 三个同步 API 已全部 `@deprecated`；`getSelectedStorageBackend()`
 * 是 `@platform linux`，Windows 不可调；`setUsePlainTextEncryption()` 是
 * 「静默降级明文」的入口，本项目禁止调用。
 */
export interface SafeStoragePort {
  isAvailable(): Promise<boolean>;
  encrypt(plainText: string): Promise<Uint8Array>;
  decrypt(cipher: Uint8Array): Promise<{
    readonly value: string;
    readonly shouldReEncrypt: boolean;
  }>;
}

export interface CookieVault {
  write(profileId: string, netscapeText: string): Promise<void>;
  /** A2 的任务租约从这条读取明文；Profile 不存在时抛 `AUTH_PROFILE_NOT_FOUND`。 */
  read(profileId: string): Promise<string>;
  remove(profileId: string): Promise<void>;
}

export function createCookieVault(deps: {
  readonly fs: FileSystemPort;
  readonly safeStorage: SafeStoragePort;
  readonly vaultDir: string;
}): CookieVault {
  /**
   * profileId 会从 Renderer 回到主进程（删除通道），所以它必须先过形状校验再拼路径：
   * 不匹配 UUID 形状的一律当作「不存在」，绝不参与 `join`。
   */
  const pathOf = (profileId: string): string => {
    if (!AUTH_ID_RE.test(profileId)) throw new AuthError('AUTH_PROFILE_NOT_FOUND');
    return join(deps.vaultDir, `${profileId}${VAULT_FILE_SUFFIX}`);
  };

  const assertAvailable = async (): Promise<void> => {
    if (!(await deps.safeStorage.isAvailable())) {
      throw new AuthError('AUTH_ENCRYPTION_UNAVAILABLE');
    }
  };

  return {
    async write(profileId, netscapeText) {
      const target = pathOf(profileId);
      await assertAvailable();
      let cipher: Uint8Array;
      try {
        cipher = await deps.safeStorage.encrypt(netscapeText);
      } catch {
        throw new AuthError('AUTH_ENCRYPTION_UNAVAILABLE');
      }
      try {
        await deps.fs.writeBytesAtomic(target, cipher);
      } catch {
        throw new AuthError('AUTH_WRITE_FAILED');
      }
    },

    async read(profileId) {
      const target = pathOf(profileId);
      await assertAvailable();
      let cipher: Uint8Array;
      try {
        cipher = await deps.fs.readBytes(target);
      } catch (error) {
        // 只有 ENOENT / ENOTDIR 才算「没有这份凭据」；其余读错误不得被抹平成不存在。
        if (isMissingFileError(error)) throw new AuthError('AUTH_PROFILE_NOT_FOUND');
        throw new AuthError('AUTH_VAULT_CORRUPT');
      }
      let decrypted: { value: string; shouldReEncrypt: boolean };
      try {
        decrypted = await deps.safeStorage.decrypt(cipher);
      } catch {
        throw new AuthError('AUTH_VAULT_CORRUPT');
      }
      if (decrypted.shouldReEncrypt) {
        // 密钥轮换：重新加密写回。写失败不否定这次读到的明文。
        try {
          await deps.fs.writeBytesAtomic(target, await deps.safeStorage.encrypt(decrypted.value));
        } catch { /* 下次读取会再试 */ }
      }
      return decrypted.value;
    },

    async remove(profileId) {
      const target = pathOf(profileId);
      try {
        await deps.fs.unlink(target);
      } catch (error) {
        if (!isMissingFileError(error)) throw new AuthError('AUTH_WRITE_FAILED');
      }
    },
  };
}
