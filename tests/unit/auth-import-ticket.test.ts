/**
 * D-342 · A1 导入票据：TTL、单次消费、绑定发起导入的 webContents、数量上限。
 */
import { describe, expect, it } from 'vitest';
import { AUTH_LIMITS } from '../../apps/desktop/src/main/auth/auth-constants.js';
import { createImportTicketStore } from '../../apps/desktop/src/main/auth/import-ticket.js';

const T0 = 1_000_000;
const stats = { parsed: 1, expiredDropped: 0, session: 0, httpOnly: 0, secure: 0 };
const cookie = {
  domain: 'example.com',
  hostOnly: true,
  path: '/',
  secure: false,
  expiration: 0,
  name: 'a',
  value: 'b',
  httpOnly: false,
  raw: 'example.com\tFALSE\t/\tFALSE\t0\ta\tb',
};

function ids(): () => string {
  let n = 0;
  return () => {
    n += 1;
    return `0000000${n}-2222-3333-4444-555555555555`.slice(0, 36);
  };
}

describe('auth import ticket', () => {
  it('issues and consumes once', () => {
    const store = createImportTicketStore({ newId: ids() });
    const issued = store.issue(7, T0, { cookies: [cookie], domains: ['example.com'], stats });
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    expect(issued.value.expiresAt).toBe(T0 + AUTH_LIMITS.importTicketTtlMs);

    const first = store.consume(issued.value.importId, 7, T0 + 1);
    expect(first.ok).toBe(true);
    // 单次消费：第二次必然失败。
    expect(store.consume(issued.value.importId, 7, T0 + 2)).toEqual({
      ok: false, code: 'AUTH_TICKET_INVALID',
    });
  });

  it('refuses a ticket issued to another webContents — and keeps it alive', () => {
    const store = createImportTicketStore({ newId: ids() });
    const issued = store.issue(7, T0, { cookies: [cookie], domains: ['example.com'], stats });
    if (!issued.ok) throw new Error('issue failed');
    expect(store.consume(issued.value.importId, 9, T0 + 1)).toEqual({
      ok: false, code: 'AUTH_TICKET_SENDER_MISMATCH',
    });
    // 别人的票据没有被这次拒绝销毁，原主人仍可消费。
    expect(store.consume(issued.value.importId, 7, T0 + 2).ok).toBe(true);
  });

  it('expires after the TTL and consumes the ticket', () => {
    const store = createImportTicketStore({ newId: ids() });
    const issued = store.issue(7, T0, { cookies: [cookie], domains: ['example.com'], stats });
    if (!issued.ok) throw new Error('issue failed');
    const late = T0 + AUTH_LIMITS.importTicketTtlMs;
    expect(store.consume(issued.value.importId, 7, late)).toEqual({
      ok: false, code: 'AUTH_TICKET_EXPIRED',
    });
    expect(store.size()).toBe(0);
  });

  it('sweeps expired tickets', () => {
    const store = createImportTicketStore({ newId: ids() });
    store.issue(7, T0, { cookies: [cookie], domains: ['example.com'], stats });
    store.issue(7, T0, { cookies: [cookie], domains: ['example.com'], stats });
    expect(store.size()).toBe(2);
    expect(store.sweep(T0 + AUTH_LIMITS.importTicketTtlMs + 1)).toBe(2);
    expect(store.size()).toBe(0);
  });

  it('evicts the oldest ticket at the cap', () => {
    const store = createImportTicketStore({ newId: ids() });
    for (let index = 0; index < AUTH_LIMITS.maxLiveTickets + 1; index += 1) {
      store.issue(7, T0, { cookies: [cookie], domains: ['example.com'], stats });
    }
    expect(store.size()).toBe(AUTH_LIMITS.maxLiveTickets);
  });

  it('refuses to mint a ticket when the id generator returns a non-UUID', () => {
    const store = createImportTicketStore({ newId: () => 'predictable' });
    expect(store.issue(7, T0, { cookies: [cookie], domains: ['example.com'], stats })).toEqual({
      ok: false, code: 'AUTH_TICKET_INVALID',
    });
  });
});
