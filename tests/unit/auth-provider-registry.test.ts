/**
 * D-346 · A3 Auth Provider Registry。
 *
 * 断言的是**声明的合法性与两条分离规则**：
 *   - 注册表与 yt-dlp Extractor 列表完全分离（这里没有任何 Extractor 概念）；
 *   - `allowedNavigationOrigins`（登录过程可跳转）≠ `cookieOrigins`（可导出 Cookie），
 *     身份提供商域名出现在前者里，绝不意味着它出现在后者里；
 *   - 出厂注册表（D-348 起）恰好是实测过的三个站，且身份提供商 / 验证码域名
 *     永不进入 `cookieOrigins`。
 */
import { describe, expect, it } from 'vitest';
import {
  AUTH_PARTITION_PREFIX, AUTH_PROVIDERS, createAuthProviderRegistry, isOriginAllowed,
  originHost, partitionFor, type AuthProvider,
} from '../../apps/desktop/src/main/auth/auth-provider-registry.js';
import { AuthError } from '../../apps/desktop/src/main/auth/auth-error.js';

const EMBEDDED: AuthProvider = {
  providerId: 'demo-site',
  displayName: 'Demo Site',
  loginMode: 'embedded-session',
  loginUrl: 'https://accounts.demo.example/login',
  // The identity provider is reachable during login…
  allowedNavigationOrigins: ['https://accounts.demo.example', 'https://idp.example'],
  // …and is deliberately NOT a cookie origin.
  cookieOrigins: ['https://www.demo.example'],
  validationStrategy: 'none',
  supportsEmbeddedLogin: true,
};

const MANUAL: AuthProvider = {
  providerId: 'manual-site',
  displayName: 'Manual Site',
  loginMode: 'manual-only',
  loginUrl: '',
  allowedNavigationOrigins: [],
  cookieOrigins: [],
  validationStrategy: 'none',
  supportsEmbeddedLogin: false,
};

function invalid(provider: unknown): void {
  try {
    createAuthProviderRegistry([provider as AuthProvider]);
  } catch (error) {
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).code).toBe('AUTH_PROVIDER_INVALID');
    return;
  }
  throw new Error('expected the registry to refuse this provider');
}

describe('auth provider registry · 出厂状态（D-348）', () => {
  it('ships exactly the three sites whose login page was opened and recorded', () => {
    const registry = createAuthProviderRegistry(AUTH_PROVIDERS);
    expect(registry.list().map((provider) => provider.providerId).sort())
      .toEqual(['bilibili', 'vimeo', 'youtube']);
    expect(registry.listEmbeddable().map((provider) => provider.providerId).sort())
      .toEqual(['bilibili', 'vimeo', 'youtube']);
    // An unregistered site is still refused, however famous it is.
    expect(registry.get('example')).toBeNull();
  });

  it('never lets an identity provider or a captcha host become a cookie origin', () => {
    const registry = createAuthProviderRegistry(AUTH_PROVIDERS);
    const youtube = registry.get('youtube');
    expect(youtube?.allowedNavigationOrigins).toContain('https://accounts.google.com');
    expect(youtube?.cookieOrigins).not.toContain('https://accounts.google.com');
    expect(youtube?.cookieOrigins).not.toContain('https://accounts.youtube.com');
    const vimeo = registry.get('vimeo');
    expect(vimeo?.allowedNavigationOrigins).toContain('https://newassets.hcaptcha.com');
    expect(vimeo?.cookieOrigins).not.toContain('https://newassets.hcaptcha.com');
    const bilibili = registry.get('bilibili');
    expect(bilibili?.allowedNavigationOrigins).toContain('https://s1.hdslb.com');
    expect(bilibili?.cookieOrigins).not.toContain('https://s1.hdslb.com');
  });

  it('opens each site at the entry that was verified, and claims no verified account', () => {
    const registry = createAuthProviderRegistry(AUTH_PROVIDERS);
    expect(registry.get('vimeo')?.loginUrl).toBe('https://vimeo.com/log_in');
    expect(registry.get('bilibili')?.loginUrl).toBe('https://passport.bilibili.com/login');
    expect(registry.get('youtube')?.loginUrl).toBe('https://www.youtube.com/signin');
    // None of the three has an authenticated-only endpoint that answers
    // 401/403 when logged out, so a status probe could only invent a verdict.
    for (const provider of registry.list()) {
      expect(provider.validationStrategy).toBe('none');
      expect(provider.validationUrl).toBeUndefined();
    }
  });
});

describe('auth provider registry · 声明校验（fail-closed）', () => {
  it('accepts a complete embedded provider and normalizes its origins', () => {
    const registry = createAuthProviderRegistry([
      { ...EMBEDDED, allowedNavigationOrigins: ['https://IDP.example/', 'https://accounts.demo.example'] },
    ]);
    const provider = registry.get('demo-site');
    expect(provider?.allowedNavigationOrigins).toEqual(['https://accounts.demo.example', 'https://idp.example']);
    expect(provider?.cookieOrigins).toEqual(['https://www.demo.example']);
    expect(registry.listEmbeddable().map((entry) => entry.providerId)).toEqual(['demo-site']);
  });

  it('keeps the IdP out of the cookie origins even though it is navigable', () => {
    const provider = createAuthProviderRegistry([EMBEDDED]).get('demo-site');
    expect(provider?.allowedNavigationOrigins).toContain('https://idp.example');
    expect(provider?.cookieOrigins).not.toContain('https://idp.example');
  });

  it('accepts a manual-only provider with nothing declared', () => {
    const registry = createAuthProviderRegistry([MANUAL]);
    expect(registry.list()).toHaveLength(1);
    expect(registry.listEmbeddable()).toEqual([]);
  });

  it('refuses every ambiguous or unsafe declaration', () => {
    invalid({ ...EMBEDDED, providerId: 'Demo' });
    invalid({ ...EMBEDDED, providerId: '../evil' });
    invalid({ ...EMBEDDED, providerId: 'a'.repeat(65) });
    invalid({ ...EMBEDDED, displayName: '   ' });
    invalid({ ...EMBEDDED, displayName: 'bad\u0007name' });
    invalid({ ...EMBEDDED, displayName: 'x'.repeat(81) });
    invalid({ ...EMBEDDED, loginMode: 'manual-only' });
    invalid({ ...EMBEDDED, supportsEmbeddedLogin: false });
    invalid({ ...EMBEDDED, loginUrl: 'http://accounts.demo.example/login' });
    invalid({ ...EMBEDDED, loginUrl: 'https://evil.example/login' });
    invalid({ ...EMBEDDED, allowedNavigationOrigins: [] });
    invalid({ ...EMBEDDED, cookieOrigins: [] });
    invalid({ ...EMBEDDED, allowedNavigationOrigins: ['http://idp.example'] });
    invalid({ ...EMBEDDED, allowedNavigationOrigins: ['https://idp.example/with/path'] });
    invalid({ ...EMBEDDED, allowedNavigationOrigins: ['https://idp.example?x=1'] });
    invalid({ ...EMBEDDED, allowedNavigationOrigins: ['https://user:pw@idp.example'] });
    invalid({ ...EMBEDDED, allowedNavigationOrigins: ['file:///C:/x'] });
    invalid({ ...EMBEDDED, allowedNavigationOrigins: ['not a url'] });
    invalid({ ...EMBEDDED, validationStrategy: 'cookie-presence-plus-probe' });
    invalid({
      ...EMBEDDED,
      validationStrategy: 'cookie-presence-plus-probe',
      validationUrl: 'https://idp.example/me',
    });
    invalid({ ...EMBEDDED, validationUrl: 'https://www.demo.example/me' });
    invalid({ ...MANUAL, loginUrl: 'https://accounts.manual.example' });
    invalid({ ...MANUAL, cookieOrigins: ['https://www.manual.example'] });
    invalid({ ...MANUAL, validationStrategy: 'cookie-presence-plus-probe' });
    invalid({ ...EMBEDDED, allowedNavigationOrigins: new Array(33).fill('https://idp.example') });
  });

  it('refuses two providers that would share one session partition', () => {
    expect(() => createAuthProviderRegistry([EMBEDDED, { ...EMBEDDED }])).toThrow(AuthError);
  });
});

describe('auth provider registry · 导航与分区', () => {
  const registry = createAuthProviderRegistry([EMBEDDED]);

  it('allows only declared https origins', () => {
    const origins = registry.get('demo-site')?.allowedNavigationOrigins ?? [];
    expect(isOriginAllowed(origins, 'https://idp.example/authorize?x=1')).toBe(true);
    expect(isOriginAllowed(origins, 'https://accounts.demo.example')).toBe(true);
    expect(isOriginAllowed(origins, 'https://notidp.example/')).toBe(false);
    expect(isOriginAllowed(origins, 'https://idp.example.evil.com/')).toBe(false);
    expect(isOriginAllowed(origins, 'http://idp.example/')).toBe(false);
    expect(isOriginAllowed(origins, 'file:///C:/Windows/System32')).toBe(false);
    expect(isOriginAllowed(origins, 'data:text/html,<script>1</script>')).toBe(false);
    expect(isOriginAllowed(origins, 'about:blank')).toBe(false);
    expect(isOriginAllowed(origins, 'not a url')).toBe(false);
    expect(isOriginAllowed(origins, '')).toBe(false);
  });

  it('gives every provider its own persist: partition and refuses a raw id', () => {
    expect(partitionFor('demo-site')).toBe(`${AUTH_PARTITION_PREFIX}demo-site`);
    for (const bad of ['../evil', 'C:/evil', 'UPPER', '', 'a'.repeat(65)]) {
      expect(() => partitionFor(bad)).toThrow(AuthError);
    }
  });

  it('normalizes an origin to the host cookie comparisons use', () => {
    expect(originHost('https://WWW.Demo.Example')).toBe('www.demo.example');
    expect(originHost('https://www.demo.example.')).toBe('www.demo.example');
    expect(originHost('http://www.demo.example')).toBeNull();
    expect(originHost('nope')).toBeNull();
  });
});
