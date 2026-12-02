/**
 * Address-classification pure functions — extracted verbatim from
 * http-policy.ts (D-317 · S8).
 *
 * No IO, no state, no node:* imports: hostname literals, IPv4/IPv6 parsing and
 * the D-152 IPv6 allowlist (2000::/3 minus the IANA special-purpose carve-outs).
 * Keeping them in their own module makes the classify rules unit-testable
 * without constructing a policy or a socket.
 */

/** Trim/lower-case, strip URL brackets and a trailing root dot — the shared
 * host normalisation for the literal classifiers below (D-152). */
function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

/**
 * Is this hostname a loopback / link-local / private / non-routable literal?
 *
 * Covers the numeric spellings browsers and resolvers also accept (decimal
 * `2130706433`, hex `0x7f000001`) because a string check for "127.0.0.1" alone
 * is trivially bypassed. Pure, so it is unit-testable.
 *
 * D-138 fixes two defects in the first version:
 *   1. `startsWith('fc')` / `'fd'` was applied to the WHOLE hostname, so public
 *      domains such as `fcdn.example.com` were rejected (cover images lost);
 *   2. IPv4-mapped IPv6 was matched only in dotted form, while `new URL()`
 *      normalises `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]` — the pattern never
 *      fired, so the literal private-address guard was bypassed.
 * The fix classifies the input FIRST (IPv4 literal / IPv6 literal / domain) and
 * only then applies address-range rules.
 *
 * D-152: for IPv6 literals the answer is now the exact complement of the
 * `isPublicIpv6` allowlist below, so EVERY IANA special-purpose range
 * (multicast, discard-only, documentation, Teredo, 6to4, ORCHID) is rejected —
 * not just the blocks that used to be hand-listed.
 */
export function isPrivateHost(host: string): boolean {
  const raw = normalizeHost(host);
  if (raw === '') return true;

  const ipv4 = parseIpv4(raw);
  if (ipv4 !== null) return isPrivateIpv4(ipv4);

  // Decimal / hex spellings of an IPv4 address. Rejecting them outright is
  // deliberate: resolving what they mean is the ambiguity an attacker wants.
  if (/^[0-9]+$/.test(raw) || /^0x[0-9a-f]+$/.test(raw)) return true;

  if (raw.includes(':')) {
    const groups = parseIpv6(raw);
    // An IPv6 literal we cannot parse is treated as private: fail closed.
    if (groups === null) return true;
    return isPrivateIpv6(groups);
  }

  // Not an address literal: only the reserved local names are private. A public
  // domain that merely STARTS with "fc" / "fd" is NOT.
  return raw === 'localhost' || raw.endsWith('.localhost')
    || raw.endsWith('.local') || raw.endsWith('.internal');
}

type Ipv4 = readonly [number, number, number, number];

function parseIpv4(raw: string): Ipv4 | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (match === null) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => !Number.isInteger(part) || part > 255)) return null;
  return [parts[0] as number, parts[1] as number, parts[2] as number, parts[3] as number];
}

/** RFC 1918 / loopback / link-local / CGNAT / TEST-NET / multicast / reserved. */
function isPrivateIpv4(parts: Ipv4): boolean {
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && b === 51) return true;
  if (a === 203 && b === 0) return true;
  return false;
}

/**
 * Parse an IPv6 literal into eight 16-bit groups. Accepts `::` compression and
 * an embedded dotted-quad tail. Returns null on anything malformed.
 */
function parseIpv6(raw: string): number[] | null {
  const halves = raw.split('::');
  if (halves.length > 2) return null;
  const head = parseIpv6Groups(halves[0] ?? '');
  if (head === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = parseIpv6Groups(halves[1] ?? '');
  if (tail === null) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function parseIpv6Groups(text: string): number[] | null {
  if (text === '') return [];
  const groups: number[] = [];
  for (const part of text.split(':')) {
    if (part === '') return null;
    if (part.includes('.')) {
      const embedded = parseIpv4(part);
      if (embedded === null) return null;
      groups.push((embedded[0] << 8) | embedded[1], (embedded[2] << 8) | embedded[3]);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

/**
 * D-152 — the IPv6 PUBLIC classifier, written as an allowlist. The previous
 * negation style ("private list → else public") silently treated every range
 * it did not know as routable internet, so IANA special-purpose blocks inside
 * the global-unicast space kept slipping through (documentation, Teredo,
 * 6to4, ORCHID). The allowlist closes that whole class of hole: an IPv6
 * address is public ONLY when
 *   1. it is IPv4-mapped (::ffff:0:0/96) — then the embedded IPv4 address
 *      decides (a mapped PUBLIC address stays public, D-138); or
 *   2. it lives in the global-unicast block 2000::/3 (RFC 4291) AND is not
 *      one of the IANA IPv6 Special-Purpose Address Registry ranges carved
 *      out of that block (checked below).
 * Everything else — ::, ::1, fc00::/7 (ULA), fe80::/10 (link-local),
 * ff00::/8 (multicast), 100::/64 (discard-only), 64:ff9b::/96 (NAT64),
 * fec0::/10 (deprecated site-local) and all unallocated space — fails closed
 * by construction. Pure, so it is unit-testable.
 */
function isPublicIpv6(groups: readonly number[]): boolean {
  if (groups.length !== 8) return false;
  // ::ffff:0:0/96 — IPv4-mapped (IANA special-purpose, RFC 4291). The socket
  // is really IPv4 to the low 32 bits, so unwrap and reuse the unchanged IPv4
  // rules. `new URL()` normalises [::ffff:127.0.0.1] to [::ffff:7f00:1], so
  // the HEX form is the one that actually arrives here.
  if (groups[5] === 0xffff && groups.slice(0, 5).every((g) => g === 0)) {
    const high = groups[6] as number;
    const low = groups[7] as number;
    return !isPrivateIpv4([
      (high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff,
    ]);
  }
  const first = groups[0] as number;
  const second = groups[1] as number;
  // Global unicast 2000::/3 (RFC 4291): the first three bits must be 001.
  // Everything else lands here fail-closed, including the IANA special-purpose
  // entries outside the block (::, ::1, fc00::/7, fe80::/10, ff00::/8,
  // 100::/64, 64:ff9b::/96, …).
  if ((first & 0xe000) !== 0x2000) return false;
  // IANA IPv6 Special-Purpose Address Registry entries INSIDE 2000::/3:
  if (first === 0x2001 && second === 0x0000) return false;            // 2001::/32 Teredo (RFC 4380)
  if (first === 0x2001 && second === 0x0db8) return false;            // 2001:db8::/32 documentation (RFC 3849)
  if (first === 0x2001 && (second & 0xfff0) === 0x0010) return false; // 2001:10::/28 ORCHID (RFC 4843)
  if (first === 0x2001 && (second & 0xfff0) === 0x0020) return false; // 2001:20::/28 ORCHIDv2 (RFC 7343)
  if (first === 0x2002) return false;                                 // 2002::/16 6to4 (RFC 7526, relays withdrawn)
  if (first === 0x3fff && (second & 0xf000) === 0x0000) return false; // 3fff::/20 documentation (RFC 9637)
  return true;
}

/** D-152: the private-side IPv6 answer is the exact allowlist complement. */
function isPrivateIpv6(groups: readonly number[]): boolean {
  return !isPublicIpv6(groups);
}

/**
 * Policy for remote cover images: an https URL whose host is not a private /
 * loopback literal. Thumbnail URLs come from engine metadata, never from the
 * renderer, but they are still untrusted input.
 */
export function isPublicHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:'
      && parsed.username === '' && parsed.password === ''
      && !isPrivateHost(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * D-143: address-side twin of a URL host policy. D-152 turns the IPv6 answer
 * into an allowlist: a RESOLVED address is public only when it is an IPv6
 * literal inside 2000::/3 that misses every IANA special-purpose carve-out
 * (`isPublicIpv6`), or an IPv4 literal that the unchanged IPv4 rules call
 * public. Empty or unparseable input fails closed. A stray hostname (never
 * produced by the D-143 resolver, but defensive) keeps the old `!isPrivateHost`
 * answer so normal fc/fd-prefixed domains are not misjudged here — pitfall 28.
 */
export function isPublicResolvedAddress(address: string): boolean {
  const raw = normalizeHost(address);
  if (raw === '') return false;
  if (raw.includes(':')) {
    const groups = parseIpv6(raw);
    // An IPv6 literal we cannot parse is not public: fail closed.
    if (groups === null) return false;
    return isPublicIpv6(groups);
  }
  // IPv4 literals (and stray names): the negation rules are unchanged.
  return !isPrivateHost(raw);
}
