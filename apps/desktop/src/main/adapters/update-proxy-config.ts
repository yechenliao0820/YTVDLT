/**
 * Update proxy configuration — extracted verbatim from
 * electron-update-network.ts (D-317 · S6). Pure: URL parsing, scheme mapping
 * and the session-isolation cache key; credentials are never echoed into
 * proxyRules, headers, logs or error details.
 */
import { createHash } from 'node:crypto';

/* -------------------------------------------------------------------------- */
/* Proxy configuration — pure, never echoes secrets                            */
/* -------------------------------------------------------------------------- */

/** Thrown for an unusable `network.proxy`; the message NEVER contains its value. */
export class UpdateProxyConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpdateProxyConfigError';
  }
}

export interface UpdateProxyCredentials {
  readonly host: string;
  readonly port: number;
  readonly username: string;
  readonly password: string;
}

export interface UpdateProxyConfig {
  readonly mode: 'system' | 'fixed_servers';
  /** Chromium `proxyRules`, rebuilt from the parsed URL: NO userinfo inside. */
  readonly proxyRules: string;
  readonly credentials: UpdateProxyCredentials | null;
  /** Non-secret cache key (a credential hash, never the credential itself). */
  readonly key: string;
}

interface ProxySchemeMapping {
  readonly scheme: string;
  readonly defaultPort: number;
}

/**
 * `network.proxy` is the SAME string yt-dlp receives (`--proxy`). Both HTTP(S)
 * and SOCKS families are accepted. `socks5h` / `socks` map to Chromium's
 * `socks5`, `socks4a` to `socks4`. Proxy-side DNS resolution is the whole
 * point of the SOCKS path, so no hostname is resolved locally.
 *
 * CHROMIUM LIMITATION (D-266 · external online audit P2: SOCKS5 credentials
 * unsupported by Chromium):
 * Chromium's SOCKS client implements NO username/password authentication
 * (RFC 1929) — net/docs/proxy.md#socks-v5 — and a SOCKS endpoint never
 * triggers the HTTP 407 `login` event where `credentials` would be consumed
 * (see the `login` gate below, HTTP(S) fixed proxies only). A SOCKS URL
 * carrying userinfo would therefore connect WITHOUT the credentials and fail
 * opaquely (proxy-side rejection, no actionable message). `parseUpdateProxy`
 * refuses that combination fail-fast instead of stripping the userinfo and
 * pretending it works. yt-dlp's own `--proxy` path receives the raw string and
 * DOES support SOCKS credentials, so the download chain is unaffected.
 */
const PROXY_SCHEMES: Readonly<Record<string, ProxySchemeMapping>> = {
  'http:': { scheme: 'http', defaultPort: 80 },
  'https:': { scheme: 'https', defaultPort: 443 },
  'socks:': { scheme: 'socks5', defaultPort: 1080 },
  'socks5:': { scheme: 'socks5', defaultPort: 1080 },
  'socks5h:': { scheme: 'socks5', defaultPort: 1080 },
  'socks4:': { scheme: 'socks4', defaultPort: 1080 },
  'socks4a:': { scheme: 'socks4', defaultPort: 1080 },
};

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function decodeCredential(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

const INVALID_PROXY = 'network.proxy 配置非法：需要带协议的代理 URL（http / https / socks4 / socks5），且不得附带路径或查询参数';

/**
 * SOCKS + userinfo is refused, never echoed back: like `INVALID_PROXY`, this
 * message names the PROBLEM, not the configured value (no username/password,
 * no host). Same fail-fast contract as every other unusable `network.proxy`.
 */
const SOCKS_CREDENTIALS_UNSUPPORTED = 'network.proxy 配置非法：SOCKS 代理不支持用户名/密码认证（Chromium 限制），应用与组件更新无法使用该代理；下载不受影响；可改用无凭据 SOCKS 代理或 HTTP(S) 代理';

/**
 * Empty/unset -> `mode: 'system'` (OS proxy, PAC, WPAD and auto-detect all stay
 * available; an empty config is NEVER interpreted as force-DIRECT).
 * Non-empty -> `mode: 'fixed_servers'` with NO `DIRECT` fallback and NO
 * `proxyBypassRules`. A malformed value throws instead of degrading to direct.
 * A proxy endpoint may be 127.0.0.1 / localhost / RFC1918 — it is the
 * user-designated proxy endpoint, not the GitHub target, so no public-address
 * classification is applied to it.
 */
export function parseUpdateProxy(raw: string): UpdateProxyConfig {
  const value = raw.trim();
  if (value === '') {
    return { mode: 'system', proxyRules: '', credentials: null, key: 'system' };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new UpdateProxyConfigError(INVALID_PROXY);
  }
  const mapping = PROXY_SCHEMES[parsed.protocol];
  if (mapping === undefined || parsed.hostname === '') {
    throw new UpdateProxyConfigError(INVALID_PROXY);
  }
  // WHATWG parses http(s) with `pathname === '/'`, but NON-special schemes
  // (socks, socks4, socks5, socks5h) come back with `pathname === ''`. The old
  // check only accepted '/', so every SOCKS proxy written the normal way
  // (`socks5://127.0.0.1:7890`) was rejected as malformed. Both forms are the
  // same "no path" case; a real path / query / fragment is still refused (D-228).
  const hasPath = parsed.pathname !== '' && parsed.pathname !== '/';
  if (hasPath || parsed.search !== '' || parsed.hash !== '') {
    throw new UpdateProxyConfigError(INVALID_PROXY);
  }
  const port = parsed.port === '' ? mapping.defaultPort : Number(parsed.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new UpdateProxyConfigError(INVALID_PROXY);
  }
  const username = decodeCredential(parsed.username);
  const password = decodeCredential(parsed.password);
  const credentials: UpdateProxyCredentials | null = username === '' && password === ''
    ? null
    : { host: normalizeHost(parsed.hostname), port, username, password };
  // external online audit P2 · SOCKS5 credentials unsupported by Chromium:
  // every scheme mapped to socks4/socks5 above is refused when userinfo is
  // present. Stripping the userinfo and continuing would silently change what
  // the user asked for (authenticated -> unauthenticated) and fail opaquely at
  // connect time — there is no 407 `login` event for SOCKS to surface it. The
  // credential-less SOCKS path below stays valid; HTTP(S) credentials keep
  // flowing through the `login` gate.
  if (credentials !== null && (mapping.scheme === 'socks4' || mapping.scheme === 'socks5')) {
    throw new UpdateProxyConfigError(SOCKS_CREDENTIALS_UNSUPPORTED);
  }
  // Rebuilt from parts on purpose: userinfo can NEVER leak into proxyRules.
  const proxyRules = `${mapping.scheme}://${parsed.hostname}:${port}`;
  const key = credentials === null
    ? `fixed:${proxyRules}`
    : `fixed:${proxyRules}:${createHash('sha256')
      .update(`${username}\u0000${password}`, 'utf8').digest('hex').slice(0, 16)}`;
  return { mode: 'fixed_servers', proxyRules, credentials, key };
}
