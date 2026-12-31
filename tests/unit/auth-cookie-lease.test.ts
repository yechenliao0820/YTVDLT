/**
 * A2 (D-343) · Cookie Task Lease —— 每任务一份独立工作副本。
 *
 * 断言重点：不同 scope 拿到不同文件、只带得着本 host 的 Cookie、释放与清扫走
 * 五道守卫且**不进回收站**、清理失败只记稳定码并留待下次、崩溃残留可被清扫。
 */
import { normalize } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createCookieTaskLease, type AuthWorkIo, type ProfileCookiesResult,
} from '../../apps/desktop/src/main/auth/cookie-task-lease.js';
import { parseNetscapeCookies, type ParsedCookie } from '../../apps/desktop/src/main/auth/cookie-parse.js';

const ROOT = 'C:/data/auth-work';
const NOW_SEC = 1_800_000_000;
const SECRET = 'TOP-SECRET-COOKIE-VALUE';

function line(domain: string, name: string, value: string, hostOnly = false): string {
  const field = hostOnly ? domain : `.${domain}`;
  return [field, 'TRUE', '/', 'FALSE', String(NOW_SEC + 3600), name, value].join('\t');
}

function parse(lines: readonly string[]): readonly ParsedCookie[] {
  const text = ['# Netscape HTTP Cookie File', ...lines].join('\n');
  const parsed = parseNetscapeCookies(new TextEncoder().encode(text), NOW_SEC);
  if (!parsed.ok) throw new Error(`fixture rejected: ${parsed.code}`);
  return parsed.cookies;
}

interface FakeIo {
  readonly io: AuthWorkIo;
  readonly files: Map<string, string>;
  readonly dirs: Set<string>;
  readonly symlinks: Set<string>;
  readonly unlinked: string[];
  failRmdir: boolean;
  failWrite: boolean;
}

function fakeIo(): FakeIo {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const symlinks = new Set<string>();
  const unlinked: string[] = [];
  const state = { failRmdir: false, failWrite: false };
  const parentOf = (path: string): string => {
    const normalized = normalize(path);
    const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
    return index < 0 ? '' : normalized.slice(0, index);
  };
  const lastOf = (path: string): string => {
    const normalized = normalize(path);
    const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
    return index < 0 ? normalized : normalized.slice(index + 1);
  };
  const io: AuthWorkIo = {
    async mkdir(dir) { dirs.add(normalize(dir)); },
    async writeTextAtomic(path, text) {
      if (state.failWrite) throw new Error('ENOSPC');
      files.set(normalize(path), text);
    },
    async lstat(path) {
      const key = normalize(path);
      if (symlinks.has(key)) {
        return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false };
      }
      if (dirs.has(key)) {
        return { isSymbolicLink: () => false, isFile: () => false, isDirectory: () => true };
      }
      if (files.has(key)) {
        return { isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false };
      }
      throw new Error(`ENOENT: ${path}`);
    },
    // The real `fs.realpath` returns one consistent spelling for both sides;
    // an identity stub must do the same or the containment comparison is a lie.
    async realpath(path) { return normalize(path); },
    async readdir(dir) {
      const names = new Set<string>();
      const target = normalize(dir);
      for (const key of [...dirs, ...files.keys()]) {
        if (parentOf(key) === target) names.add(lastOf(key));
      }
      return [...names];
    },
    async unlink(path) { files.delete(normalize(path)); unlinked.push(path); },
    async rmdir(path) {
      if (state.failRmdir) throw new Error('EPERM');
      const key = normalize(path);
      if (!dirs.has(key)) throw new Error(`ENOENT: ${path}`);
      for (const file of files.keys()) {
        if (parentOf(file) === key) throw new Error('ENOTEMPTY');
      }
      dirs.delete(key);
    },
  };
  return {
    io, files, dirs, symlinks, unlinked,
    get failRmdir() { return state.failRmdir; },
    set failRmdir(value: boolean) { state.failRmdir = value; },
    get failWrite() { return state.failWrite; },
    set failWrite(value: boolean) { state.failWrite = value; },
  };
}

let seq = 0;
function nextId(): string {
  seq += 1;
  return `${String(seq).padStart(8, '0')}-2222-3333-4444-555555555555`;
}

function build(options: {
  cookies?: readonly ParsedCookie[];
  status?: 'imported' | 'expired';
  failRead?: 'AUTH_PROFILE_NOT_FOUND' | 'AUTH_VAULT_CORRUPT';
  /** D-378: hold the profile read open so two acquires can interleave. */
  readGate?: Promise<void>;
} = {}) {
  const fake = fakeIo();
  const readProfileCookies = async (profileId: string): Promise<ProfileCookiesResult> => {
    if (options.readGate !== undefined) await options.readGate;
    if (options.failRead !== undefined) return { ok: false, code: options.failRead };
    return {
      ok: true,
      value: {
        profile: { profileId, validationStatus: options.status ?? 'imported' },
        cookies: options.cookies ?? parse([line('example.com', 'sid', SECRET)]),
      },
    };
  };
  const lease = createCookieTaskLease({
    authWorkDir: ROOT,
    readProfileCookies,
    io: fake.io,
    newId: nextId,
  });
  return { lease, fake };
}

const PROFILE = '11111111-2222-3333-4444-555555555555';

describe('cookie task lease · 签发', () => {
  it('writes one working copy under <auth-work>/<leaseId>/cookies.txt', async () => {
    const { lease, fake } = build();
    const result = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.cookiesFile.endsWith('cookies.txt')).toBe(true);
    expect(result.cookieCount).toBe(1);
    expect(fake.files.get(result.cookiesFile)).toContain(SECRET);
    expect(lease.activeCount()).toBe(1);
  });

  it('gives every task its OWN file (concurrent tasks never share a writable jar)', async () => {
    const { lease } = build();
    const a = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    const b = await lease.acquire({ scopeId: 'task-B', profileId: PROFILE, host: 'example.com' });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.cookiesFile).not.toBe(b.cookiesFile);
    expect(a.leaseId).not.toBe(b.leaseId);
  });

  it('carries ONLY the cookies that reach this host', async () => {
    const cookies = parse([
      line('example.com', 'sid', SECRET),
      line('other.com', 'sid', 'OTHER-SECRET'),
      line('sub.example.com', 'sid', 'SUB-SECRET', true),
    ]);
    const { lease, fake } = build({ cookies });
    const result = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'www.example.com' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const text = fake.files.get(result.cookiesFile) ?? '';
    // domain cookie `example.com` covers the subdomain; host-only `sub.example.com` does not.
    expect(text).toContain(SECRET);
    expect(text).not.toContain('OTHER-SECRET');
    expect(text).not.toContain('SUB-SECRET');
  });

  it('refuses a bound profile that has no cookie for this host (no anonymous downgrade)', async () => {
    const { lease } = build({ cookies: parse([line('other.com', 'sid', SECRET)]) });
    const result = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    expect(result).toEqual({ ok: false, code: 'AUTH_NO_COOKIES_FOR_HOST' });
  });

  it('refuses an expired profile', async () => {
    const { lease } = build({ status: 'expired' });
    const result = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    expect(result).toEqual({ ok: false, code: 'AUTH_CREDENTIAL_EXPIRED' });
  });

  it('passes a deleted / corrupt profile through as its own stable code', async () => {
    const gone = build({ failRead: 'AUTH_PROFILE_NOT_FOUND' });
    await expect(gone.lease.acquire({ scopeId: 't', profileId: PROFILE, host: 'example.com' }))
      .resolves.toEqual({ ok: false, code: 'AUTH_PROFILE_NOT_FOUND' });
    const corrupt = build({ failRead: 'AUTH_VAULT_CORRUPT' });
    await expect(corrupt.lease.acquire({ scopeId: 't', profileId: PROFILE, host: 'example.com' }))
      .resolves.toEqual({ ok: false, code: 'AUTH_VAULT_CORRUPT' });
  });

  it('never lets a renderer-shaped id reach the path', async () => {
    const { lease } = build();
    const result = await lease.acquire({ scopeId: 't', profileId: '../../etc/passwd', host: 'example.com' });
    expect(result).toEqual({ ok: false, code: 'AUTH_PROFILE_NOT_FOUND' });
  });

  it('refuses a second lease for the same scope', async () => {
    const { lease } = build();
    await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    const again = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    expect(again).toEqual({ ok: false, code: 'AUTH_LEASE_FAILED' });
  });

  it('D-378: concurrent acquires for the same scope never mint two working copies', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { lease, fake } = build({ readGate: gate });
    const first = lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    const second = lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a.ok).toBe(true);
    // The scope is reserved synchronously: the second caller is refused even
    // though the first has not reached `active.set` yet.
    expect(b).toEqual({ ok: false, code: 'AUTH_LEASE_FAILED' });
    expect(lease.activeCount()).toBe(1);
    expect(fake.dirs.size).toBe(1);
    expect(fake.files.size).toBe(1);
  });

  it('D-378: a refused concurrent acquire does not block the scope once the first one fails', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { lease, fake } = build({ readGate: gate });
    fake.failWrite = true;
    const first = lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    const second = lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual({ ok: false, code: 'AUTH_LEASE_FAILED' });
    expect(b).toEqual({ ok: false, code: 'AUTH_LEASE_FAILED' });
    fake.failWrite = false;
    const retry = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    expect(retry.ok).toBe(true);
  });

  it('leaves no half-written directory behind when the write fails', async () => {
    const { lease, fake } = build();
    fake.failWrite = true;
    const result = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    expect(result).toEqual({ ok: false, code: 'AUTH_LEASE_FAILED' });
    expect(lease.activeCount()).toBe(0);
    expect([...fake.dirs]).toHaveLength(0);
  });
});

describe('cookie task lease · 释放与清扫', () => {
  it('removes the working copy with a direct unlink (never the recycle bin)', async () => {
    const { lease, fake } = build();
    const result = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    await lease.release('task-A');
    expect(fake.unlinked).toEqual([result.cookiesFile]);
    expect(fake.files.size).toBe(0);
    expect(fake.dirs.size).toBe(0);
    expect(lease.activeCount()).toBe(0);
  });

  it('releasing a scope that holds nothing is a no-op', async () => {
    const { lease, fake } = build();
    await lease.release('never-acquired');
    expect(fake.unlinked).toEqual([]);
  });

  it('sweeps leftovers from a crash but never touches a live lease', async () => {
    const { lease, fake } = build();
    // A crashed run left one directory behind.
    const stale = normalize(`${ROOT}/deadbeef-2222-3333-4444-555555555555`);
    fake.dirs.add(stale);
    fake.files.set(normalize(`${stale}/cookies.txt`), 'stale');
    const live = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    expect(live.ok).toBe(true);
    if (!live.ok) return;

    const removed = await lease.sweep();
    expect(removed).toBe(1);
    expect(fake.files.has(live.cookiesFile)).toBe(true);
    expect(lease.activeCount()).toBe(1);
  });

  it('never follows a symlinked lease directory', async () => {
    const { lease, fake } = build();
    const dir = normalize(`${ROOT}/deadbeef-2222-3333-4444-555555555555`);
    fake.symlinks.add(dir);
    const removed = await lease.sweep();
    expect(removed).toBe(0);
    expect(fake.symlinks.has(dir)).toBe(true);
  });

  it('records a stable code (no path, no cookie) and retries on the next sweep', async () => {
    const { lease, fake } = build();
    const result = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    fake.failRmdir = true;
    await lease.release('task-A');
    expect(lease.pendingCleanupCodes).toEqual(['AUTH_LEASE_CLEANUP_FAILED']);
    // The code carries no path and no value.
    expect(JSON.stringify(lease.pendingCleanupCodes)).not.toContain('auth-work');
    expect(JSON.stringify(lease.pendingCleanupCodes)).not.toContain(SECRET);

    fake.failRmdir = false;
    const removed = await lease.sweep();
    expect(removed).toBe(1);
    expect(fake.dirs.size).toBe(0);
  });

  it('D-371: a pending lease whose directory vanished is forgotten without being counted as removed', async () => {
    const { lease, fake } = build();
    const result = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE, host: 'example.com' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    fake.failRmdir = true;
    await lease.release('task-A');
    expect(lease.pendingCleanupCodes).toEqual(['AUTH_LEASE_CLEANUP_FAILED']);
    // The directory vanished outside the app before the next sweep.
    fake.dirs.clear();
    fake.files.clear();
    fake.failRmdir = false;
    expect(await lease.sweep()).toBe(0);
  });

  it('a sweep on a fresh install (no auth-work yet) removes nothing and throws nothing', async () => {
    const { lease } = build();
    await expect(lease.sweep()).resolves.toBe(0);
  });
});
