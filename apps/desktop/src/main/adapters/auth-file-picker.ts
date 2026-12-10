/**
 * 认证导入的原生文件选择 + **有界**读取。
 *
 * 与 `txt-file-picker.ts` 同构：主进程拥有对话框与文件系统，Renderer 既不传路径
 * 也拿不到路径。差别在读取方式——这里不用 `stat()` + `readFile()`，而是开句柄后
 * 循环读进一个固定上限的缓冲区：文件在 stat 之后变大、或是被替换成更大的文件，
 * 都越不过 `AUTH_LIMITS.maxFileBytes`（任务书明确要求不能只依赖一次事前 stat）。
 *
 * 路径只用于扩展名判断与读取，从不离开本函数。
 */
import { dialog } from 'electron';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { AUTH_LIMITS, type AuthCode } from '../auth/auth-constants.js';
import type { AuthFilePickerPort, AuthFilePickerResult } from '../auth/auth-service.js';

const TITLE = '选择 cookies.txt / Choose a cookies.txt file';

function failure(code: AuthCode): AuthFilePickerResult {
  return { canceled: false, code, bytes: new Uint8Array(0) };
}

export function createAuthFilePicker(): AuthFilePickerPort {
  return {
    async pick(): Promise<AuthFilePickerResult> {
      const chosen = await dialog.showOpenDialog({
        title: TITLE,
        filters: [{ name: 'Netscape cookies (*.txt)', extensions: ['txt'] }],
        properties: ['openFile'],
      });
      if (chosen.canceled || chosen.filePaths.length === 0) {
        return { canceled: true, code: '', bytes: new Uint8Array(0) };
      }
      const filePath = chosen.filePaths[0] ?? '';
      if (extname(filePath).toLowerCase() !== '.txt') return failure('AUTH_FILE_NOT_FOUND');

      const handle = await open(filePath, 'r').catch(() => null);
      if (handle === null) return failure('AUTH_FILE_NOT_FOUND');
      try {
        const info = await handle.stat();
        if (!info.isFile()) return failure('AUTH_FILE_NOT_FOUND');
        // 多读 1 字节用来判定「超过上限」；内存占用因此恒定为 max+1。
        const buffer = Buffer.alloc(AUTH_LIMITS.maxFileBytes + 1);
        let filled = 0;
        while (filled < buffer.length) {
          const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
          if (bytesRead === 0) break;
          filled += bytesRead;
        }
        if (filled > AUTH_LIMITS.maxFileBytes) return failure('AUTH_FILE_TOO_LARGE');
        return { canceled: false, code: '', bytes: buffer.subarray(0, filled) };
      } catch {
        return failure('AUTH_FILE_NOT_FOUND');
      } finally {
        await handle.close().catch(() => undefined);
      }
    },
  };
}
