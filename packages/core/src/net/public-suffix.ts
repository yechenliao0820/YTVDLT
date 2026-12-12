/**
 * Public Suffix List — the one question the credential layer needs answered:
 * "is this domain a public suffix?" (D-349)
 *
 * Why this exists: `domainAuthorizesHost()` used to reject only SINGLE-label
 * domains, so `co.uk`, `com.cn` or `github.io` — public suffixes with two or
 * more labels — still authorized every host beneath them. A cookie file is
 * user-supplied input (manual import), so nothing guarantees the browser already
 * rejected such a cookie for us: a file carrying `.co.uk` would have made one
 * profile cover two unrelated registrable domains (`one.co.uk` and `two.co.uk`),
 * which is exactly the cross-site leak the whole feature exists to prevent.
 *
 * The data is a generated snapshot (`public-suffix.json`, MPL-2.0, see its
 * `$comment`); regenerate it with `node scripts/update-public-suffix.mjs`.
 * Zero runtime dependencies, works offline, and no `node:*` import — the bundler
 * inlines the JSON, so a packaged build carries the list like any other data.
 *
 * Algorithm (the list's own, `https://publicsuffix.org/list/`):
 *   - an exact rule matches the domain itself;
 *   - a wildcard `*.foo` makes every `<x>.foo` a suffix;
 *   - an exception `!bar.foo` takes that one name back out.
 * Case and a trailing root dot are normalized here so callers can pass whatever
 * the parser produced.
 */
import snapshot from './public-suffix.json' with { type: 'json' };

const SUFFIXES: ReadonlySet<string> = new Set(snapshot.suffixes);
const WILDCARDS: ReadonlySet<string> = new Set(snapshot.wildcards);
const EXCEPTIONS: ReadonlySet<string> = new Set(snapshot.exceptions);

/** `one.co.uk` → `co.uk`; `co.uk` → `uk`; `localhost` → `null`. */
function parentOf(domain: string): string | null {
  const dot = domain.indexOf('.');
  return dot < 0 ? null : domain.slice(dot + 1);
}

/**
 * Is `domain` a public suffix (a name under which unrelated parties register)?
 *
 * `com`, `co.uk`, `com.cn` and `github.io` are all `true`; `example.com`,
 * `www.example.co.uk` and `localhost` are `false`. The root (`.`) is not a domain
 * and returns `false` — the caller's own empty-string checks handle it.
 */
export function isPublicSuffix(domain: string): boolean {
  let name = domain.trim().toLowerCase();
  if (name.endsWith('.')) name = name.slice(0, -1);
  if (name === '') return false;

  // An exception takes precedence over every other rule.
  if (EXCEPTIONS.has(name)) return false;
  if (SUFFIXES.has(name)) return true;

  // `*.foo` makes `<x>.foo` a suffix, so the PARENT of `name` is what to look up.
  const parent = parentOf(name);
  return parent !== null && WILDCARDS.has(parent);
}

/** Provenance, for `docs/DECISIONS.md` and the licence notice. */
export const PUBLIC_SUFFIX_SNAPSHOT = Object.freeze({
  source: snapshot.source,
  license: snapshot.license,
  fetchedAt: snapshot.fetchedAt,
  rules: SUFFIXES.size + WILDCARDS.size + EXCEPTIONS.size,
});
