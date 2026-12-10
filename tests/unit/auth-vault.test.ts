/**
 * D-342 · A1 Cookie Vault + Profile 元数据存储。
 *
 * 重点是 fail-closed 语义：加密不可用绝不降级明文；密文损坏、读错误、未知 schema
 * 一律拒绝而不是回落空基线；profileId 形状不对直接当「不存在」，绝不参与拼路径。
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';
import { createCookieVault, type SafeStoragePort } from '../../apps/desktop/src/main/auth/cookie-vault.js';
import { createProfileStore, type CookieProfileMeta } from '../../apps/desktop/src/main/auth/profile-store.js';
import { AuthError } from '../../apps/desktop/src/main/auth/auth-error.js';

const ID = '11111111-2222-3333-4444-555555555555';
const VAULT_DIR = 'C:/data/auth/vault';

/** 真加密的替身：逐字节异或，落盘内容里不可能出现明文。 */
function xor(data: Uint8Array): Uint8Array {
  return data.map((byte) => byte ^ 0x5a);
}

function fakeSafeStorage(overrides: Partial<SafeStoragePort> = {}): SafeStoragePort {
  return {
    isAvailable: async () => true,
    encrypt: async (plain) => xor(new TextEncoder().encode(plain)),
    decrypt: async (cipher) => ({
      value: new TextDecoder().decode(xor(cipher)),
      shouldReEncrypt: false,
    }),
    ...overrides,
  };
}

async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof AuthError ? error.code : `unexpected:${String(error)}`;
  }
  return 'no-error';
}

const profile: CookieProfileMeta = {
  profileId: ID,
  providerId: 'manual:example.com',
  displayName: 'example.com',
  cookieDomains: ['example.com'],
  source: 'manual-import',
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
  validationStatus: 'imported',
  lastValidatedAt: null,
  stats: { cookieCount: 1, sessionCount: 0, expiredDropped: 0, httpOnlyCount: 0 },
};

describe('auth cookie vault', () => {
  it('round-trips through the injected safeStorage', async () => {
    const { ports } = createInMemoryPorts();
    const vault = createCookieVault({ fs: ports.fs, safeStorage: fakeSafeStorage(), vaultDir: VAULT_DIR });
    await vault.write(ID, '# Netscape HTTP Cookie File\n');
    expect(await vault.read(ID)).toBe('# Netscape HTTP Cookie File\n');
  });

  it('never writes plaintext to disk', async () => {
    const { ports, state } = createInMemoryPorts();
    const vault = createCookieVault({ fs: ports.fs, safeStorage: fakeSafeStorage(), vaultDir: VAULT_DIR });
    await vault.write(ID, 'SECRET_VALUE');
    const stored = state.bytes.get(join(VAULT_DIR, `${ID}.cookie.enc`));
    expect(stored).toBeDefined();
    expect(new TextDecoder().decode(stored)).not.toContain('SECRET_VALUE');
  });

  it('fails closed when encryption is unavailable — no plaintext fallback', async () => {
    const { ports, state } = createInMemoryPorts();
    const vault = createCookieVault({
      fs: ports.fs,
      safeStorage: fakeSafeStorage({ isAvailable: async () => false }),
      vaultDir: VAULT_DIR,
    });
    expect(await codeOf(() => vault.write(ID, 'x'))).toBe('AUTH_ENCRYPTION_UNAVAILABLE');
    expect(await codeOf(() => vault.read(ID))).toBe('AUTH_ENCRYPTION_UNAVAILABLE');
    expect(state.bytes.size).toBe(0);
  });

  it('reports a failing encrypt as unavailable rather than storing anything', async () => {
    const { ports, state } = createInMemoryPorts();
    const vault = createCookieVault({
      fs: ports.fs,
      safeStorage: fakeSafeStorage({ encrypt: async () => { throw new Error('boom'); } }),
      vaultDir: VAULT_DIR,
    });
    expect(await codeOf(() => vault.write(ID, 'x'))).toBe('AUTH_ENCRYPTION_UNAVAILABLE');
    expect(state.bytes.size).toBe(0);
  });

  it('maps a write failure to AUTH_WRITE_FAILED', async () => {
    const { ports } = createInMemoryPorts();
    const failing = {
      ...ports.fs,
      writeBytesAtomic: async () => { throw new Error('EACCES'); },
    };
    const vault = createCookieVault({ fs: failing, safeStorage: fakeSafeStorage(), vaultDir: VAULT_DIR });
    expect(await codeOf(() => vault.write(ID, 'x'))).toBe('AUTH_WRITE_FAILED');
  });

  it('treats a missing cipher as AUTH_PROFILE_NOT_FOUND and a real read error as corrupt', async () => {
    const { ports } = createInMemoryPorts();
    const vault = createCookieVault({ fs: ports.fs, safeStorage: fakeSafeStorage(), vaultDir: VAULT_DIR });
    expect(await codeOf(() => vault.read(ID))).toBe('AUTH_PROFILE_NOT_FOUND');

    const locked = {
      ...ports.fs,
      readBytes: async () => { throw new Error('EACCES: locked'); },
    };
    const lockedVault = createCookieVault({ fs: locked, safeStorage: fakeSafeStorage(), vaultDir: VAULT_DIR });
    expect(await codeOf(() => lockedVault.read(ID))).toBe('AUTH_VAULT_CORRUPT');
  });

  it('reports undecryptable bytes as corrupt', async () => {
    const { ports, state } = createInMemoryPorts();
    state.bytes.set(join(VAULT_DIR, `${ID}.cookie.enc`), new TextEncoder().encode('garbage'));
    const vault = createCookieVault({
      fs: ports.fs,
      safeStorage: fakeSafeStorage({ decrypt: async () => { throw new Error('bad key'); } }),
      vaultDir: VAULT_DIR,
    });
    expect(await codeOf(() => vault.read(ID))).toBe('AUTH_VAULT_CORRUPT');
  });

  it('re-encrypts when safeStorage reports a key rotation', async () => {
    const { ports } = createInMemoryPorts();
    let decrypts = 0;
    let encrypts = 0;
    const vault = createCookieVault({
      fs: ports.fs,
      safeStorage: fakeSafeStorage({
        encrypt: async (plain) => {
          encrypts += 1;
          return xor(new TextEncoder().encode(plain));
        },
        decrypt: async (cipher) => {
          decrypts += 1;
          return {
            value: new TextDecoder().decode(xor(cipher)),
            shouldReEncrypt: decrypts === 1,
          };
        },
      }),
      vaultDir: VAULT_DIR,
    });
    await vault.write(ID, 'plain');
    expect(await vault.read(ID)).toBe('plain');
    expect(encrypts).toBe(2); // 写入一次 + 轮换后回写一次
  });

  it('refuses an id that is not a UUID — no path traversal', async () => {
    const { ports, state } = createInMemoryPorts();
    const vault = createCookieVault({ fs: ports.fs, safeStorage: fakeSafeStorage(), vaultDir: VAULT_DIR });
    for (const bad of ['../../evil', '..', 'a/b', '', 'NOT-A-UUID']) {
      expect(await codeOf(() => vault.read(bad))).toBe('AUTH_PROFILE_NOT_FOUND');
      expect(await codeOf(() => vault.write(bad, 'x'))).toBe('AUTH_PROFILE_NOT_FOUND');
      expect(await codeOf(() => vault.remove(bad))).toBe('AUTH_PROFILE_NOT_FOUND');
    }
    expect(state.bytes.size).toBe(0);
  });

  it('removes a cipher and tolerates a missing one', async () => {
    const { ports, state } = createInMemoryPorts();
    const vault = createCookieVault({ fs: ports.fs, safeStorage: fakeSafeStorage(), vaultDir: VAULT_DIR });
    await vault.write(ID, 'x');
    await vault.remove(ID);
    expect(state.bytes.size).toBe(0);
    await vault.remove(ID); // 幂等
  });
});

describe('auth profile store', () => {
  it('returns an empty list on first run', async () => {
    const { ports } = createInMemoryPorts();
    const store = createProfileStore({ fs: ports.fs, authDir: 'C:/data/auth' });
    expect(await store.load()).toEqual([]);
  });

  it('round-trips profiles', async () => {
    const { ports } = createInMemoryPorts();
    const store = createProfileStore({ fs: ports.fs, authDir: 'C:/data/auth' });
    await store.save([profile]);
    expect(await store.load()).toEqual([profile]);
  });

  it('refuses a corrupt file instead of falling back to an empty baseline', async () => {
    const { ports, state } = createInMemoryPorts();
    const store = createProfileStore({ fs: ports.fs, authDir: 'C:/data/auth' });
    state.files.set(join('C:/data/auth', 'profiles.json'), '{ not json');
    expect(await codeOf(() => store.load())).toBe('AUTH_VAULT_CORRUPT');
  });

  it('refuses an unknown schema version and a malformed entry', async () => {
    const { ports, state } = createInMemoryPorts();
    const store = createProfileStore({ fs: ports.fs, authDir: 'C:/data/auth' });
    state.files.set(join('C:/data/auth', 'profiles.json'), JSON.stringify({ schemaVersion: 99, profiles: [] }));
    expect(await codeOf(() => store.load())).toBe('AUTH_VAULT_CORRUPT');

    state.files.set(join('C:/data/auth', 'profiles.json'), JSON.stringify({
      schemaVersion: 1,
      profiles: [{ ...profile, profileId: '../../evil' }],
    }));
    expect(await codeOf(() => store.load())).toBe('AUTH_VAULT_CORRUPT');
  });

  it('maps a write failure to AUTH_WRITE_FAILED', async () => {
    const { ports } = createInMemoryPorts();
    const failing = { ...ports.fs, writeTextAtomic: async () => { throw new Error('EACCES'); } };
    const store = createProfileStore({ fs: failing, authDir: 'C:/data/auth' });
    expect(await codeOf(() => store.save([profile]))).toBe('AUTH_WRITE_FAILED');
  });
});
