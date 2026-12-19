/**
 * D-349 · 三项在线审计修复的边界断言。
 *
 *   1. **公共后缀**（P2-01）：`co.uk` / `com.cn` / `github.io` 这类**多标签**公共后缀
 *      此前能授权它下面的任意注册域名（`one.co.uk` 与 `two.co.uk` 会被同一份凭据覆盖）。
 *      三个消费点——导入后的 Resolver、每任务工作副本、Cookie 适用性——必须共用同一条
 *      判定，且单标签 / 形近域名的旧边界一条都不能松。
 *   2. **预览账号闭环**（P2-02）：播放列表票据必须记住「哪个账号探的」，入队时账号变了
 *      就整批拒绝，而不是把 A 账号看得见的列表用 B 账号的凭据去下。
 *   3. **取消登录**（P3-01）：`persist:` 分区不会因为关窗口就消失，所以「取消」必须
 *      连会话一起清掉，否则下一个打开窗口的人会接着上一个人的登录状态。
 *
 * 全部离线：窗口 / 会话 / 引擎 / 文件系统都是注入的假端口。
 */
import { normalize } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  DownloadEngine, DownloadRequest, EngineEvent, PlaylistInfo,
} from '@ytvdlt/shared';
import { isPublicSuffix, PUBLIC_SUFFIX_SNAPSHOT } from '@ytvdlt/core';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';
import { cookieAppliesToHost, domainAuthorizesHost, filterBySite } from '../../apps/desktop/src/main/auth/cookie-parse.js';
import { createCookieResolver } from '../../apps/desktop/src/main/auth/cookie-resolver.js';
import {
  createCookieTaskLease, type AuthWorkIo, type ProfileCookiesResult,
} from '../../apps/desktop/src/main/auth/cookie-task-lease.js';
import {
  AUTH_PROVIDERS, createAuthProviderRegistry, partitionFor,
} from '../../apps/desktop/src/main/auth/auth-provider-registry.js';
import {
  createAuthLoginService, type AuthLoginSessionPort, type AuthLoginWindowSpec,
} from '../../apps/desktop/src/main/auth/auth-login-service.js';
import type { AuthService } from '../../apps/desktop/src/main/auth/auth-service.js';
import type { ParsedCookie } from '../../apps/desktop/src/main/auth/cookie-parse.js';
import { PlaylistPreviewService } from '../../apps/desktop/src/main/playlist-preview-service.js';
import { createM4Host } from '../../apps/desktop/src/main/m4-host.js';
import type { AuthIntakeResolution } from '../../apps/desktop/src/main/auth/auth-refusal.js';
import type { PlaylistEnqueueInput } from '../../apps/desktop/src/main/m4-intake-playlist.js';

const NOW_MS = 1_800_000_000_000;
const NOW_ISO = new Date(NOW_MS).toISOString();
const NOW_SEC = Math.floor(NOW_MS / 1000);
const LEASE_ROOT = 'C:/data/auth-work';
const PROFILE_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const PROFILE_B = 'bbbbbbbb-2222-4222-8222-222222222222';

function cookie(domain: string, name: string, options: { hostOnly?: boolean } = {}): ParsedCookie {
  const dot = options.hostOnly === true ? '' : '.';
  const raw = `${dot}${domain}\t${options.hostOnly === true ? 'FALSE' : 'TRUE'}\t/\tFALSE\t${NOW_SEC + 86_400}\t${name}\tsecret-${name}`;
  return {
    domain,
    hostOnly: options.hostOnly === true,
    path: '/',
    secure: false,
    expiration: NOW_SEC + 86_400,
    name,
    value: `secret-${name}`,
    httpOnly: false,
    raw,
  };
}

// ---------------------------------------------------------------------------
// 1) 公共后缀判定本身
// ---------------------------------------------------------------------------

describe('D-349 · 公共后缀判定（vendored PSL 快照）', () => {
  it('names the suffixes the audit called out', () => {
    for (const domain of ['co.uk', 'com.cn', 'github.io', 'co.jp', 's3.amazonaws.com']) {
      expect(isPublicSuffix(domain), domain).toBe(true);
    }
  });

  it('a public suffix is never mistaken for a registrable domain', () => {
    for (const domain of ['example.com', 'www.example.co.uk', 'vimeo.com', 'localhost']) {
      expect(isPublicSuffix(domain), domain).toBe(false);
    }
  });

  it('honours wildcard AND exception rules from the list itself', () => {
    // PSL: `*.ck` makes every `<x>.ck` a suffix, and `!www.ck` takes that one back.
    expect(isPublicSuffix('foo.ck')).toBe(true);
    expect(isPublicSuffix('www.ck')).toBe(false);
  });

  it('normalizes case and a trailing root dot', () => {
    expect(isPublicSuffix('CO.UK')).toBe(true);
    expect(isPublicSuffix('co.uk.')).toBe(true);
    expect(isPublicSuffix('EXAMPLE.COM')).toBe(false);
    expect(isPublicSuffix('')).toBe(false);
  });

  it('D-364: punycode (xn--) spellings of IDN suffixes hit the same floor', () => {
    // PSL stores Unicode (`公司.cn`) while cookie domains arrive ASCII/punycode.
    expect(isPublicSuffix('公司.cn')).toBe(true);
    expect(isPublicSuffix('xn--55qx5d.cn')).toBe(true);
    expect(isPublicSuffix('XN--55QX5D.CN.')).toBe(true);
    expect(isPublicSuffix('other.xn--55qx5d.cn')).toBe(false);
  });

  it('publishes its provenance so the snapshot cannot become an anonymous blob', () => {
    expect(PUBLIC_SUFFIX_SNAPSHOT.source).toContain('publicsuffix.org');
    expect(PUBLIC_SUFFIX_SNAPSHOT.license).toBe('MPL-2.0');
    expect(PUBLIC_SUFFIX_SNAPSHOT.rules).toBeGreaterThan(5_000);
  });
});

// ---------------------------------------------------------------------------
// 2) 三个消费点共用同一谓词
// ---------------------------------------------------------------------------

describe('D-349 · 公共后缀在三个边界上都不授权', () => {
  it('a cookie whose domain IS a public suffix applies to nothing beneath it', () => {
    const suffixCookie = cookie('co.uk', 'TRACKER');
    expect(cookieAppliesToHost(suffixCookie, 'one.co.uk')).toBe(false);
    expect(cookieAppliesToHost(suffixCookie, 'two.co.uk')).toBe(false);
    // Not even to the literal name: nothing legitimate is served from `co.uk`.
    expect(cookieAppliesToHost(suffixCookie, 'co.uk')).toBe(false);

    const ioCookie = cookie('github.io', 'PAGES');
    expect(cookieAppliesToHost(ioCookie, 'someone.github.io')).toBe(false);
  });

  it('D-364: a punycode IDN public suffix never authorizes unrelated sibling sites', () => {
    const idnCookie = cookie('xn--55qx5d.cn', 'TRACKER');
    expect(cookieAppliesToHost(idnCookie, 'other.xn--55qx5d.cn')).toBe(false);
    expect(cookieAppliesToHost(idnCookie, 'xn--55qx5d.cn')).toBe(false);
    expect(domainAuthorizesHost('xn--55qx5d.cn', 'other.xn--55qx5d.cn')).toBe(false);
    // Unicode spelling stays rejected too.
    expect(cookieAppliesToHost(cookie('公司.cn', 'TRACKER'), 'other.公司.cn')).toBe(false);
  });

  it('the working-copy filter drops it in both directions', () => {
    const cookies = [cookie('co.uk', 'TRACKER'), cookie('vimeo.com', 'VIMEO', { hostOnly: true })];
    expect(filterBySite(cookies, 'one.co.uk')).toEqual([]);
    // Regression: the D-348 rule that a site link still gets its own host-only
    // cookie is not weakened by the new floor.
    expect(filterBySite(cookies, 'vimeo.com').map((entry) => entry.name)).toEqual(['VIMEO']);
  });

  it('a profile that only declares a public suffix never binds a URL', async () => {
    const resolver = createCookieResolver({
      listProfiles: async () => ({
        ok: true,
        value: [
          { profileId: PROFILE_A, providerId: 'manual', cookieDomains: ['co.uk'], validationStatus: 'imported' },
          { profileId: PROFILE_B, providerId: 'manual', cookieDomains: ['shop.example.co.uk'], validationStatus: 'imported' },
        ],
      }),
      legacyCookiesFile: () => null,
    });

    // `co.uk` covers two unrelated registrable domains — it must cover neither.
    for (const url of ['https://one.co.uk/v', 'https://two.co.uk/v']) {
      const resolved = await resolver.resolve(url);
      expect(resolved.ok).toBe(true);
      if (!resolved.ok) return;
      expect(resolved.value.source, url).not.toBe('profile');
      expect(resolved.value.profileId, url).toBeNull();
    }

    // A real registrable domain under the same suffix still binds normally.
    const own = await resolver.resolve('https://shop.example.co.uk/v');
    expect(own.ok && own.value.profileId).toBe(PROFILE_B);

    // Asking for the suffix profile EXPLICITLY is a refusal, never a swap.
    const explicit = await resolver.resolve('https://one.co.uk/v', PROFILE_A);
    expect(explicit.ok).toBe(false);
    if (explicit.ok) return;
    expect(explicit.code).toBe('AUTH_DOMAIN_NOT_ALLOWED');
  });

  it('the working copy never carries a public-suffix cookie', async () => {
    const fake = fakeIo();
    const lease = createCookieTaskLease({
      authWorkDir: LEASE_ROOT,
      readProfileCookies: async (profileId): Promise<ProfileCookiesResult> => ({
        ok: true,
        value: {
          profile: { profileId, validationStatus: 'imported' },
          cookies: [cookie('co.uk', 'TRACKER')],
        },
      }),
      io: fake.io,
      newId: () => 'lease-1',
    });
    const acquired = await lease.acquire({ scopeId: 'task-1', profileId: PROFILE_A, host: 'one.co.uk' });
    expect(acquired.ok).toBe(false);
    if (acquired.ok) return;
    expect(acquired.code).toBe('AUTH_NO_COOKIES_FOR_HOST');
    // Nothing was materialized for a host the cookie cannot reach.
    expect(fake.files.size).toBe(0);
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

// ---------------------------------------------------------------------------
// 3) 取消登录 = 放弃会话
// ---------------------------------------------------------------------------

describe('D-349 · 取消登录清掉 persist: 分区', () => {
  it('cancel closes the window AND clears the site session, saving nothing', async () => {
    const registry = createAuthProviderRegistry(AUTH_PROVIDERS);
    const opened: AuthLoginWindowSpec[] = [];
    const closed: string[] = [];
    const cleared: string[] = [];
    const open = new Set<string>();
    let saved = 0;
    const session: AuthLoginSessionPort = {
      async open(spec) { opened.push(spec); open.add(spec.partition); return { ok: true, value: null }; },
      isOpen: (partition) => open.has(partition),
      async close(partition) { closed.push(partition); open.delete(partition); },
      async readCookies() { return { ok: true, value: [] }; },
      async flush() { /* not reached by cancel */ },
      async clear(partition) { cleared.push(partition); return { ok: true, value: null }; },
    };
    const auth = {
      authWorkDir: LEASE_ROOT,
      list: async () => ({ ok: true, value: [] }),
      deleteProfile: async () => ({ ok: true, value: null }),
      saveLoginProfile: async () => { saved += 1; throw new Error('cancel must not save'); },
    } as unknown as AuthService;
    const service = createAuthLoginService({
      registry, auth, session,
      nowIso: () => NOW_ISO,
      nowEpochSec: () => NOW_SEC,
    });

    const started = await service.start('vimeo');
    expect(started.ok).toBe(true);
    const partition = partitionFor('vimeo');

    const cancelled = await service.cancel('vimeo');
    expect(cancelled.ok).toBe(true);
    expect(closed).toEqual([partition]);
    // The audit's point: a `persist:` partition survives the window, so closing
    // it alone would leave a signed-in session behind that no profile owns.
    expect(cleared).toEqual([partition]);
    expect(saved).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 4) 播放列表：票据记账号，入队不一致就整批拒绝
// ---------------------------------------------------------------------------

const PLAYLIST: PlaylistInfo = {
  id: 'PL1',
  title: 'Fixture playlist',
  _type: 'playlist',
  extractor_key: 'youtube:playlist',
  webpage_url: 'https://www.youtube.com/playlist?list=PL1',
  playlistCount: 2,
  entries: [
    { id: 'ep1', title: '第一集', url: 'https://www.youtube.com/watch?v=ep1', duration: 60, _type: 'url' },
    { id: 'ep2', title: '第二集', url: 'https://www.youtube.com/watch?v=ep2', duration: 61, _type: 'url' },
  ],
};

describe('D-349 · 播放列表票据与入队账号一致', () => {
  it('the ticket carries the account the probe ran under', async () => {
    const service = new PlaylistPreviewService({
      probe: async () => PLAYLIST,
      withAuth: async (_url, run) => ({ value: await run('C:/data/auth-work/lease/cookies.txt'), profileId: PROFILE_A }),
      clock: { nowEpochMs: () => NOW_MS },
      newId: () => 'ticket-1',
    });
    const preview = await service.preview('https://www.youtube.com/playlist?list=PL1');
    expect(preview.ok).toBe(true);
    const consumed = service.consume(preview.previewId, 'https://www.youtube.com/playlist?list=PL1');
    expect(consumed.ok).toBe(true);
    expect(consumed.profileId).toBe(PROFILE_A);
  });

  it('refuses the WHOLE batch when the bound account changed after the preview', async () => {
    const host = await intake(bindingFor(PROFILE_B));
    const input: PlaylistEnqueueInput = {
      selectedIds: ['ep1', 'ep2'],
      playlistUrl: PLAYLIST.webpage_url ?? '',
      kind: 'video',
      playlist: PLAYLIST,
      previewProfileId: PROFILE_A,
    };
    const report = await host.enqueuePlaylistBatchWithReport(input);
    expect(report.enqueued).toBe(0);
    expect(report.taskIds).toEqual([]);
    expect(report.failures.map((row) => row.reason))
      .toEqual(['PREVIEW_ACCOUNT_CHANGED：预览所用的账号已变更，请重新预览后再下载',
        'PREVIEW_ACCOUNT_CHANGED：预览所用的账号已变更，请重新预览后再下载']);
    expect(host.task.queue.list?.()?.length ?? 0).toBe(0);
    host.dispose();
  });

  it('enqueues normally when the account is the one that produced the preview', async () => {
    const host = await intake(bindingFor(PROFILE_A));
    const report = await host.enqueuePlaylistBatchWithReport({
      selectedIds: ['ep1'],
      playlistUrl: PLAYLIST.webpage_url ?? '',
      kind: 'video',
      playlist: PLAYLIST,
      previewProfileId: PROFILE_A,
    });
    expect(report.enqueued).toBe(1);
    expect(host.task.queue.get(report.taskIds[0] ?? '')?.auth?.profileId).toBe(PROFILE_A);
    host.dispose();
  });
});

function bindingFor(profileId: string | null) {
  return async (): Promise<AuthIntakeResolution> => ({
    ok: true,
    binding: profileId === null ? null : { profileId, providerId: 'youtube' },
  });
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

function engine(): DownloadEngine {
  return {
    async version() { return 'fake'; },
    async probe() { return { title: 'probed', formats: [] } as never; },
    async probePlaylist() { return PLAYLIST; },
    download(req: DownloadRequest, onEvent: (event: EngineEvent) => void) {
      queueMicrotask(() => {
        onEvent({
          type: 'completed', taskId: req.taskId,
          artifacts: [{
            taskId: req.taskId, path: `${req.paths.videoDir}/${req.taskId}.mp4`, kind: 'video', sizeBytes: 1,
          }],
        });
      });
      return { pid: 1, cancel: async () => true };
    },
    async selfUpdate() {
      return { fromVersion: '', toVersion: '', channel: 'stable', changed: false };
    },
  };
}

async function intake(resolveAuth: (url: string) => Promise<AuthIntakeResolution>) {
  const mem = createInMemoryPorts();
  return createM4Host({
    ports: mem.ports,
    engine: engine(),
    verifier,
    jsRuntimePath: 'C:/runtime/node.exe',
    appVersion: '0.3.5',
    engineVersion: '2026.10.26',
    resolveAuth,
  });
}
