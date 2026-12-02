/**
 * D-317 · S8: the address-classification rules that used to live inside
 * http-policy.ts. Pure functions, so they are pinned directly here — no policy,
 * no socket, no fake Electron.
 *
 * The security contract is fail-closed: empty input, malformed IPv6 and every
 * IANA special-purpose range outside the 2000::/3 allowlist are NOT public.
 */
import { describe, expect, it } from 'vitest';
import {
  isPrivateHost, isPublicHttpsUrl, isPublicResolvedAddress,
} from '../../apps/desktop/src/main/adapters/http-address-classify.js';

describe('isPrivateHost · literal classification', () => {
  it('rejects RFC1918 / loopback / link-local / CGNAT / TEST-NET IPv4', () => {
    for (const host of [
      '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1',
      '127.0.0.1', '169.254.1.1', '100.64.0.1', '100.127.255.255',
      '192.0.2.1', '198.18.0.1', '198.51.100.1', '203.0.113.1', '0.0.0.0',
    ]) {
      expect(isPrivateHost(host)).toBe(true);
    }
  });

  it('keeps public IPv4 and fc/fd-prefixed domains public (D-138)', () => {
    for (const host of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '100.63.0.1', 'fcdn.example.com', 'fd-example.com']) {
      expect(isPrivateHost(host)).toBe(false);
    }
  });

  it('rejects numeric spellings of loopback and reserved local names', () => {
    expect(isPrivateHost('2130706433')).toBe(true);
    expect(isPrivateHost('0x7f000001')).toBe(true);
    expect(isPrivateHost('localhost')).toBe(true);
    expect(isPrivateHost('app.localhost')).toBe(true);
    expect(isPrivateHost('printer.local')).toBe(true);
  });

  it('fails closed on empty or unparseable IPv6 literals', () => {
    expect(isPrivateHost('')).toBe(true);
    expect(isPrivateHost('2001:db8:::1')).toBe(true);
    expect(isPrivateHost('[::1]')).toBe(true);
  });
});

describe('isPublicResolvedAddress · IPv6 allowlist (D-152)', () => {
  it('accepts only global-unicast addresses inside 2000::/3', () => {
    expect(isPublicResolvedAddress('2606:4700::1111')).toBe(true);
    expect(isPublicResolvedAddress('2a00:1450:4001:81b::200e')).toBe(true);
    expect(isPublicResolvedAddress('2001:4860:4860::8888')).toBe(true);
  });

  it('rejects the IANA special-purpose carve-outs inside 2000::/3', () => {
    for (const address of [
      '2001::1',          // Teredo
      '2001:db8::1',      // documentation
      '2001:10::1',       // ORCHID
      '2001:20::1',       // ORCHIDv2
      '2002::1',          // 6to4
      '3fff::1',          // documentation (RFC 9637)
    ]) {
      expect(isPublicResolvedAddress(address)).toBe(false);
    }
  });

  it('rejects everything outside 2000::/3 and keeps IPv4-mapped semantics', () => {
    for (const address of ['::', '::1', 'fc00::1', 'fe80::1', 'ff02::1', '100::1', '64:ff9b::1']) {
      expect(isPublicResolvedAddress(address)).toBe(false);
    }
    expect(isPublicResolvedAddress('::ffff:7f00:1')).toBe(false);
    expect(isPublicResolvedAddress('::ffff:8.8.8.8')).toBe(true);
  });

  it('fails closed on empty and malformed input', () => {
    expect(isPublicResolvedAddress('')).toBe(false);
    expect(isPublicResolvedAddress('9999:::1')).toBe(false);
  });
});

describe('isPublicHttpsUrl · URL-level gate', () => {
  it('accepts a plain https URL on a public host', () => {
    expect(isPublicHttpsUrl('https://example.com/cover.jpg')).toBe(true);
  });

  it('rejects http, credentials, private literals and garbage', () => {
    expect(isPublicHttpsUrl('http://example.com/cover.jpg')).toBe(false);
    expect(isPublicHttpsUrl('https://user:pass@example.com/cover.jpg')).toBe(false);
    expect(isPublicHttpsUrl('https://127.0.0.1/cover.jpg')).toBe(false);
    expect(isPublicHttpsUrl('not a url')).toBe(false);
  });
});
