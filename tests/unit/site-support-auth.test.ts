/**
 * A2 (D-343) · 预检与下载的账号一致性。
 *
 * 断言重点：
 *   - verdict 缓存键纳入 profileId：换账号后不会命中旧结论；
 *   - 预检租约是短命的：签发 → 用完即收，三个 worker 不共用可写文件；
 *   - 凭据产不出来时**不回落**（不跑 Legacy、不匿名），并给出不缓存的
 *     INDETERMINATE（fail-open 不变）；
 *   - 没有 auth 端口时行为与 A2 之前逐字相同（回归）。
 */
import { describe, expect, it } from 'vitest';
import type { ExtractorCatalogResult, UrlSupportResult } from '@ytvdlt/shared';
import {
  SiteSupportService, type SiteSupportAuthPort,
} from '../../apps/desktop/src/main/site-support-service.js';

const PROFILE_A = '11111111-2222-3333-4444-555555555555';
const PROFILE_B = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

interface EngineLog {
  checks: Array<{ url: string; cookiesFile?: string }>;
}

function engine(log: EngineLog) {
  return {
    async listExtractors(): Promise<ExtractorCatalogResult> {
      return { ok: false, reason: 'ENGINE_UNAVAILABLE', detail: 'not needed here' };
    },
    async checkUrlSupport(url: string, opts: { cookiesFile?: string }): Promise<UrlSupportResult> {
      log.checks.push({ url, ...(opts.cookiesFile === undefined ? {} : { cookiesFile: opts.cookiesFile }) });
      return { url, state: 'SUPPORTED', extractor: 'generic', cached: false, reason: 'engine resolved media' };
    },
  };
}

function service(options: {
  log: EngineLog;
  auth?: SiteSupportAuthPort;
  network?: () => { proxy?: string; cookiesFile?: string; userAgent?: string };
}) {
  return new SiteSupportService({
    engine: engine(options.log),
    enginePath: 'C:/yt-dlp.exe',
    engineVersion: () => '2026.10.26',
    jsRuntimePath: 'C:/node.exe',
    clock: { nowEpochMs: () => 1_000, nowIso: () => '2026-12-11T00:00:00.000Z' },
    ...(options.auth === undefined ? {} : { auth: options.auth }),
    ...(options.network === undefined ? {} : { network: options.network }),
  });
}

function authPort(options: {
  profileId?: string | null;
  leaseOk?: boolean;
  resolveOk?: boolean;
  released?: string[];
} = {}): SiteSupportAuthPort {
  const released = options.released ?? [];
  return {
    async profileIdFor() {
      return options.resolveOk === false
        ? { ok: false as const }
        : { ok: true as const, profileId: options.profileId ?? null };
    },
    async lease() {
      if (options.leaseOk === false) return null;
      return {
        cookiesFile: 'C:/data/auth-work/precheck-1/cookies.txt',
        release: async () => { released.push('released'); },
      };
    },
  };
}

describe('预检 · 账号进缓存键', () => {
  it('does not reuse a verdict produced under another account', async () => {
    const log: EngineLog = { checks: [] };
    let current = PROFILE_A;
    const port = authPort({ profileId: PROFILE_A });
    const withAccount = service({
      log,
      auth: {
        async profileIdFor() { return { ok: true as const, profileId: current }; },
        lease: port.lease,
      },
    });
    const first = await withAccount.checkUrl('https://example.com/v');
    expect(first.cached).toBe(false);
    expect(log.checks).toHaveLength(1);

    current = PROFILE_B;
    const second = await withAccount.checkUrl('https://example.com/v');
    expect(second.cached).toBe(false);
    expect(log.checks).toHaveLength(2);
  });

  it('reuses the verdict for the SAME account', async () => {
    const log: EngineLog = { checks: [] };
    const svc = service({ log, auth: authPort({ profileId: PROFILE_A }) });
    await svc.checkUrl('https://example.com/v');
    const again = await svc.checkUrl('https://example.com/v');
    expect(again.cached).toBe(true);
    expect(log.checks).toHaveLength(1);
  });
});

describe('预检 · 短命租约', () => {
  it('issues a lease per check and releases it when the check settles', async () => {
    const log: EngineLog = { checks: [] };
    const released: string[] = [];
    const svc = service({ log, auth: authPort({ profileId: PROFILE_A, released }) });
    await svc.checkUrl('https://example.com/v');
    expect(log.checks[0]?.cookiesFile).toBe('C:/data/auth-work/precheck-1/cookies.txt');
    expect(released).toEqual(['released']);
  });

  it('a matched profile never runs next to the legacy cookie file', async () => {
    const log: EngineLog = { checks: [] };
    const svc = service({
      log,
      auth: authPort({ profileId: PROFILE_A }),
      network: () => ({ cookiesFile: 'C:/legacy.txt' }),
    });
    await svc.checkUrl('https://example.com/v');
    expect(log.checks[0]?.cookiesFile).toBe('C:/data/auth-work/precheck-1/cookies.txt');
    expect(log.checks[0]?.cookiesFile).not.toBe('C:/legacy.txt');
  });

  it('a cache hit costs no lease at all', async () => {
    const log: EngineLog = { checks: [] };
    const released: string[] = [];
    const svc = service({ log, auth: authPort({ profileId: PROFILE_A, released }) });
    await svc.checkUrl('https://example.com/v');
    expect(released).toHaveLength(1);
    await svc.checkUrl('https://example.com/v');
    expect(released).toHaveLength(1);
  });
});

describe('预检 · 凭据产不出来时不回落', () => {
  it('answers INDETERMINATE (fail-open) and never asks the engine', async () => {
    const log: EngineLog = { checks: [] };
    const svc = service({
      log,
      auth: authPort({ profileId: PROFILE_A, leaseOk: false }),
      network: () => ({ cookiesFile: 'C:/legacy.txt' }),
    });
    const verdict = await svc.checkUrl('https://example.com/v');
    expect(verdict.state).toBe('INDETERMINATE');
    expect(log.checks).toHaveLength(0);
    // Not cached: a later attempt with working credentials must ask again.
    const again = await svc.checkUrl('https://example.com/v');
    expect(again.cached).toBe(false);
  });

  it('an unreadable credential store is a refusal, not "no profile"', async () => {
    const log: EngineLog = { checks: [] };
    const svc = service({ log, auth: authPort({ resolveOk: false }) });
    const verdict = await svc.checkUrl('https://example.com/v');
    expect(verdict.state).toBe('INDETERMINATE');
    expect(log.checks).toHaveLength(0);
  });
});

describe('预检 · 回归', () => {
  it('without the auth port the config cookie file is forwarded verbatim', async () => {
    const log: EngineLog = { checks: [] };
    const svc = service({ log, network: () => ({ cookiesFile: 'C:/legacy.txt', proxy: 'http://p:1' }) });
    await svc.checkUrl('https://example.com/v');
    expect(log.checks[0]?.cookiesFile).toBe('C:/legacy.txt');
  });

  it('the auth port owns the cookie file even when nothing is bound', async () => {
    const log: EngineLog = { checks: [] };
    const svc = service({
      log,
      auth: {
        async profileIdFor() { return { ok: true as const, profileId: null }; },
        async lease() { return { cookiesFile: null, release: async () => undefined }; },
      },
      network: () => ({ cookiesFile: 'C:/legacy.txt' }),
    });
    await svc.checkUrl('https://example.com/v');
    expect(log.checks[0]?.cookiesFile).toBeUndefined();
  });
});
