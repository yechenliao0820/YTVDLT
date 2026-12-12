/**
 * A2 (D-343) · 租约目录的真实文件系统适配器。
 *
 * 断言重点：`lstat` 真的能区分真目录 / 真文件 / 符号链接（`FileSystemPort` 没有它，
 * 这是租约五道守卫的支点）；删除原语只有 unlink / 非递归 rmdir——**不进回收站**；
 * 端口没给 `realpath` 时回落到 `node:fs`。
 */
import { mkdtemp, mkdir, writeFile, readdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FileSystemPort } from '@ytvdlt/shared';
import { fileSystemPort } from '../../apps/desktop/src/main/adapters/node-fs-port.js';
import { createAuthWorkIo } from '../../apps/desktop/src/main/adapters/auth-work-io.js';

const roots: string[] = [];

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ytvdlt-auth-work-'));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  // Only the scratch dirs this file created; a direct rm, never the recycle bin.
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('auth work io · 真实文件系统', () => {
  it('writes a lease directory, reports it honestly and removes it', async () => {
    const root = await scratch();
    const io = createAuthWorkIo(fileSystemPort());
    const leaseDir = join(root, 'lease-1');
    const file = join(leaseDir, 'cookies.txt');

    await io.mkdir(leaseDir);
    await io.writeTextAtomic(file, '# Netscape HTTP Cookie File\n');

    const dirInfo = await io.lstat(leaseDir);
    expect(dirInfo.isDirectory()).toBe(true);
    expect(dirInfo.isSymbolicLink()).toBe(false);
    const fileInfo = await io.lstat(file);
    expect(fileInfo.isFile()).toBe(true);
    expect(fileInfo.isSymbolicLink()).toBe(false);

    expect(await io.readdir(root)).toContain('lease-1');
    expect(await io.realpath(leaseDir)).toContain('lease-1');

    // Direct unlink + non-recursive rmdir: nothing goes to the recycle bin.
    await io.unlink(file);
    await io.rmdir(leaseDir);
    expect(await io.readdir(root)).not.toContain('lease-1');
  });

  it('rmdir refuses a directory that still holds something (never recursive)', async () => {
    const root = await scratch();
    const io = createAuthWorkIo(fileSystemPort());
    const leaseDir = join(root, 'lease-2');
    await io.mkdir(leaseDir);
    await io.writeTextAtomic(join(leaseDir, 'cookies.txt'), 'x');
    await expect(io.rmdir(leaseDir)).rejects.toThrow();
  });

  it('lstat reports a symlink as a symlink, so the guard never follows it', async () => {
    const root = await scratch();
    const target = join(root, 'real');
    await mkdir(target);
    const link = join(root, 'link');
    await symlink(target, link, 'junction').catch(() => symlink(target, link));
    const io = createAuthWorkIo(fileSystemPort());
    const info = await io.lstat(link);
    expect(info.isSymbolicLink()).toBe(true);
  });

  it('lstat rejects a path that does not exist', async () => {
    const root = await scratch();
    const io = createAuthWorkIo(fileSystemPort());
    await expect(io.lstat(join(root, 'missing'))).rejects.toThrow();
  });

  it('falls back to node:fs realpath when the port does not provide one', async () => {
    const root = await scratch();
    const port = fileSystemPort();
    const withoutRealpath = { ...port } as FileSystemPort & { realpath?: unknown };
    delete withoutRealpath.realpath;
    const io = createAuthWorkIo(withoutRealpath as FileSystemPort);
    const file = join(root, 'cookies.txt');
    await writeFile(file, 'x');
    const resolved = await io.realpath(file);
    expect(resolved.endsWith('cookies.txt')).toBe(true);
    expect(await readdir(root)).toContain('cookies.txt');
  });
});
