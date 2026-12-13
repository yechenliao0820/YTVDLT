/**
 * D-348 · 三个真实网站（Vimeo / Bilibili / YouTube）的应用内登录与认证下载。
 *
 * 全部离线：窗口、Session、引擎、文件系统都是注入的假端口，所以这里断言的是
 * **链路与边界**，不是 Electron 的行为（那部分由真机登录验证，见 D-348「未覆盖」）。
 *
 *   - 出厂注册表的三站声明：身份提供商 / 验证码域名永不进入 `cookieOrigins`；
 *   - 导出：按站过滤子域、HttpOnly、Session Cookie，写出的文本能被 A1 解析器读回；
 *   - 登录编排：一次一个窗口、导出为空时窗口保持打开、`none` 策略永不写 `verified`；
 *   - 重启恢复：凭据在 Vault 里，不依赖登录窗口的 Session；
 *   - Resolver：域边界，不匹配就匿名 / 拒绝，绝不换账号；
 *   - 租约：同站（父子域）Cookie 进工作副本，别的站永不进；每任务一份独立文件；
 *   - argv：`--cookies <租约文件>` 真的进下载参数；
 *   - 预检 / 格式列表 / 下载同一账号：预览票据记下账号，账号变了就不复用；
 *   - 错误处理：引擎自己的 `ERROR:` 行分六类，WARNING 里的登录提示不算失败原因。
 */
import { normalize } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ErrorMapper } from '@ytvdlt/core';
import { buildDownload } from '@ytvdlt/engine-ytdlp';
import type {
  AdvancedDomain, DownloadEngine, DownloadRequest, EngineEvent, FormatDomain, MediaInfo,
  NetworkDomain, PathsDomain, PlaylistInfo, SubtitleDomain,
} from '@ytvdlt/shared';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';
import {
  AUTH_PROVIDERS, createAuthProviderRegistry, partitionFor,
} from '../../apps/desktop/src/main/auth/auth-provider-registry.js';
import {
  exportSessionCookies, type SessionCookie,
} from '../../apps/desktop/src/main/auth/cookie-export.js';
import {
  parseNetscapeCookies, serializeNetscape, type ParsedCookie,
} from '../../apps/desktop/src/main/auth/cookie-parse.js';
import {
  createAuthService, type AuthFilePickerPort, type AuthSaveLoginInput, type AuthService,
} from '../../apps/desktop/src/main/auth/auth-service.js';
import type { SafeStoragePort } from '../../apps/desktop/src/main/auth/cookie-vault.js';
import {
  createAuthLoginService, type AuthLoginSessionPort, type AuthLoginWindowSpec,
} from '../../apps/desktop/src/main/auth/auth-login-service.js';
import { createCookieResolver } from '../../apps/desktop/src/main/auth/cookie-resolver.js';
import {
  createCookieTaskLease, type AuthWorkIo, type ProfileCookiesResult,
} from '../../apps/desktop/src/main/auth/cookie-task-lease.js';
import { runWithPrecheckAuth, type PrecheckAuthPort } from '../../apps/desktop/src/main/auth/auth-runtime.js';
import type { AuthIntakeResolution } from '../../apps/desktop/src/main/auth/auth-refusal.js';
import { createSubtitlePreviewService } from '../../apps/desktop/src/main/subtitle-preview-service.js';
import { createM4Host } from '../../apps/desktop/src/main/m4-host.js';

const NOW_SEC = 1_800_000_000;
const NOW_MS = NOW_SEC * 1000;
const NOW_ISO = new Date(NOW_MS).toISOString();
const DATA_DIR = 'C:/data';
const LEASE_ROOT = 'C:/data/auth-work';
const PROFILE_VIMEO = '11111111-2222-3333-4444-555555555555';
const PROFILE_BILI = '22222222-2222-3333-4444-555555555555';
const SECRET = 'VIMEO-SESSION-JWT';

const registry = createAuthProviderRegistry(AUTH_PROVIDERS);

function sessionCookie(
  name: string, value: string, domain: string, options: {
    hostOnly?: boolean; httpOnly?: boolean; session?: boolean; secure?: boolean;
  } = {},
): SessionCookie {
  return {
    name,
    value,
    domain,
    hostOnly: options.hostOnly ?? false,
    path: '/',
    secure: options.secure ?? true,
    httpOnly: options.httpOnly ?? false,
    session: options.session ?? false,
    ...(options.session === true ? {} : { expirationDate: NOW_SEC + 86_400 }),
  };
}

/** What a real, logged-in Vimeo partition carries — plus what must never leave it. */
const VIMEO_PARTITION: readonly SessionCookie[] = [
  // yt-dlp's own "logged in" test: a cookie literally named `vimeo`.
  sessionCookie('vimeo', SECRET, 'vimeo.com', { hostOnly: true, httpOnly: true, session: true }),
  sessionCookie('vuid', 'visitor', '.vimeo.com'),
  sessionCookie('player', 'player-token', 'player.vimeo.com', { hostOnly: true, session: true }),
  sessionCookie('__cf_bm', 'cloudflare', '.vimeo.com', { httpOnly: true }),
  sessionCookie('__cf_bm', 'captcha-vendor', '.hcaptcha.com', { httpOnly: true }),
  sessionCookie('SID', 'google-session', '.google.com', { httpOnly: true, session: true }),
];

const BILIBILI_PARTITION: readonly SessionCookie[] = [
  sessionCookie('SESSDATA', 'bili-session', '.bilibili.com', { httpOnly: true }),
  sessionCookie('bili_jct', 'csrf', '.bilibili.com'),
  sessionCookie('DedeUserID', '12345', '.bilibili.com'),
  sessionCookie('crystal', 'risk', 'passport.bilibili.com', { hostOnly: true, session: true, secure: false }),
  sessionCookie('buvid_fp', 'fp', 'api.bilibili.com', { hostOnly: true }),
  sessionCookie('qq', 'third-party', '.qq.com'),
];

const YOUTUBE_PARTITION: readonly SessionCookie[] = [
  sessionCookie('LOGIN_INFO', 'yt-login', '.youtube.com', { httpOnly: true }),
  sessionCookie('SAPISID', 'yt-sapisid', '.youtube.com', { httpOnly: true }),
  sessionCookie('__Secure-3PAPISID', 'yt-3p', '.youtube.com', { httpOnly: true }),
  sessionCookie('__Host-GAPS', 'google-only', 'accounts.google.com', { hostOnly: true, httpOnly: true }),
  sessionCookie('SID', 'google-session', '.google.com', { httpOnly: true }),
];

function exportFor(providerId: string, cookies: readonly SessionCookie[]) {
  const provider = registry.get(providerId);
  if (provider === null) throw new Error(`unknown provider ${providerId}`);
  return exportSessionCookies({
    cookies,
    cookieOrigins: provider.cookieOrigins,
    nowEpochSec: NOW_SEC,
  });
}

describe('D-348 · 出厂注册表与登录窗口', () => {
  it('gives every site its own persist: partition', () => {
    const partitions = registry.list().map((provider) => partitionFor(provider.providerId));
    expect(new Set(partitions).size).toBe(partitions.length);
    expect(partitionFor('vimeo')).toBe('persist:ytvdlt-auth-v1-vimeo');
  });

  /**
   * D-351 · the QR login's LAST hop is a cross-domain navigation.
   *
   * After the phone confirms, Bilibili's page navigates to
   * `passport.biligame.com/x/passport-login/web/crossDomain?…&gourl=…` and only
   * then lands on `www.bilibili.com`. A navigation allowlist that stops at
   * `passport.bilibili.com` freezes the page on "已登录,跳转中…" forever.
   * The origin is navigation-only: none of its cookies may be exported.
   */
  it('Bilibili: allows the cross-domain hop home, but never exports biligame cookies', () => {
    const bilibili = registry.get('bilibili');
    expect(bilibili).not.toBeNull();
    expect(bilibili?.allowedNavigationOrigins).toContain('https://passport.biligame.com');
    expect(bilibili?.cookieOrigins).not.toContain('https://passport.biligame.com');

    // A cookie set by that hop is outside every declared cookie origin, so the
    // export drops it instead of handing a biligame session to the engine.
    const exported = exportFor('bilibili', [
      ...BILIBILI_PARTITION,
      sessionCookie('biligame_sso', 'bg', '.biligame.com', { httpOnly: true }),
    ]);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.cookies.map((cookie) => cookie.name)).not.toContain('biligame_sso');
  });
});

describe('D-348 · Cookie 导出与域名过滤（每站真实形状）', () => {
  it('Vimeo: keeps the login cookie, its subdomains, HttpOnly and session cookies', () => {
    const exported = exportFor('vimeo', VIMEO_PARTITION);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.cookies.map((cookie) => cookie.name).sort())
      .toEqual(['__cf_bm', 'player', 'vimeo', 'vuid']);
    expect(exported.stats.outsideOriginsDropped).toBe(2);
    expect(exported.stats.httpOnly).toBe(2);
    expect(exported.stats.session).toBe(2);
    // The hCaptcha vendor and Google never leave the session.
    const text = serializeNetscape(exported.cookies);
    expect(text).not.toContain('captcha-vendor');
    expect(text).not.toContain('google-session');
    // The credential yt-dlp looks for is there, host-only and HttpOnly.
    expect(text).toContain(`#HttpOnly_vimeo.com\tFALSE\t/\tTRUE\t0\tvimeo\t${SECRET}`);
  });

  it('Bilibili: keeps SESSDATA and the API / passport host-only cookies', () => {
    const exported = exportFor('bilibili', BILIBILI_PARTITION);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.cookies.map((cookie) => cookie.name).sort())
      .toEqual(['DedeUserID', 'SESSDATA', 'bili_jct', 'buvid_fp', 'crystal']);
    expect(exported.stats.outsideOriginsDropped).toBe(1);
  });

  it('YouTube: exports the youtube.com cookies only, never the Google ones', () => {
    const exported = exportFor('youtube', YOUTUBE_PARTITION);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.cookies.map((cookie) => cookie.name).sort())
      .toEqual(['LOGIN_INFO', 'SAPISID', '__Secure-3PAPISID']);
    expect(exported.stats.outsideOriginsDropped).toBe(2);
  });

  it('writes text the A1 importer reads back unchanged', () => {
    for (const [providerId, cookies] of [
      ['vimeo', VIMEO_PARTITION],
      ['bilibili', BILIBILI_PARTITION],
      ['youtube', YOUTUBE_PARTITION],
    ] as const) {
      const exported = exportFor(providerId, cookies);
      expect(exported.ok).toBe(true);
      if (!exported.ok) continue;
      const parsed = parseNetscapeCookies(new TextEncoder().encode(serializeNetscape(exported.cookies)), NOW_SEC);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.cookies.map((cookie) => [cookie.domain, cookie.hostOnly, cookie.httpOnly, cookie.name]))
        .toEqual(exported.cookies.map((cookie) => [cookie.domain, cookie.hostOnly, cookie.httpOnly, cookie.name]));
    }
  });
});

// ---------------------------------------------------------------------------
// 登录编排：用出厂注册表 + 假 Session / 假 auth 服务
// ---------------------------------------------------------------------------

interface LoginHarness {
  service: ReturnType<typeof createAuthLoginService>;
  opened: AuthLoginWindowSpec[];
  closed: string[];
  flushed: string[];
  cleared: string[];
  saved: AuthSaveLoginInput[];
  deleted: string[];
  profiles: Array<{ profileId: string; providerId: string; source: 'manual-import' | 'embedded-login' }>;
  open: Set<string>;
}

function loginHarness(
  cookies: ReadonlyMap<string, readonly SessionCookie[]>,
  profiles: LoginHarness['profiles'] = [],
): LoginHarness {
  const state: LoginHarness = {
    service: null as never,
    opened: [], closed: [], flushed: [], cleared: [], saved: [], deleted: [],
    profiles: [...profiles],
    open: new Set<string>(),
  };
  const session: AuthLoginSessionPort = {
    async open(spec) { state.opened.push(spec); state.open.add(spec.partition); return { ok: true, value: null }; },
    isOpen: (partition) => state.open.has(partition),
    async close(partition) { state.closed.push(partition); state.open.delete(partition); },
    async readCookies(partition) {
      const found = cookies.get(partition);
      return found === undefined
        ? { ok: false, code: 'AUTH_SESSION_READ_FAILED' }
        : { ok: true, value: found };
    },
    async flush(partition) { state.flushed.push(partition); },
    async clear(partition) { state.cleared.push(partition); return { ok: true, value: null }; },
  };
  const auth = {
    authWorkDir: LEASE_ROOT,
    list: async () => ({ ok: true, value: state.profiles }),
    deleteProfile: async (profileId: string) => {
      state.deleted.push(profileId);
      state.profiles = state.profiles.filter((entry) => entry.profileId !== profileId);
      return { ok: true, value: null };
    },
    saveLoginProfile: async (input: AuthSaveLoginInput) => {
      state.saved.push(input);
      state.profiles.push({ profileId: PROFILE_VIMEO, providerId: input.providerId, source: 'embedded-login' });
      return {
        ok: true,
        value: {
          profile: {
            profileId: PROFILE_VIMEO,
            providerId: input.providerId,
            displayName: input.displayName,
            cookieDomains: [...new Set(input.cookies.map((cookie) => cookie.domain))].sort(),
            source: 'embedded-login' as const,
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            validationStatus: input.validationStatus,
            lastValidatedAt: input.lastValidatedAt,
            stats: {
              cookieCount: input.cookies.length,
              sessionCount: input.cookies.filter((cookie) => cookie.expiration === 0).length,
              expiredDropped: input.expiredDropped,
              httpOnlyCount: input.cookies.filter((cookie) => cookie.httpOnly).length,
            },
          },
          replaced: false,
        },
      };
    },
  } as unknown as AuthService;
  state.service = createAuthLoginService({
    registry,
    auth,
    session,
    nowIso: () => NOW_ISO,
    nowEpochSec: () => NOW_SEC,
  });
  return state;
}

describe('D-348 · 登录窗口启动、完成与取消', () => {
  const vimeoCookies = new Map<string, readonly SessionCookie[]>([
    [partitionFor('vimeo'), VIMEO_PARTITION],
  ]);

  it('opens the verified entry in the site\'s own partition and leaks no URL to the renderer', async () => {
    const h = loginHarness(vimeoCookies);
    const started = await h.service.start('vimeo');
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(h.opened).toHaveLength(1);
    expect(h.opened[0]?.partition).toBe('persist:ytvdlt-auth-v1-vimeo');
    expect(h.opened[0]?.loginUrl).toBe('https://vimeo.com/log_in');
    expect(h.opened[0]?.allowedNavigationOrigins).toContain('https://newassets.hcaptcha.com');
    // The renderer learns a name and a mode — never an origin, a URL or a path.
    expect(Object.keys(started.value).sort()).toEqual([
      'displayName', 'loginMode', 'providerId', 'supportsEmbeddedLogin',
    ]);
  });

  it('refuses an unregistered site and a second window', async () => {
    const h = loginHarness(vimeoCookies);
    expect(await h.service.start('netflix')).toEqual({ ok: false, code: 'AUTH_PROVIDER_UNKNOWN' });
    expect((await h.service.start('vimeo')).ok).toBe(true);
    expect(await h.service.start('bilibili')).toEqual({ ok: false, code: 'AUTH_LOGIN_ACTIVE' });
  });

  it('saves what the session holds and never claims a verified account', async () => {
    const h = loginHarness(vimeoCookies);
    await h.service.start('vimeo');
    const done = await h.service.complete('vimeo');
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0]?.providerId).toBe('vimeo');
    expect(h.saved[0]?.cookies.map((cookie) => cookie.name).sort())
      .toEqual(['__cf_bm', 'player', 'vimeo', 'vuid']);
    // `none` strategy: cookies exist, nothing was verified.
    expect(h.saved[0]?.validationStatus).toBe('imported');
    expect(done.value.validationStatus).toBe('imported');
    expect(done.value.exported).toBe(4);
    // The window closes; the session stays for a later re-login.
    expect(h.closed).toEqual(['persist:ytvdlt-auth-v1-vimeo']);
    expect(h.flushed).toEqual(['persist:ytvdlt-auth-v1-vimeo']);
  });

  it('keeps the window open when nothing exportable was read', async () => {
    const h = loginHarness(new Map([
      [partitionFor('vimeo'), [sessionCookie('SID', 'google-only', '.google.com', { httpOnly: true })]],
    ]));
    await h.service.start('vimeo');
    expect(await h.service.complete('vimeo')).toEqual({ ok: false, code: 'AUTH_LOGIN_NO_CREDENTIALS' });
    expect(h.open.has('persist:ytvdlt-auth-v1-vimeo')).toBe(true);
    expect(h.saved).toHaveLength(0);
  });

  it('cancel closes the window and saves nothing', async () => {
    const h = loginHarness(vimeoCookies);
    await h.service.start('vimeo');
    expect(await h.service.cancel('vimeo')).toEqual({ ok: true, value: null });
    expect(h.closed).toEqual(['persist:ytvdlt-auth-v1-vimeo']);
    expect(h.saved).toHaveLength(0);
  });

  it('logout drops the credentials AND the site session; a manual account has none to drop', async () => {
    const h = loginHarness(vimeoCookies, [
      { profileId: PROFILE_VIMEO, providerId: 'vimeo', source: 'embedded-login' },
      { profileId: PROFILE_BILI, providerId: 'manual:bilibili.com', source: 'manual-import' },
    ]);
    expect(await h.service.logout(PROFILE_VIMEO)).toEqual({ ok: true });
    expect(h.deleted).toEqual([PROFILE_VIMEO]);
    expect(h.cleared).toEqual(['persist:ytvdlt-auth-v1-vimeo']);
    expect(await h.service.logout(PROFILE_BILI))
      .toEqual({ ok: false, code: 'AUTH_LOGOUT_UNSUPPORTED', profileRemoved: false });
    // Deleting a manual account still removes the credentials, without touching a partition.
    expect(await h.service.deleteAccount(PROFILE_BILI)).toEqual({ ok: true });
    expect(h.cleared).toEqual(['persist:ytvdlt-auth-v1-vimeo']);
  });
});

// ---------------------------------------------------------------------------
// 重启恢复：真实 auth-service（Vault + profiles.json）over 内存文件系统
// ---------------------------------------------------------------------------

function xor(data: Uint8Array): Uint8Array {
  return data.map((byte) => byte ^ 0x5a);
}

const safeStorage: SafeStoragePort = {
  isAvailable: async () => true,
  encrypt: async (plain) => xor(new TextEncoder().encode(plain)),
  decrypt: async (cipher) => ({ value: new TextDecoder().decode(xor(cipher)), shouldReEncrypt: false }),
};

const unusedPicker: AuthFilePickerPort = {
  pick: async () => ({ canceled: true, code: 'AUTH_IMPORT_CANCELED', bytes: new Uint8Array() }),
};

let idSeq = 0;
function nextId(): string {
  idSeq += 1;
  return `${String(idSeq).padStart(8, '0')}-2222-3333-4444-555555555555`;
}

describe('D-348 · 应用重启后的认证恢复', () => {
  it('the vault — not the login window\'s session — carries the account across a restart', async () => {
    const { ports, state } = createInMemoryPorts();
    const exported = exportFor('vimeo', VIMEO_PARTITION);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    const first = createAuthService({
      fs: ports.fs, safeStorage, filePicker: unusedPicker, dataDir: DATA_DIR,
      nowIso: () => NOW_ISO, nowEpochMs: () => NOW_MS, newId: nextId,
    });
    const saved = await first.saveLoginProfile({
      providerId: 'vimeo',
      displayName: 'Vimeo',
      cookies: exported.cookies,
      validationStatus: 'imported',
      lastValidatedAt: null,
      expiredDropped: 0,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const profileId = saved.value.profile.profileId;

    // "Restart": a brand-new service over the same data directory.
    const second = createAuthService({
      fs: ports.fs, safeStorage, filePicker: unusedPicker, dataDir: DATA_DIR,
      nowIso: () => NOW_ISO, nowEpochMs: () => NOW_MS, newId: nextId,
    });
    const listed = await second.list();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.value).toHaveLength(1);
    expect(listed.value[0]?.profileId).toBe(profileId);
    expect(listed.value[0]?.source).toBe('embedded-login');
    expect(listed.value[0]?.cookieDomains).toEqual(['player.vimeo.com', 'vimeo.com']);

    const read = await second.readProfileCookies(profileId);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.cookies.map((cookie) => cookie.name).sort())
      .toEqual(['__cf_bm', 'player', 'vimeo', 'vuid']);
    expect(read.value.cookies.find((cookie) => cookie.name === 'vimeo')?.value).toBe(SECRET);

    // The metadata file is plain JSON and carries no cookie value; the vault
    // entry is ciphertext.
    const metadata = [...state.files.entries()].find(([key]) => key.endsWith('profiles.json'));
    expect(metadata?.[1]).not.toContain(SECRET);
    const vault = [...state.bytes.entries()].find(([key]) => key.endsWith('.cookie.enc'));
    expect(vault).toBeDefined();
    expect(new TextDecoder().decode(vault?.[1] ?? new Uint8Array())).not.toContain(SECRET);
  });
});

// ---------------------------------------------------------------------------
// Resolver + 租约 + argv
// ---------------------------------------------------------------------------

function resolverWith(
  profiles: ReadonlyArray<{ profileId: string; providerId: string; cookieDomains: readonly string[] }>,
) {
  return createCookieResolver({
    listProfiles: async () => ({
      ok: true,
      value: profiles.map((profile) => ({ ...profile, validationStatus: 'imported' as const })),
    }),
    legacyCookiesFile: () => null,
  });
}

describe('D-348 · Cookie 进入 Resolver', () => {
  const resolver = resolverWith([
    { profileId: PROFILE_VIMEO, providerId: 'vimeo', cookieDomains: ['player.vimeo.com', 'vimeo.com'] },
    { profileId: PROFILE_BILI, providerId: 'bilibili', cookieDomains: ['api.bilibili.com', 'bilibili.com'] },
  ]);

  it('picks the account that owns the URL — and never a look-alike domain', async () => {
    for (const url of ['https://vimeo.com/123456', 'https://www.vimeo.com/123456', 'https://player.vimeo.com/video/1']) {
      const resolved = await resolver.resolve(url);
      expect(resolved.ok && resolved.value.profileId).toBe(PROFILE_VIMEO);
    }
    const bilibili = await resolver.resolve('https://www.bilibili.com/video/BV1');
    expect(bilibili.ok && bilibili.value.profileId).toBe(PROFILE_BILI);
    for (const url of ['https://notvimeo.com/1', 'https://vimeo.com.evil.example/1', 'https://example.org/v']) {
      const resolved = await resolver.resolve(url);
      expect(resolved.ok && resolved.value.source).toBe('none');
    }
  });

  it('an explicitly chosen account that does not cover the URL is refused, not swapped', async () => {
    expect(await resolver.resolve('https://vimeo.com/1', PROFILE_BILI))
      .toEqual({ ok: false, code: 'AUTH_DOMAIN_NOT_ALLOWED' });
  });
});

interface FakeIo {
  readonly io: AuthWorkIo;
  readonly files: Map<string, string>;
  readonly dirs: Set<string>;
}

function fakeIo(): FakeIo {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const io: AuthWorkIo = {
    async mkdir(dir) { dirs.add(normalize(dir)); },
    async writeTextAtomic(path, text) { files.set(normalize(path), text); },
    async lstat(path) {
      const key = normalize(path);
      if (dirs.has(key)) return { isSymbolicLink: () => false, isFile: () => false, isDirectory: () => true };
      if (files.has(key)) return { isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false };
      throw new Error(`ENOENT: ${path}`);
    },
    async realpath(path) { return normalize(path); },
    async readdir() { return []; },
    async unlink(path) { files.delete(normalize(path)); },
    async rmdir(path) { dirs.delete(normalize(path)); },
  };
  return { io, files, dirs };
}

function leaseOver(cookies: readonly ParsedCookie[]) {
  const fake = fakeIo();
  const readProfileCookies = async (profileId: string): Promise<ProfileCookiesResult> => ({
    ok: true,
    value: { profile: { profileId, validationStatus: 'imported' }, cookies },
  });
  const lease = createCookieTaskLease({
    authWorkDir: LEASE_ROOT,
    readProfileCookies,
    io: fake.io,
    newId: nextId,
  });
  return { lease, fake };
}

describe('D-348 · 每任务独立 Cookie 工作副本（同站，不跨站）', () => {
  const exported = exportFor('vimeo', VIMEO_PARTITION);
  const cookies = exported.ok ? exported.cookies : [];
  // A profile that also holds another site's cookie (a full-browser import).
  const withOtherSite = [
    ...cookies,
    ...(() => {
      const parsed = parseNetscapeCookies(new TextEncoder().encode(
        ['# Netscape HTTP Cookie File', '.other.com\tTRUE\t/\tFALSE\t1800086400\tSID\tOTHER-SITE-SECRET'].join('\n'),
      ), NOW_SEC);
      return parsed.ok ? parsed.cookies : [];
    })(),
  ];

  it('an embed link still gets the login cookie of the parent domain', async () => {
    const { lease, fake } = leaseOver(withOtherSite);
    const result = await lease.acquire({ scopeId: 'task-embed', profileId: PROFILE_VIMEO, host: 'player.vimeo.com' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const text = fake.files.get(result.cookiesFile) ?? '';
    expect(text).toContain(SECRET);
    expect(text).toContain('player-token');
    // Another site never travels with the task.
    expect(text).not.toContain('OTHER-SITE-SECRET');
  });

  it('a site link gets its subdomain cookies too, and two tasks never share a file', async () => {
    const { lease, fake } = leaseOver(withOtherSite);
    const a = await lease.acquire({ scopeId: 'task-A', profileId: PROFILE_VIMEO, host: 'vimeo.com' });
    const b = await lease.acquire({ scopeId: 'task-B', profileId: PROFILE_VIMEO, host: 'vimeo.com' });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.cookiesFile).not.toBe(b.cookiesFile);
    expect(fake.files.get(a.cookiesFile)).toContain('player-token');
    expect(fake.files.get(b.cookiesFile)).toContain(SECRET);
    await lease.release('task-A');
    await lease.release('task-B');
    expect(fake.files.size).toBe(0);
  });

  it('the working copy really reaches the download argv as --cookies', async () => {
    const { lease } = leaseOver(cookies);
    const result = await lease.acquire({ scopeId: 'task-argv', profileId: PROFILE_VIMEO, host: 'vimeo.com' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const request: DownloadRequest = {
      taskId: 't1',
      url: 'https://vimeo.com/123456',
      format: {
        quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null,
        extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto',
        audioFormat: null, audioMultistreams: false,
      } satisfies FormatDomain,
      subtitle: {
        enabled: false, languages: 'en.*,.*-orig', autoCaptions: false,
        skipTranslated: true, convertTo: 'none', embed: false, keepSubtitleFile: false,
      } satisfies SubtitleDomain,
      paths: {
        videoDir: 'C:/V', audioDir: 'C:/A', commandDir: 'C:/C', privateMode: false,
        subdirByExtractor: false, subdirByPlaylist: false, outputTemplate: '%(title)s.%(ext)s', tempDir: '',
      } satisfies PathsDomain,
      network: {
        rateLimit: null, proxy: null, cookiesFile: result.cookiesFile, userAgent: null,
        ipv4Only: false, concurrentFragments: null, aria2cPath: null,
      } satisfies NetworkDomain,
      advanced: {
        sponsorblockRemove: null, downloadSections: null, splitChapters: false,
        customTitle: null, debug: false, downloadArchive: null, customCommand: null,
      } satisfies AdvancedDomain,
    };
    const argv = buildDownload(request, {
      jsRuntimePath: 'C:/runtime/node.exe',
      ffmpegDir: 'C:/runtime/ffmpeg',
      artifactManifestPath: 'C:/temp/manifest.txt',
    });
    expect(argv[argv.indexOf('--cookies') + 1]).toBe(result.cookiesFile);
    expect(argv).not.toContain('--cookies-from-browser');
  });
});

// ---------------------------------------------------------------------------
// 预检 / 格式列表 / 下载同一账号
// ---------------------------------------------------------------------------

function precheckAuth(
  options: { profileId?: string | null; cookiesFile?: string | null; storeReadable?: boolean; leaseable?: boolean } = {},
): PrecheckAuthPort & { released: number } {
  const state = { released: 0 };
  const port: PrecheckAuthPort = {
    async profileIdFor() {
      return options.storeReadable === false
        ? { ok: false }
        : { ok: true, profileId: options.profileId ?? PROFILE_VIMEO };
    },
    async lease() {
      if (options.leaseable === false) return null;
      return {
        cookiesFile: options.cookiesFile === undefined ? 'C:/data/auth-work/lease/cookies.txt' : options.cookiesFile,
        release: async () => { state.released += 1; },
      };
    },
  };
  return Object.defineProperty(port, 'released', { get: () => state.released }) as PrecheckAuthPort & { released: number };
}

const MEDIA: MediaInfo = {
  id: 'x', title: 't', uploader: null, uploader_id: null, duration: 1, thumbnail: null,
  webpage_url: 'https://vimeo.com/123456', extractor_key: 'vimeo', description: null,
  upload_date: null, ext: 'mp4', formats: [], subtitles: {}, automatic_captions: {},
  chapters: null, _type: 'video',
};

describe('D-348 · 格式列表与下载同一账号', () => {
  it('the preview probe runs under the resolved account and the ticket remembers it', async () => {
    const auth = precheckAuth();
    const seen: Array<[string, string | undefined]> = [];
    let seq = 0;
    const service = createSubtitlePreviewService({
      probe: async (url, cookiesFile) => { seen.push([url, cookiesFile]); return MEDIA; },
      withAuth: (url, run) => runWithPrecheckAuth(auth, url, run),
      clock: { nowIso: () => NOW_ISO, nowEpochMs: () => NOW_MS },
      newId: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
    });
    const result = await service.preview('https://vimeo.com/123456');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(seen).toEqual([['https://vimeo.com/123456', 'C:/data/auth-work/lease/cookies.txt']]);
    const consumed = service.consume(result.preview.previewId, 'https://vimeo.com/123456');
    expect(consumed.ok && consumed.consumption.profileId).toBe(PROFILE_VIMEO);
    expect(auth.released).toBe(1);
  });

  it('never falls back to an anonymous probe when the credentials cannot be produced', async () => {
    for (const auth of [precheckAuth({ leaseable: false }), precheckAuth({ storeReadable: false })]) {
      await expect(runWithPrecheckAuth(auth, 'https://vimeo.com/1', async () => 'probed'))
        .rejects.toMatchObject({ code: 'AUTH_CREDENTIAL_UNAVAILABLE' });
    }
  });
});

function engine(): DownloadEngine {
  return {
    async version() { return 'fake'; },
    // A different object from the preview's, so "was the preview reused?" is
    // observable even after the queue ran its own probe.
    async probe() { return { ...MEDIA, title: 'probed-by-queue' }; },
    async probePlaylist(): Promise<PlaylistInfo> {
      return {
        id: 'PL1', title: 'Fixture', _type: 'playlist', extractor_key: 'vimeo',
        webpage_url: 'https://vimeo.com/playlist', entries: [],
      };
    },
    download(req: DownloadRequest, onEvent: (event: EngineEvent) => void) {
      queueMicrotask(() => {
        onEvent({
          type: 'completed', taskId: req.taskId,
          artifacts: [{ taskId: req.taskId, path: `${req.paths.videoDir}/${req.taskId}.mp4`, kind: 'video', sizeBytes: 1 }],
        });
      });
      return { pid: 1, cancel: async () => true };
    },
    async selfUpdate() {
      return { fromVersion: '', toVersion: '', channel: 'stable', changed: false };
    },
  };
}

const verifier = {
  async verify() {
    return {
      taskId: 'x', artifacts: [], postprocessed: false,
      criteria: [{ id: 'C1' as const, status: 'PASS' as const, detail: 'ok' }],
      ok: true, failureCode: null, durationMs: 1,
    };
  },
};

async function intake(resolveAuth: (url: string) => Promise<AuthIntakeResolution>) {
  const mem = createInMemoryPorts();
  const host = await createM4Host({
    ports: mem.ports,
    engine: engine(),
    verifier,
    jsRuntimePath: 'C:/runtime/node.exe',
    appVersion: '0.3.5',
    engineVersion: '2026.10.26',
    resolveAuth,
  });
  return host;
}

describe('D-348 · 预览票据与入队绑定必须同一账号', () => {
  const boundTo = (profileId: string | null) => async (): Promise<AuthIntakeResolution> => ({
    ok: true,
    binding: profileId === null ? null : { profileId, providerId: 'vimeo' },
  });

  it('reuses the probed media when the task binds to the same account', async () => {
    const host = await intake(boundTo(PROFILE_VIMEO));
    const [taskId] = await host.enqueueSingle({
      url: 'https://vimeo.com/123456',
      kind: 'video',
      mediaInfo: MEDIA,
      mediaInfoProfileId: PROFILE_VIMEO,
    });
    expect(host.task.queue.get(taskId ?? '')?.mediaInfo).toBe(MEDIA);
    host.dispose();
  });

  it('drops it when the account changed or disappeared — the queue probes under its own lease', async () => {
    for (const binding of [boundTo(PROFILE_BILI), boundTo(null)]) {
      const host = await intake(binding);
      const [taskId] = await host.enqueueSingle({
        url: 'https://vimeo.com/123456',
        kind: 'video',
        mediaInfo: MEDIA,
        mediaInfoProfileId: PROFILE_VIMEO,
      });
      // Never the preview's object: whatever is there now came from the queue's
      // own probe (or the record has not been probed yet).
      expect(host.task.queue.get(taskId ?? '')?.mediaInfo).not.toBe(MEDIA);
      host.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// 错误处理：引擎自己的 ERROR 行
// ---------------------------------------------------------------------------

describe('D-348 · 引擎报错分类（不把一切都说成 Cookie 失效）', () => {
  const mapper = new ErrorMapper();
  const map = (stderr: string) => mapper.map(stderr, {
    url: 'https://vimeo.com/123456', stderr, engineVersion: '2026.10.26', appVersion: '0.3.5', os: 'Windows_NT',
  });

  it.each([
    ['ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.', 'AUTH_REQUIRED'],
    ["ERROR: [youtube] abc: Sign in to confirm you're not a bot.", 'AUTH_REQUIRED'],
    ['ERROR: [vimeo] 123: This video is only available for registered users. Use --cookies-from-browser or --cookies for the authentication.', 'AUTH_REQUIRED'],
    ['ERROR: [vimeo] 123: The web client only works when logged-in', 'AUTH_REQUIRED'],
    ['ERROR: [bilibili] BV1: You need to login to access your watchlater list. Use --cookies-from-browser or --cookies for the authentication.', 'AUTH_REQUIRED'],
    ['ERROR: [bilibili] BV1: Unable to download API page: HTTP Error 401: Unauthorized', 'AUTH_REQUIRED'],
    ['ERROR: [youtube] abc: This video is available to members only. Join this channel to get access to members-only content.', 'MEMBERSHIP_REQUIRED'],
    ['ERROR: [bilibili] BV1: This video is for premium members only. Use --cookies-from-browser or --cookies for the authentication.', 'MEMBERSHIP_REQUIRED'],
    ['ERROR: [bilibili] BV1: You need to purchase the course to download this episode', 'MEMBERSHIP_REQUIRED'],
    // D-349: ownership wording is a CONTENT verdict (this video/playlist belongs
    // to somebody else), not an entitlement one — and it must beat AUTH_REQUIRED,
    // whose generic "You need to log in" would otherwise claim it.
    ['ERROR: [bilibili] BV1: This is a private playlist. You need to login as its owner', 'CONTENT_UNAVAILABLE'],
    ['ERROR: [youtube] abc: Private video', 'CONTENT_UNAVAILABLE'],
    ['ERROR: [youtube] abc: Video unavailable', 'CONTENT_UNAVAILABLE'],
    ['ERROR: [bilibili] BV1: This video may be deleted or geo-restricted.', 'CONTENT_UNAVAILABLE'],
    ['ERROR: [vimeo] 123: This video is not available from your location due to geo restriction', 'CONTENT_UNAVAILABLE'],
    ['ERROR: [youtube] abc: No video formats found!', 'NO_FORMATS'],
    ['ERROR: unable to download video data: HTTP Error 503: Service Unavailable', 'SITE_UNAVAILABLE'],
    ['ERROR: unable to download webpage: HTTP Error 403: Forbidden', 'HTTP_403'],
    ['ERROR: unable to download webpage: HTTP Error 429: Too Many Requests', 'HTTP_429'],
  ])('%s', (stderr, code) => {
    expect(map(stderr).code).toBe(code);
  });

  it('a login hint on a WARNING line is never the reason a download failed', () => {
    const stderr = [
      '[bilibili] BV1: Subtitles are only available when logged in. Use --cookies-from-browser or --cookies for the authentication.',
      'ERROR: [bilibili] BV1: Unable to extract initial state',
    ].join('\n');
    expect(map(stderr).code).toBe('UNKNOWN');
  });

  it('only "try again later" is retryable', () => {
    expect(map('ERROR: [youtube] abc: Sign in to confirm you’re not a bot.').retryable).toBe(false);
    expect(map('ERROR: [youtube] abc: Private video').retryable).toBe(false);
    expect(map('ERROR: unable to download video data: HTTP Error 503: Service Unavailable').retryable).toBe(true);
  });
});
