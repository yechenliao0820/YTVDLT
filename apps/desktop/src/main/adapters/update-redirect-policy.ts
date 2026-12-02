/**
 * Update redirect policy — extracted verbatim from
 * electron-update-network.ts (D-317 · S6). SYNCHRONOUS by contract:
 * Electron calls followRedirect() inside its redirect event handler.
 */

/* -------------------------------------------------------------------------- */
/* Redirect policy — pure, synchronous (Electron requires a SYNC decision)     */
/* -------------------------------------------------------------------------- */

export interface RedirectHopContext {
  readonly current: string;
  readonly location: string;
  readonly initialProtocol: string;
  readonly policy: (rawUrl: string) => boolean;
  readonly maxRedirects: number;
  /** Number of redirects already followed (0 = the first Location). */
  readonly hop: number;
  readonly visited: ReadonlySet<string>;
}

export type RedirectHopDecision =
  | { readonly ok: true; readonly next: string }
  | { readonly ok: false; readonly reason: string };

/** WHATWG normalisation of a Location header (absolute or relative). */
export function resolveRedirectTarget(current: string, location: string): string | null {
  if (location.trim() === '') return null;
  try { return new URL(location, current).toString(); } catch { return null; }
}

/**
 * Every check here is SYNCHRONOUS and pure. `followRedirect()` must be called
 * inside the `redirect` event handler, so there is deliberately NO await, NO
 * DNS lookup and no address pinning on this channel. The URL policy (GitHub
 * allowlist / same-host mirror rule) is the trust boundary.
 */
export function evaluateRedirectHop(ctx: RedirectHopContext): RedirectHopDecision {
  if (ctx.hop >= ctx.maxRedirects) return { ok: false, reason: 'too many redirects' };
  const next = resolveRedirectTarget(ctx.current, ctx.location);
  if (next === null) return { ok: false, reason: 'invalid redirect Location' };
  let target: URL;
  try {
    target = new URL(next);
  } catch {
    return { ok: false, reason: 'invalid redirect Location' };
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    return { ok: false, reason: 'unsupported redirect scheme' };
  }
  if (ctx.initialProtocol === 'https:' && target.protocol !== 'https:') {
    return { ok: false, reason: 'HTTPS downgrade refused' };
  }
  if (!ctx.policy(next)) return { ok: false, reason: 'URL policy rejected the redirect' };
  if (ctx.visited.has(next)) return { ok: false, reason: 'redirect loop detected' };
  return { ok: true, next };
}
