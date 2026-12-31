/**
 * A2 · Cookie Task Lease（D-343）—— 每任务一份独立的 Cookie 工作副本。
 *
 * 为什么必须一份一份发：随包 yt-dlp 的 `--cookies FILE` 是**读写**的（`--help`
 * 原文：`read cookies from and dump cookie jar in`），结束时会把 cookie jar 回写。
 * 多个并发任务共用同一个可写文件，等于让彼此覆盖对方的会话。
 *
 * 生命周期：acquire（解密 → 按站点过滤 → 物化）→ 使用 → release。应用崩溃后
 * 启动阶段 `sweep()` 清理残留；**不进回收站**（D-341 的受控例外，回收站会延长
 * 明文凭据的可恢复时间）。
 *
 * 删除走五道守卫（对标 `task-temp-cleanup.ts`）：形状（leaseId 必须是主进程
 * 颁发的 UUID）→ `lstat` 为真目录且非符号链接 / junction → `realpath` 后仍是
 * auth-work 根的直接子项 → 只删工作副本文件再 `rmdir`（**绝不递归**）→ 单次数量
 * 上限。清理失败只记稳定码（不含路径与内容），下次启动继续。
 */
import { join } from 'node:path';
import {
  AUTH_COOKIE_FILE_NAME, AUTH_ID_RE, AUTH_MAX_LEASE_REMOVALS, type AuthCode,
} from './auth-constants.js';
import { filterBySite, serializeNetscape, type ParsedCookie } from './cookie-parse.js';
import { isCredentialUsable } from './validation.js';
import type { AuthValidationStatus } from './auth-constants.js';

/** The disk surface the lease needs; injected so the logic stays unit-testable. */
export interface AuthWorkIo {
  mkdir(dir: string): Promise<void>;
  writeTextAtomic(path: string, text: string): Promise<void>;
  lstat(path: string): Promise<{
    isSymbolicLink(): boolean;
    isFile(): boolean;
    isDirectory(): boolean;
  }>;
  realpath(path: string): Promise<string>;
  readdir(dir: string): Promise<readonly string[]>;
  /** Direct unlink — NEVER the recycle bin (D-341). */
  unlink(path: string): Promise<void>;
  /** Non-recursive: a directory that still holds anything stays. */
  rmdir(path: string): Promise<void>;
}

export interface LeaseProfile {
  readonly profileId: string;
  readonly validationStatus: AuthValidationStatus;
}

export type ProfileCookiesResult =
  | { readonly ok: true; readonly value: { readonly profile: LeaseProfile; readonly cookies: readonly ParsedCookie[] } }
  | { readonly ok: false; readonly code: AuthCode };

export type LeaseResult =
  | { readonly ok: true; readonly leaseId: string; readonly cookiesFile: string; readonly cookieCount: number }
  | { readonly ok: false; readonly code: AuthCode };

export interface CookieTaskLease {
  /** `<dataDir>/auth-work` — never exposed to the renderer. */
  readonly authWorkDir: string;
  /**
   * Issue one working copy for `scopeId` (a task id, or a pre-check operation).
   * A second acquire for the same scope replaces nothing: it is refused, so a
   * scope can never own two writable copies.
   */
  acquire(input: {
    readonly scopeId: string;
    readonly profileId: string;
    readonly host: string;
  }): Promise<LeaseResult>;
  /** Idempotent: releasing a scope that holds nothing is a no-op. */
  release(scopeId: string): Promise<void>;
  /** Remove every lease directory no live scope owns (boot sweep). */
  sweep(): Promise<number>;
  /** Stable codes of cleanups that failed; retried by the next sweep. */
  readonly pendingCleanupCodes: readonly string[];
  activeCount(): number;
}

function stripTrailing(value: string): string {
  return value.replace(/[\\/]+$/, '');
}

function lastSegmentOf(path: string): string {
  const normalized = stripTrailing(path);
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  return index < 0 ? normalized : normalized.slice(index + 1);
}

function parentOf(path: string): string {
  const normalized = stripTrailing(path);
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  return index < 0 ? '' : index === 0 ? normalized.slice(0, 1) : normalized.slice(0, index);
}

/** Windows compares paths case-insensitively; POSIX does not. */
function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

export function createCookieTaskLease(deps: {
  readonly authWorkDir: string;
  readonly readProfileCookies: (profileId: string) => Promise<ProfileCookiesResult>;
  readonly io: AuthWorkIo;
  readonly newId: () => string;
}): CookieTaskLease {
  const root = stripTrailing(deps.authWorkDir);
  /** scopeId → the one lease that scope owns. */
  const active = new Map<string, { leaseId: string; dir: string }>();
  /** D-378: scopes with an acquire in flight, reserved synchronously. */
  const inflight = new Set<string>();
  /** Lease ids whose cleanup failed; retried by the next sweep. */
  const pending = new Set<string>();
  const pendingCodes = new Set<string>();

  const recordFailure = (code: AuthCode): void => {
    pendingCodes.add(code);
  };

  /**
   * Guarded removal of ONE lease directory. Returns true when the directory is
   * gone (or was never there); false means "leave it, retry next time".
   */
  const removeLeaseDir = async (leaseId: string): Promise<boolean> => {
    // Guard 1: the id must be one we could have minted — never a path fragment.
    if (!AUTH_ID_RE.test(leaseId)) return false;
    const dir = join(root, leaseId);
    let info: Awaited<ReturnType<AuthWorkIo['lstat']>>;
    try {
      info = await deps.io.lstat(dir);
    } catch {
      // Already gone (or never created) — nothing to clean, never an error.
      return true;
    }
    // Guard 2: a symlink / junction / stray file is never followed or deleted.
    if (info.isSymbolicLink() || !info.isDirectory()) return false;
    let resolvedDir: string;
    let resolvedRoot: string;
    try {
      [resolvedDir, resolvedRoot] = await Promise.all([
        deps.io.realpath(dir), deps.io.realpath(root),
      ]);
    } catch {
      return false;
    }
    // Guards 3 + 4: still the same direct child of the same root, same name.
    if (!samePath(parentOf(resolvedDir), resolvedRoot)) return false;
    if (!samePath(lastSegmentOf(resolvedDir), leaseId)) return false;

    const file = join(resolvedDir, AUTH_COOKIE_FILE_NAME);
    try {
      const fileInfo = await deps.io.lstat(file);
      if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) return false;
      await deps.io.unlink(file);
    } catch {
      // No working copy (or it vanished) — the directory may still be empty.
    }
    try {
      // Guard 5: non-recursive. Anything unexpected inside keeps the directory.
      await deps.io.rmdir(resolvedDir);
    } catch {
      return false;
    }
    return true;
  };

  const sweep = async (): Promise<number> => {
    const owned = new Set([...active.values()].map((entry) => entry.leaseId));
    let existing: readonly string[];
    try {
      existing = await deps.io.readdir(root);
    } catch {
      // No auth-work yet (A1 never writes one) — nothing to sweep.
      existing = [];
    }
    const present = new Set(existing);
    let removed = 0;
    const seen = new Set<string>();
    for (const leaseId of [...existing, ...pending]) {
      if (seen.has(leaseId)) continue;
      seen.add(leaseId);
      // A lease a live scope owns is never touched, however old it looks.
      if (owned.has(leaseId)) continue;
      // D-371: a pending id whose directory already vanished is forgotten
      // without consuming the removal budget or inflating the removed count.
      if (!present.has(leaseId)) {
        pending.delete(leaseId);
        continue;
      }
      if (removed >= AUTH_MAX_LEASE_REMOVALS) break;
      if (await removeLeaseDir(leaseId)) {
        pending.delete(leaseId);
        removed += 1;
      } else {
        pending.add(leaseId);
        recordFailure('AUTH_LEASE_CLEANUP_FAILED');
      }
    }
    return removed;
  };

  return {
    authWorkDir: root,
    // A getter, not a snapshot: the list must reflect the CURRENT failures.
    get pendingCleanupCodes(): readonly string[] { return [...pendingCodes]; },

    activeCount: () => active.size,

    async acquire(input) {
      if (!AUTH_ID_RE.test(input.profileId)) return { ok: false, code: 'AUTH_PROFILE_NOT_FOUND' };
      if (active.has(input.scopeId) || inflight.has(input.scopeId)) {
        return { ok: false, code: 'AUTH_LEASE_FAILED' };
      }
      // D-378: reserve the scope before the first await — two concurrent
      // acquires for the same scope both passed the map check and minted two
      // plaintext working copies (one became an orphan for the next sweep).
      inflight.add(input.scopeId);
      try {
        const read = await deps.readProfileCookies(input.profileId);
        if (!read.ok) return { ok: false, code: read.code };
        // 「凭据失效」是明确拒绝：绑定了一个已失效的账号，不等于可以匿名下载。
        if (!isCredentialUsable(read.value.profile.validationStatus)) {
          return { ok: false, code: 'AUTH_CREDENTIAL_EXPIRED' };
        }
        // D-348: the copy carries this SITE's cookies (parent / child hosts of the
        // download URL included), never another site's — see `cookieBelongsToSite`.
        const cookies = filterBySite(read.value.cookies, input.host);
        if (cookies.length === 0) return { ok: false, code: 'AUTH_NO_COOKIES_FOR_HOST' };

        const leaseId = deps.newId();
        if (!AUTH_ID_RE.test(leaseId)) return { ok: false, code: 'AUTH_LEASE_FAILED' };
        const dir = join(root, leaseId);
        const cookiesFile = join(dir, AUTH_COOKIE_FILE_NAME);
        try {
          await deps.io.mkdir(dir);
          await deps.io.writeTextAtomic(cookiesFile, serializeNetscape(cookies));
        } catch {
          // 不留半成品：目录或文件写失败都当场回收，失败本身仍然如实上报。
          await removeLeaseDir(leaseId).catch(() => undefined);
          return { ok: false, code: 'AUTH_LEASE_FAILED' };
        }
        active.set(input.scopeId, { leaseId, dir });
        return { ok: true, leaseId, cookiesFile, cookieCount: cookies.length };
      } finally {
        inflight.delete(input.scopeId);
      }
    },

    async release(scopeId) {
      const held = active.get(scopeId);
      if (held === undefined) return;
      // 先摘除：即使清理失败，这个 scope 也不再持有副本，残留交给 sweep。
      active.delete(scopeId);
      if (!(await removeLeaseDir(held.leaseId))) {
        pending.add(held.leaseId);
        recordFailure('AUTH_LEASE_CLEANUP_FAILED');
      }
    },

    sweep,
  };
}
