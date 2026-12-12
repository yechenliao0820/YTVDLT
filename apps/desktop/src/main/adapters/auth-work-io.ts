/**
 * A2 · 租约目录的真实文件系统实现（D-343）。
 *
 * 与 `adapters/temp-dir-io.ts` 同一个理由：决策逻辑（`auth/cookie-task-lease.ts`）
 * 用假对象单测，只有这个文件碰磁盘。
 *
 * 删除原语只有 `unlink` / `rmdir`（非递归）——**不进回收站**（D-341 的受控例外：
 * 回收站会延长明文凭据的可恢复时间）。`lstat` 是唯一新增能力：租约守卫必须能
 * 区分「真目录 / 真文件」与符号链接、junction，`FileSystemPort` 没有它。
 */
import { promises as fs } from 'node:fs';
import type { FileSystemPort } from '@ytvdlt/shared';
import type { AuthWorkIo } from '../auth/cookie-task-lease.js';

export function createAuthWorkIo(port: FileSystemPort): AuthWorkIo {
  return {
    mkdir: (dir) => port.mkdir(dir),
    writeTextAtomic: (path, text) => port.writeTextAtomic(path, text),
    lstat: (path) => fs.lstat(path),
    realpath: (path) => (port.realpath === undefined
      ? fs.realpath(path)
      : port.realpath(path)),
    readdir: (dir) => port.readdir(dir),
    unlink: (path) => port.unlink(path),
    rmdir: (path) => port.rmdir(path),
  };
}
