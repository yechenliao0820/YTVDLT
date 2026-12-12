/**
 * A1 · 认证服务（D-342）—— Vault + Profile 元数据 + 导入票据的组合。
 *
 * 零 `electron` import：文件选择与 safeStorage 都经端口注入，本文件可离线单测。
 *
 * 两条边界：
 *   - 经 IPC 暴露的只有非敏感 DTO（`AuthProfileDto` / `AuthImportTicketDto`），
 *     不含 Cookie 值、文件名、任何路径；
 *   - `readProfileCookies()` 是给 A2 任务租约用的**主进程内部**取用口，
 *     没有任何 IPC 通道指向它。
 */
import { join } from 'node:path';
import type { FileSystemPort } from '@ytvdlt/shared';
import {
  AUTH_DIR_NAME, AUTH_ID_RE, AUTH_LIMITS, AUTH_WORK_DIR_NAME, VAULT_DIR_NAME,
  type AuthCode, type AuthValidationStatus,
} from './auth-constants.js';
import { AuthError, isAuthError } from './auth-error.js';
import {
  filterByDomains, parseNetscapeCookies, serializeNetscape,
  type CookieParseStats, type ParsedCookie,
} from './cookie-parse.js';
import { createCookieVault, type CookieVault, type SafeStoragePort } from './cookie-vault.js';
import {
  createProfileStore, type CookieProfileMeta, type CookieProfileSource, type ProfileStore,
} from './profile-store.js';
import { createImportTicketStore, type ImportTicketStore } from './import-ticket.js';

export interface AuthFilePickerResult {
  readonly canceled: boolean;
  readonly code: AuthCode | '';
  readonly bytes: Uint8Array;
}

/** 主进程原生文件选择 + 有界读取；Renderer 拿不到路径。 */
export interface AuthFilePickerPort {
  pick(): Promise<AuthFilePickerResult>;
}

export interface AuthProfileDto {
  readonly profileId: string;
  readonly providerId: string;
  readonly displayName: string;
  readonly cookieDomains: readonly string[];
  readonly source: CookieProfileSource;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly validationStatus: CookieProfileMeta['validationStatus'];
  readonly lastValidatedAt: string | null;
  readonly stats: CookieProfileMeta['stats'];
}

export interface AuthImportTicketDto {
  readonly importId: string;
  readonly expiresAt: number;
  readonly domains: readonly string[];
  readonly stats: CookieParseStats;
  readonly fileBytes: number;
}

export interface AuthConfirmInput {
  readonly importId: string;
  readonly displayName?: string;
  readonly domains?: readonly string[];
}

export interface AuthConfirmValue {
  readonly profile: AuthProfileDto;
  /** 同站点已有默认 Profile 时为 true（明确替换语义）。 */
  readonly replaced: boolean;
}

export type AuthResult<T> = { ok: true; readonly value: T } | { ok: false; readonly code: AuthCode };

export interface AuthService {
  list(): Promise<AuthResult<readonly AuthProfileDto[]>>;
  beginImport(senderId: number | null): Promise<AuthResult<AuthImportTicketDto>>;
  confirmImport(senderId: number | null, input: AuthConfirmInput): Promise<AuthResult<AuthConfirmValue>>;
  deleteProfile(profileId: string): Promise<AuthResult<null>>;
  /**
   * A3 · 保存一次应用内登录导出的凭据。**主进程内部专用，没有任何 IPC 通道
   * 指向它**（与 `readProfileCookies` 同款）——Renderer 只能提交 `providerId`，
   * 永远提交不了 Cookie。
   */
  saveLoginProfile(input: AuthSaveLoginInput): Promise<AuthResult<AuthConfirmValue>>;
  /** A2 租约取用口：主进程内部专用，不经 IPC。 */
  readProfileCookies(profileId: string): Promise<AuthResult<{
    readonly profile: CookieProfileMeta;
    readonly cookies: readonly ParsedCookie[];
  }>>;
  /** `<dataDir>/auth-work` 的绝对路径（A2 租约根；A1 只登记，不写文件）。 */
  readonly authWorkDir: string;
}

export interface AuthSaveLoginInput {
  readonly providerId: string;
  readonly displayName: string;
  readonly cookies: readonly ParsedCookie[];
  readonly validationStatus: AuthValidationStatus;
  readonly lastValidatedAt: string | null;
  readonly expiredDropped: number;
}

function toDto(profile: CookieProfileMeta): AuthProfileDto {
  return {
    profileId: profile.profileId,
    providerId: profile.providerId,
    displayName: profile.displayName,
    cookieDomains: [...profile.cookieDomains],
    source: profile.source,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
    validationStatus: profile.validationStatus,
    lastValidatedAt: profile.lastValidatedAt,
    stats: { ...profile.stats },
  };
}

function fail(error: unknown): { ok: false; code: AuthCode } {
  return { ok: false, code: isAuthError(error) ? error.code : 'AUTH_VAULT_CORRUPT' };
}

export function createAuthService(deps: {
  readonly fs: FileSystemPort;
  readonly safeStorage: SafeStoragePort;
  readonly filePicker: AuthFilePickerPort;
  readonly dataDir: string;
  readonly nowIso: () => string;
  readonly nowEpochMs: () => number;
  readonly newId: () => string;
}): AuthService {
  const authDir = join(deps.dataDir, AUTH_DIR_NAME);
  const authWorkDir = join(deps.dataDir, AUTH_WORK_DIR_NAME);
  const vault: CookieVault = createCookieVault({
    fs: deps.fs,
    safeStorage: deps.safeStorage,
    vaultDir: join(authDir, VAULT_DIR_NAME),
  });
  const profiles: ProfileStore = createProfileStore({ fs: deps.fs, authDir });
  const tickets: ImportTicketStore = createImportTicketStore({ newId: deps.newId });

  const requireSender = (senderId: number | null): number => {
    if (senderId === null) throw new AuthError('AUTH_SENDER_UNKNOWN');
    return senderId;
  };

  /**
   * The one write path for a Profile: manual import (A1) and embedded login
   * (A3) both go through it, so the ordering guarantees cannot drift apart.
   *
   * Same `providerId` = explicit replacement: the new ciphertext lands first,
   * the metadata decides, and only then is the old ciphertext retired.
   */
  const persistProfile = async (input: {
    readonly all: readonly CookieProfileMeta[];
    readonly providerId: string;
    readonly displayName: string;
    readonly source: CookieProfileSource;
    readonly cookies: readonly ParsedCookie[];
    readonly validationStatus: AuthValidationStatus;
    readonly lastValidatedAt: string | null;
    readonly expiredDropped: number;
  }): Promise<AuthConfirmValue> => {
    const existing = input.all.find((entry) => entry.providerId === input.providerId);
    const profileId = deps.newId();
    if (!AUTH_ID_RE.test(profileId)) throw new AuthError('AUTH_WRITE_FAILED');

    const now = deps.nowIso();
    const profile: CookieProfileMeta = {
      profileId,
      providerId: input.providerId,
      displayName: input.displayName,
      cookieDomains: [...new Set(input.cookies.map((cookie) => cookie.domain))].sort(),
      source: input.source,
      createdAt: now,
      updatedAt: now,
      validationStatus: input.validationStatus,
      lastValidatedAt: input.lastValidatedAt,
      stats: {
        cookieCount: input.cookies.length,
        sessionCount: input.cookies.filter((cookie) => cookie.expiration === 0).length,
        expiredDropped: input.expiredDropped,
        httpOnlyCount: input.cookies.filter((cookie) => cookie.httpOnly).length,
      },
    };

    // 先写密文，再写元数据：元数据写失败时把新密文删掉，旧 Profile 原封不动。
    await vault.write(profileId, serializeNetscape(input.cookies));
    const next = [...input.all.filter((entry) => entry.providerId !== input.providerId), profile];
    try {
      await profiles.save(next);
    } catch (error) {
      await vault.remove(profileId).catch(() => undefined);
      throw error;
    }
    // 元数据已落盘，旧密文才允许清理；清理失败只留下不可见的孤儿密文。
    if (existing !== undefined) await vault.remove(existing.profileId).catch(() => undefined);

    return { profile: toDto(profile), replaced: existing !== undefined };
  };

  return {
    authWorkDir,

    async list() {
      try {
        // 顺手丢掉过期票据：它们的明文不该在内存里留到下一次导入。
        tickets.sweep(deps.nowEpochMs());
        return { ok: true, value: (await profiles.load()).map(toDto) };
      } catch (error) {
        return fail(error);
      }
    },

    async beginImport(senderId) {
      try {
        const sender = requireSender(senderId);
        // 先确认加密可用再弹对话框：加密不可用时用户不该先选一个文件再被拒绝。
        if (!(await deps.safeStorage.isAvailable())) {
          throw new AuthError('AUTH_ENCRYPTION_UNAVAILABLE');
        }
        const picked = await deps.filePicker.pick();
        if (picked.canceled) return { ok: false, code: 'AUTH_IMPORT_CANCELED' };
        if (picked.code !== '') return { ok: false, code: picked.code };

        const parsed = parseNetscapeCookies(picked.bytes, Math.floor(deps.nowEpochMs() / 1000));
        if (!parsed.ok) return { ok: false, code: parsed.code };

        const issued = tickets.issue(sender, deps.nowEpochMs(), {
          cookies: parsed.cookies,
          domains: parsed.domains,
          stats: parsed.stats,
        });
        if (!issued.ok) return { ok: false, code: issued.code };
        const ticket = issued.value;
        return {
          ok: true,
          value: {
            importId: ticket.importId,
            expiresAt: ticket.expiresAt,
            domains: [...ticket.domains],
            stats: { ...ticket.stats },
            fileBytes: picked.bytes.byteLength,
          },
        };
      } catch (error) {
        return fail(error);
      }
    },

    async confirmImport(senderId, input) {
      try {
        const sender = requireSender(senderId);
        const consumed = tickets.consume(input.importId, sender, deps.nowEpochMs());
        if (!consumed.ok) return { ok: false, code: consumed.code };
        const ticket = consumed.value;

        const selected = input.domains === undefined ? [...ticket.domains] : [...input.domains];
        if (selected.length === 0) return { ok: false, code: 'AUTH_EMPTY' };
        if (selected.length > AUTH_LIMITS.maxDomainsPerProfile) {
          return { ok: false, code: 'AUTH_DOMAIN_NOT_ALLOWED' };
        }
        const allowed = new Set(ticket.domains);
        if (selected.some((domain) => !allowed.has(domain))) {
          return { ok: false, code: 'AUTH_DOMAIN_NOT_ALLOWED' };
        }

        const chosen = filterByDomains(ticket.cookies, selected);
        if (chosen.length === 0) return { ok: false, code: 'AUTH_EMPTY' };

        const domains = [...new Set(chosen.map((cookie) => cookie.domain))].sort();
        const providerId = `manual:${domains[0] ?? ''}`;
        // 只读一次元数据：两次读之间若有并发导入，第二次会把第一次的结论覆盖掉。
        const all = await profiles.load();
        return {
          ok: true,
          value: await persistProfile({
            all,
            providerId,
            displayName: input.displayName === undefined ? (domains[0] ?? providerId) : input.displayName,
            source: 'manual-import',
            cookies: chosen,
            // 导入成功只代表「已配置」：文件存在不等于凭据有效，验证在 A2/A3。
            validationStatus: 'imported',
            lastValidatedAt: null,
            expiredDropped: ticket.stats.expiredDropped,
          }),
        };
      } catch (error) {
        return fail(error);
      }
    },

    async saveLoginProfile(input) {
      try {
        // A profile the store could not read back is worse than no profile at
        // all (it would make the whole `profiles.json` look corrupt), so the
        // shape is refused here, before anything is written.
        if (typeof input.providerId !== 'string'
          || input.providerId === ''
          || input.providerId.length > AUTH_LIMITS.maxProviderIdChars) {
          throw new AuthError('AUTH_PROVIDER_INVALID');
        }
        if (typeof input.displayName !== 'string'
          || input.displayName.trim() === ''
          || input.displayName.length > AUTH_LIMITS.maxDisplayNameChars) {
          throw new AuthError('AUTH_PROVIDER_INVALID');
        }
        if (input.cookies.length === 0) return { ok: false, code: 'AUTH_LOGIN_NO_CREDENTIALS' };
        const all = await profiles.load();
        return {
          ok: true,
          value: await persistProfile({
            all,
            providerId: input.providerId,
            displayName: input.displayName,
            source: 'embedded-login',
            cookies: input.cookies,
            validationStatus: input.validationStatus,
            lastValidatedAt: input.lastValidatedAt,
            expiredDropped: input.expiredDropped,
          }),
        };
      } catch (error) {
        return fail(error);
      }
    },

    async deleteProfile(profileId) {
      try {
        if (!AUTH_ID_RE.test(profileId)) return { ok: false, code: 'AUTH_PROFILE_NOT_FOUND' };
        const all = await profiles.load();
        if (!all.some((entry) => entry.profileId === profileId)) {
          return { ok: false, code: 'AUTH_PROFILE_NOT_FOUND' };
        }
        // 元数据是唯一真相：先落盘，再删密文。密文删除失败只留孤儿文件，不会
        // 让一个已删除的 Profile 继续出现在列表里。
        await profiles.save(all.filter((entry) => entry.profileId !== profileId));
        await vault.remove(profileId).catch(() => undefined);
        return { ok: true, value: null };
      } catch (error) {
        return fail(error);
      }
    },

    async readProfileCookies(profileId) {
      try {
        if (!AUTH_ID_RE.test(profileId)) return { ok: false, code: 'AUTH_PROFILE_NOT_FOUND' };
        const profile = (await profiles.load()).find((entry) => entry.profileId === profileId);
        if (profile === undefined) return { ok: false, code: 'AUTH_PROFILE_NOT_FOUND' };
        const text = await vault.read(profileId);
        const parsed = parseNetscapeCookies(
          new TextEncoder().encode(text),
          Math.floor(deps.nowEpochMs() / 1000),
        );
        // 重新解析会把「导入之后才过期」的 Cookie 剔掉，租约拿到的永远是当前有效的。
        if (!parsed.ok) return { ok: false, code: 'AUTH_VAULT_CORRUPT' };
        return { ok: true, value: { profile, cookies: parsed.cookies } };
      } catch (error) {
        return fail(error);
      }
    },
  };
}
