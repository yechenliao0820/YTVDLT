/**
 * A1 · Profile 元数据存储（D-342）。
 *
 * 只存非敏感元数据；Cookie 原文在 `cookie-vault.ts` 里加密另存，两者物理分离。
 * 读取语义与 TaskStore / HistoryStore 一致：只有 ENOENT / ENOTDIR 才算首次运行，
 * 其余读错误与损坏一律阻断写入，绝不回落空基线覆盖（D-159 / D-241）。
 */
import { join } from 'node:path';
import type { FileSystemPort } from '@ytvdlt/shared';
import { isMissingFileError } from '@ytvdlt/core';
import {
  AUTH_ID_RE, AUTH_SCHEMA_VERSION, PROFILES_FILE_NAME, type AuthValidationStatus,
} from './auth-constants.js';
import { AuthError } from './auth-error.js';
import { AUTH_VALIDATION_STATUSES } from './validation.js';

export interface CookieProfileStats {
  readonly cookieCount: number;
  readonly sessionCount: number;
  readonly expiredDropped: number;
  readonly httpOnlyCount: number;
}

/** A3 (D-346): `embedded-login` joins `manual-import` — the source is never widened silently. */
export type CookieProfileSource = 'manual-import' | 'embedded-login';

export interface CookieProfileMeta {
  readonly profileId: string;
  readonly providerId: string;
  readonly displayName: string;
  readonly cookieDomains: readonly string[];
  readonly source: CookieProfileSource;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly validationStatus: AuthValidationStatus;
  readonly lastValidatedAt: string | null;
  readonly stats: CookieProfileStats;
}

export interface ProfileStore {
  load(): Promise<CookieProfileMeta[]>;
  save(profiles: readonly CookieProfileMeta[]): Promise<void>;
}

const STATUSES = AUTH_VALIDATION_STATUSES;
const SOURCES: readonly CookieProfileSource[] = ['manual-import', 'embedded-login'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readProfile(value: unknown): CookieProfileMeta | null {
  if (!isPlainObject(value)) return null;
  const profileId = value['profileId'];
  const providerId = value['providerId'];
  const displayName = value['displayName'];
  const domains = value['cookieDomains'];
  const createdAt = value['createdAt'];
  const updatedAt = value['updatedAt'];
  const status = value['validationStatus'];
  const lastValidatedAt = value['lastValidatedAt'];
  const stats = value['stats'];
  const source = value['source'];
  if (typeof profileId !== 'string' || !AUTH_ID_RE.test(profileId)) return null;
  if (typeof providerId !== 'string' || providerId === '') return null;
  if (typeof displayName !== 'string') return null;
  if (!Array.isArray(domains) || domains.some((entry) => typeof entry !== 'string')) return null;
  if (typeof createdAt !== 'string' || typeof updatedAt !== 'string') return null;
  if (typeof status !== 'string' || !STATUSES.includes(status as AuthValidationStatus)) return null;
  if (lastValidatedAt !== null && typeof lastValidatedAt !== 'string') return null;
  if (!isPlainObject(stats)) return null;
  const cookieCount = stats['cookieCount'];
  const sessionCount = stats['sessionCount'];
  const expiredDropped = stats['expiredDropped'];
  const httpOnlyCount = stats['httpOnlyCount'];
  if (![cookieCount, sessionCount, expiredDropped, httpOnlyCount].every(
    (entry) => typeof entry === 'number' && Number.isFinite(entry),
  )) return null;
  if (typeof source !== 'string' || !SOURCES.includes(source as CookieProfileSource)) return null;
  return {
    profileId,
    providerId,
    displayName,
    cookieDomains: domains as string[],
    source: source as CookieProfileSource,
    createdAt,
    updatedAt,
    validationStatus: status as AuthValidationStatus,
    lastValidatedAt: lastValidatedAt as string | null,
    stats: {
      cookieCount: cookieCount as number,
      sessionCount: sessionCount as number,
      expiredDropped: expiredDropped as number,
      httpOnlyCount: httpOnlyCount as number,
    },
  };
}

export function createProfileStore(deps: {
  readonly fs: FileSystemPort;
  readonly authDir: string;
}): ProfileStore {
  const file = join(deps.authDir, PROFILES_FILE_NAME);

  return {
    async load() {
      let bytes: Uint8Array;
      try {
        bytes = await deps.fs.readBytes(file);
      } catch (error) {
        if (isMissingFileError(error)) return [];
        throw new AuthError('AUTH_VAULT_CORRUPT');
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        throw new AuthError('AUTH_VAULT_CORRUPT');
      }
      if (!isPlainObject(parsed) || parsed['schemaVersion'] !== AUTH_SCHEMA_VERSION) {
        throw new AuthError('AUTH_VAULT_CORRUPT');
      }
      const raw = parsed['profiles'];
      if (!Array.isArray(raw)) throw new AuthError('AUTH_VAULT_CORRUPT');
      const profiles: CookieProfileMeta[] = [];
      for (const entry of raw) {
        const profile = readProfile(entry);
        if (profile === null) throw new AuthError('AUTH_VAULT_CORRUPT');
        profiles.push(profile);
      }
      return profiles;
    },

    async save(profiles) {
      const body = JSON.stringify({ schemaVersion: AUTH_SCHEMA_VERSION, profiles }, null, 2);
      try {
        await deps.fs.writeTextAtomic(file, body);
      } catch {
        throw new AuthError('AUTH_WRITE_FAILED');
      }
    },
  };
}
