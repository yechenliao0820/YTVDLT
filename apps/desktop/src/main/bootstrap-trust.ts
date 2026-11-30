/**
 * Bootstrap trust + startup-language helpers (D-137 / D-147 / D-85).
 *
 * Extracted VERBATIM from `bootstrap.ts` (D-314, move-only): the page-trust
 * allowlist, the IPC sender assertion, the page-URL decorators and the startup
 * language / deep-link readers. Nothing here touches Electron —
 * `BrowserWindowLike` is the structural slice the assertion needs — so the whole
 * matrix stays unit-testable without an Electron binary (D-39).
 *
 * `normalizedPathSegments` stays file-private; `readRawLanguage` is exported for
 * the composition root only (NOT re-exported — its surface never existed).
 * `bootstrap.ts` re-exports the six public helpers, so importers that pull them
 * from `bootstrap.js` (the unit tests do) keep working unchanged.
 */

import type { BrowserWindowLike } from './bootstrap.js';
import type { M4Host } from './m4-host.js';
import type { M5Host } from './m5-host.js';

/**
 * D-137 (F-04) — the ONLY definition of "a page we trust with the bridge".
 *
 * D-138 fixes the first version: it compared `origin` to separate local pages
 * from remote ones, but EVERY `file:` URL has the literal origin `null`. So
 * `file:///C:/Users/Public/evil.html` — and even `file:///app/pages/%2e%2e/
 * %2e%2e/evil.html` — looked exactly like the packaged page. The rule is now a
 * normalised PATH allowlist under the application root:
 *
 *   - same scheme and host;
 *   - the candidate path is decoded, `.`/`..` are resolved, and the result must
 *     stay INSIDE the root derived from `pageUrl` (`<dist>/pages/queue/
 *     index.html` -> `<dist>/pages/`), compared case-insensitively because
 *     Windows is;
 *   - `file:` and the packaged app scheme both work; http(s) never does.
 *
 * `webContents.loadURL()` does not emit `will-navigate`, so this check cannot
 * interfere with the menu's own page switches.
 *
 * NOT covered: symlinks and NTFS 8.3 short names cannot be resolved without
 * touching the filesystem, which this module deliberately does not do. The
 * install directory is not user-writable, so an untrusted page cannot create
 * such an alias inside the trusted root.
 */
export function isTrustedLocalPage(candidate: string, pageUrl: string): boolean {
  try {
    const actual = new URL(candidate);
    const expected = new URL(pageUrl);
    if (actual.protocol !== expected.protocol) return false;
    if (/^https?:$/.test(actual.protocol)) return false;
    if (actual.host !== expected.host) return false;

    const actualSegments = normalizedPathSegments(actual.pathname);
    if (actualSegments === null) return false;

    if (actual.protocol === 'file:') {
      // The page lives at <root>/pages/<page>/index.html; trust the `pages`
      // directory, so every shipped page passes and nothing else does.
      const rootSegments = normalizedPathSegments(new URL('../', expected).pathname);
      if (rootSegments === null || rootSegments.length === 0) return false;
      if (actualSegments.length <= rootSegments.length) return false;
      if (!rootSegments.every((segment, index) => actualSegments[index] === segment)) return false;
      // A page, not an arbitrary asset: `index.html.bak` and `evil.js` inside
      // the root are not navigable application pages.
      return /\.html?$/.test(actualSegments[actualSegments.length - 1] as string);
    }

    // Packaged custom scheme (`app://queue`): same host is the same app.
    return true;
  } catch {
    return false;
  }
}

/**
 * Decode and normalise a URL path into lowercase segments. `..` is resolved
 * HERE, not left to the URL parser — `new URL('file:///a/%2e%2e/b')` keeps the
 * encoded dots in `pathname`, so a parser-only check misses that traversal.
 * Returns null when the path escapes above its own root or decodes to garbage.
 */
function normalizedPathSegments(pathname: string): string[] | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\u0000')) return null;
  const segments: string[] = [];
  for (const part of decoded.replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(part.toLowerCase());
  }
  return segments;
}

/** The slice of Electron's `IpcMainInvokeEvent` this boundary needs. */
export interface IpcInvokeEventLike {
  readonly sender?: unknown;
  readonly senderFrame?: {
    readonly url?: string;
    /** `null` on the main frame; a non-null parent means a subframe. */
    readonly parent?: unknown;
  } | null;
}

/**
 * Reject an invocation that did not come from the application window's MAIN
 * frame on a trusted local page. Throwing is deliberate: every renderer call
 * already treats a rejected promise as a failure, and there is no channel whose
 * "denied" reply shape could be invented here without lying about its type.
 *
 * Pure apart from the injected window reference, so both the allowed and the
 * refused paths are unit-testable without an Electron binary (D-39).
 */
export function assertTrustedIpcSender(
  event: unknown,
  window: BrowserWindowLike | null,
  pageUrl: string,
): void {
  const invocation = (event === null || typeof event !== 'object')
    ? null : event as IpcInvokeEventLike;
  if (invocation === null) throw new Error('[ipc] rejected: no invocation context');
  if (window !== null) {
    if (invocation.sender === undefined || invocation.sender !== window.webContents) {
      throw new Error('[ipc] rejected: sender is not the application window');
    }
  }
  const frame = invocation.senderFrame;
  if (frame === undefined || frame === null) {
    throw new Error('[ipc] rejected: no sender frame');
  }
  if (frame.parent !== null && frame.parent !== undefined) {
    throw new Error('[ipc] rejected: subframe invocation');
  }
  if (!isTrustedLocalPage(frame.url ?? '', pageUrl)) {
    throw new Error('[ipc] rejected: untrusted page');
  }
}

/** `?prefill=` is how the renderer learns about `--url` before its JS runs. */
export function pageUrlWithPrefill(pageUrl: string, url: string | null): string {
  if (url === null) return pageUrl;
  const separator = pageUrl.includes('?') ? '&' : '?';
  return `${pageUrl}${separator}prefill=${encodeURIComponent(url)}`;
}

/**
 * D-85: the persisted language must survive a restart. The renderer reads
 * `?lang=en` (i18n.js), so the main process pins it onto the page URL at load
 * time. Chinese is the shipped default and needs no query parameter — this also
 * keeps every existing URL assertion byte-identical.
 */
export function withLocale(pageUrl: string, locale: 'zh-CN' | 'en'): string {
  if (locale !== 'en' || /[?&]lang=/.test(pageUrl)) return pageUrl;
  const separator = pageUrl.includes('?') ? '&' : '?';
  return `${pageUrl}${separator}lang=en`;
}

/**
 * D-147: the FIRST launch must follow the OS language, and the result must be
 * persisted immediately (see the wiring in `bootstrap`). Pure, so the whole
 * matrix is unit-testable without an Electron binary (D-39).
 *
 * `configured` is the stored `general.language`; `systemLocale` is
 * `app.getLocale()`. A concrete configured value always wins — `''` is the
 * factory sentinel "not determined yet" (defaults.ts), and any other
 * unrecognized string is probed the same way so a hand-edited value cannot
 * brick the choice. Every locale that lowercases to a `zh` prefix — zh-CN,
 * zh-TW, zh-HK, zh-Hans, zh_Hant — counts as Chinese; everything else (no OS
 * locale included) resolves to English, the only other shipped UI language.
 */
export function resolveStartupLanguage(configured: string, systemLocale: string): 'zh-CN' | 'en' {
  if (configured === 'en') return 'en';
  if (configured === 'zh-CN') return 'zh-CN';
  return systemLocale.trim().toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

/**
 * D-147: the raw, UNNORMALIZED `general.language`. `readAppearance`
 * (m5-channels.ts) maps the `''` sentinel to `'zh-CN'`, so the
 * not-yet-determined state is only observable through the config port itself
 * (`host.m4.task.config`). Returns `'zh-CN'` — the pre-D-147 fallback — when
 * the port is unreachable (unit-test fakes without `m4`) or the stored value
 * is not a string, so those hosts keep the plain D-85 behaviour instead of
 * triggering a detection write.
 */
export function readRawLanguage(host: M5Host): string {
  const config = (host as { m4?: M4Host }).m4?.task?.config;
  if (config === undefined) return 'zh-CN';
  try {
    const value: unknown = config.get('general', 'language');
    return typeof value === 'string' ? value : 'zh-CN';
  } catch {
    return 'zh-CN';
  }
}

export function deepLinkFromArgv(argv: readonly string[]): string | null {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index]);
    if (arg.startsWith('--url=')) {
      const value = arg.slice('--url='.length);
      return /^https?:\/\//i.test(value) ? value : null;
    }
    if (arg === '--url') {
      const next = argv[index + 1];
      if (next === undefined) return null;
      const value = String(next);
      return /^https?:\/\//i.test(value) ? value : null;
    }
  }
  return null;
}
