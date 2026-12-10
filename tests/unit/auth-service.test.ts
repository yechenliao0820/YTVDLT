/**
 * D-342 · A1 认证服务（两步导入 / 替换 / 删除 / A2 租约取用口）。
 *
 * 断言重点：Renderer 拿到的 DTO 里不出现任何 Cookie 值；域名范围之外的选择被拒；
 * 替换与删除不会留下孤儿密文；写入失败时内存与磁盘都不留半提交。
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigStore } from '@ytvdlt/core';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';
import { createAuthService, type AuthFilePickerPort } from '../../apps/desktop/src/main/auth/auth-service.js';
import type { SafeStoragePort } from '../../apps/desktop/src/main/auth/cookie-vault.js';

const NOW_MS = 1_800_000_000_000;
const NOW_SEC = Math.floor(NOW_MS / 1000);
const DATA_DIR = 'C:/data';
const SECRET = 'TOP-SECRET-COOKIE-VALUE';

function line(domain: string, name: string, value: string, expiration = NOW_SEC + 3600): string {
  return [domain, 'FALSE', '/', 'FALSE', String(expiration), name, value].join('\t');
}

function xor(data: Uint8Array): Uint8Array {
  return data.map((byte) => byte ^ 0x5a);
}

function safeStorage(available = true): SafeStoragePort {
  return {
    isAvailable: async () => available,
    encrypt: async (plain) => xor(new TextEncoder().encode(plain)),
    decrypt: async (cipher) => ({
      value: new TextDecoder().decode(xor(cipher)),
      shouldReEncrypt: false,
    }),
  };
}

function picker(text: string): AuthFilePickerPort & { calls: number } {
  const port = {
    calls: 0,
    async pick() {
      port.calls += 1;
      return { canceled: false, code: '' as const, bytes: new TextEncoder().encode(text) };
    },
  };
  return port;
}

let seq = 0;
function nextId(): string {
  seq += 1;
  return `${String(seq).padStart(8, '0')}-2222-3333-4444-555555555555`;
}

function build(options: {
  text?: string;
  encryption?: boolean;
  pick?: AuthFilePickerPort;
  failMetadataWrite?: boolean;
} = {}) {
  const { ports, state } = createInMemoryPorts();
  const fs = options.failMetadataWrite === true
    ? { ...ports.fs, writeTextAtomic: async () => { throw new Error('EACCES'); } }
    : ports.fs;
  const filePicker = options.pick ?? picker(options.text ?? line('example.com', 'sid', SECRET));
  const service = createAuthService({
    fs,
    safeStorage: safeStorage(options.encryption ?? true),
    filePicker,
    dataDir: DATA_DIR,
    nowIso: () => new Date(NOW_MS).toISOString(),
    nowEpochMs: () => NOW_MS,
    newId: nextId,
  });
  return { service, state, filePicker };
}

describe('auth service · 导入', () => {
  it('refuses an import with no sender', async () => {
    const { service, filePicker } = build();
    expect(await service.beginImport(null)).toEqual({ ok: false, code: 'AUTH_SENDER_UNKNOWN' });
    expect((filePicker as { calls: number }).calls).toBe(0);
  });

  it('refuses before opening the dialog when encryption is unavailable', async () => {
    const { service, filePicker, state } = build({ encryption: false });
    expect(await service.beginImport(1)).toEqual({ ok: false, code: 'AUTH_ENCRYPTION_UNAVAILABLE' });
    expect((filePicker as { calls: number }).calls).toBe(0);
    expect(state.bytes.size).toBe(0);
  });

  it('reports a canceled dialog', async () => {
    const { service } = build({
      pick: { pick: async () => ({ canceled: true, code: '', bytes: new Uint8Array(0) }) },
    });
    expect(await service.beginImport(1)).toEqual({ ok: false, code: 'AUTH_IMPORT_CANCELED' });
  });

  it('reports a malformed file without storing anything', async () => {
    const { service, state } = build({ text: 'not a cookie file' });
    expect(await service.beginImport(1)).toEqual({ ok: false, code: 'AUTH_MALFORMED' });
    expect(state.bytes.size).toBe(0);
    expect(state.files.size).toBe(0);
  });

  it('imports, then stores an encrypted profile whose DTO carries no cookie value', async () => {
    const { service, state } = build();
    const ticket = await service.beginImport(1);
    expect(ticket.ok).toBe(true);
    if (!ticket.ok) return;
    // 票据 DTO 只有 id / 有效期 / 域名 / 统计 / 字节数。
    expect(Object.keys(ticket.value).sort()).toEqual([
      'domains', 'expiresAt', 'fileBytes', 'importId', 'stats',
    ]);
    expect(JSON.stringify(ticket.value)).not.toContain(SECRET);

    const confirmed = await service.confirmImport(1, { importId: ticket.value.importId });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.value.replaced).toBe(false);
    expect(confirmed.value.profile.validationStatus).toBe('imported');
    expect(confirmed.value.profile.source).toBe('manual-import');
    expect(confirmed.value.profile.cookieDomains).toEqual(['example.com']);
    expect(JSON.stringify(confirmed.value)).not.toContain(SECRET);

    // 落盘的是密文：明文值不出现在任何文件里。
    for (const bytes of state.bytes.values()) {
      expect(new TextDecoder().decode(bytes)).not.toContain(SECRET);
    }
    for (const text of state.files.values()) expect(text).not.toContain(SECRET);

    const listed = await service.list();
    expect(listed.ok).toBe(true);
    if (listed.ok) expect(listed.value).toHaveLength(1);
  });

  it('refuses a confirm from another webContents', async () => {
    const { service } = build();
    const ticket = await service.beginImport(1);
    if (!ticket.ok) throw new Error('begin failed');
    expect(await service.confirmImport(2, { importId: ticket.value.importId })).toEqual({
      ok: false, code: 'AUTH_TICKET_SENDER_MISMATCH',
    });
    expect(await service.list()).toEqual({ ok: true, value: [] });
  });

  it('refuses a domain outside the imported scope', async () => {
    const { service } = build();
    const ticket = await service.beginImport(1);
    if (!ticket.ok) throw new Error('begin failed');
    expect(await service.confirmImport(1, {
      importId: ticket.value.importId,
      domains: ['notexample.com'],
    })).toEqual({ ok: false, code: 'AUTH_DOMAIN_NOT_ALLOWED' });
  });

  it('refuses an empty domain selection', async () => {
    const { service } = build();
    const ticket = await service.beginImport(1);
    if (!ticket.ok) throw new Error('begin failed');
    expect(await service.confirmImport(1, { importId: ticket.value.importId, domains: [] }))
      .toEqual({ ok: false, code: 'AUTH_EMPTY' });
  });

  it('stores only the cookies of the selected domains', async () => {
    const text = [
      line('example.com', 'a', '1'),
      line('other.com', 'b', '2'),
    ].join('\n');
    const { service } = build({ text });
    const ticket = await service.beginImport(1);
    if (!ticket.ok) throw new Error('begin failed');
    expect(ticket.value.domains).toEqual(['example.com', 'other.com']);
    const confirmed = await service.confirmImport(1, {
      importId: ticket.value.importId,
      domains: ['example.com'],
    });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.value.profile.cookieDomains).toEqual(['example.com']);
    const read = await service.readProfileCookies(confirmed.value.profile.profileId);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.value.cookies.map((cookie) => cookie.name)).toEqual(['a']);
  });

  it('replaces the default profile of the same site and drops the old cipher', async () => {
    const { service, state } = build();
    const first = await service.beginImport(1);
    if (!first.ok) throw new Error('begin failed');
    const firstConfirm = await service.confirmImport(1, { importId: first.value.importId });
    if (!firstConfirm.ok) throw new Error('confirm failed');
    const firstId = firstConfirm.value.profile.profileId;

    const second = await service.beginImport(1);
    if (!second.ok) throw new Error('begin failed');
    const secondConfirm = await service.confirmImport(1, { importId: second.value.importId });
    expect(secondConfirm.ok).toBe(true);
    if (!secondConfirm.ok) return;
    expect(secondConfirm.value.replaced).toBe(true);
    expect(secondConfirm.value.profile.profileId).not.toBe(firstId);
    expect(state.bytes.has(join(DATA_DIR, 'auth', 'vault', `${firstId}.cookie.enc`))).toBe(false);
    const listed = await service.list();
    if (listed.ok) expect(listed.value).toHaveLength(1);
  });

  it('leaves no orphan cipher when the metadata write fails', async () => {
    const { service, state } = build({ failMetadataWrite: true });
    const ticket = await service.beginImport(1);
    if (!ticket.ok) throw new Error('begin failed');
    expect(await service.confirmImport(1, { importId: ticket.value.importId }))
      .toEqual({ ok: false, code: 'AUTH_WRITE_FAILED' });
    expect(state.bytes.size).toBe(0);
  });

  it('writes nothing outside <dataDir>/auth and emits no log line', async () => {
    const { service, state } = build();
    const ticket = await service.beginImport(1);
    if (!ticket.ok) throw new Error('begin failed');
    await service.confirmImport(1, { importId: ticket.value.importId });

    // 认证数据只落在 <dataDir>/auth/：不进安装目录、下载目录、源码目录，
    // 也不进普通 config.json（配置目录是另一条路径）。
    for (const key of [...state.files.keys(), ...state.bytes.keys()]) {
      expect(key.replace(/\\/g, '/')).toContain('/auth/');
    }
    // 认证链路不写日志：没有 logger 端口，就没有 Cookie 值进日志的路径。
    expect(state.logLines).toEqual([]);
  });

  it('keeps cookie values out of a normal config export', async () => {
    const { ports, state } = createInMemoryPorts();
    const service = createAuthService({
      fs: ports.fs,
      safeStorage: safeStorage(),
      filePicker: picker(line('example.com', 'sid', SECRET)),
      dataDir: DATA_DIR,
      nowIso: () => new Date(NOW_MS).toISOString(),
      nowEpochMs: () => NOW_MS,
      newId: nextId,
    });
    const ticket = await service.beginImport(1);
    if (!ticket.ok) throw new Error('begin failed');
    await service.confirmImport(1, { importId: ticket.value.importId });

    const config = new ConfigStore({ ports });
    await config.load();
    expect(await config.export()).not.toContain(SECRET);
    expect(state.logLines).toEqual([]);
  });
});

describe('auth service · 删除与 A2 取用口', () => {
  async function withProfile() {
    const context = build();
    const ticket = await context.service.beginImport(1);
    if (!ticket.ok) throw new Error('begin failed');
    const confirmed = await context.service.confirmImport(1, { importId: ticket.value.importId });
    if (!confirmed.ok) throw new Error('confirm failed');
    return { ...context, profileId: confirmed.value.profile.profileId };
  }

  it('deletes metadata and cipher', async () => {
    const { service, state, profileId } = await withProfile();
    expect(await service.deleteProfile(profileId)).toEqual({ ok: true, value: null });
    expect(state.bytes.size).toBe(0);
    expect(await service.list()).toEqual({ ok: true, value: [] });
  });

  it('refuses an unknown id and a traversal attempt', async () => {
    const { service } = await withProfile();
    expect(await service.deleteProfile('00000000-0000-0000-0000-000000000000'))
      .toEqual({ ok: false, code: 'AUTH_PROFILE_NOT_FOUND' });
    expect(await service.deleteProfile('../../evil'))
      .toEqual({ ok: false, code: 'AUTH_PROFILE_NOT_FOUND' });
  });

  it('readProfileCookies drops cookies that expired after the import', async () => {
    const { ports } = createInMemoryPorts();
    const text = [
      line('example.com', 'soon', '1', NOW_SEC + 10),
      line('example.com', 'later', '2', NOW_SEC + 7200),
    ].join('\n');
    // 同一个磁盘、两份服务实例：证明凭据是持久化的，且读取时按当前时间重新判过期。
    const make = (nowMs: number) => createAuthService({
      fs: ports.fs,
      safeStorage: safeStorage(),
      filePicker: picker(text),
      dataDir: DATA_DIR,
      nowIso: () => new Date(nowMs).toISOString(),
      nowEpochMs: () => nowMs,
      newId: nextId,
    });
    const early = make(NOW_MS);
    const ticket = await early.beginImport(1);
    if (!ticket.ok) throw new Error('begin failed');
    const confirmed = await early.confirmImport(1, { importId: ticket.value.importId });
    if (!confirmed.ok) throw new Error('confirm failed');

    const read = await make((NOW_SEC + 60) * 1000)
      .readProfileCookies(confirmed.value.profile.profileId);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.value.cookies.map((cookie) => cookie.name)).toEqual(['later']);
  });

  it('readProfileCookies refuses a deleted profile instead of substituting another', async () => {
    const { service, profileId } = await withProfile();
    await service.deleteProfile(profileId);
    expect(await service.readProfileCookies(profileId))
      .toEqual({ ok: false, code: 'AUTH_PROFILE_NOT_FOUND' });
  });
});
