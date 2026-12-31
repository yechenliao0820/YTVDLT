/**
 * D-327 · download-control IPC (A-D327).
 *
 * The panel's two channels exist because the `network` domain is NOT readable
 * through `CONFIG_GET` (it holds `proxy` / `cookiesFile`, D-168). The tests
 * below therefore assert the security-shaped properties, not just the happy
 * path:
 *   - GET answers exactly six fields and can never smuggle a network key;
 *   - GET's `concurrency` is the RUNNING queue limit, not the config mirror;
 *   - SET validates every key BEFORE the first write (one bad field = no write);
 *   - SET's concurrency half goes through `queueControl.set` and reports the
 *     clamped value back; a build without a queue degrades explicitly.
 */
import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '@ytvdlt/shared';
import { CommandTemplateStore, ConfigStore, toRateLimit } from '@ytvdlt/core';
import type { ConfigDomainName, IConfigStore, TaskDetailAction, TaskDetailResult } from '@ytvdlt/core';
import {
  createM5Handlers, type M5ChannelDeps, type SystemAppearancePort,
} from '../../apps/desktop/src/main/m5-channels.js';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';

const appearance: SystemAppearancePort = {
  prefersDark: () => false,
  prefersReducedMotion: () => false,
  accent: () => '#0f6b64',
};

interface WriteRecord { readonly domain: string; readonly patch: Record<string, unknown> }

interface Harness {
  handlers: Map<string, (payload: unknown) => Promise<unknown>>;
  config: IConfigStore;
  writes: WriteRecord[];
  appliedSlots: number[];
  call: (channel: string, payload?: unknown) => Promise<any>;
}

/**
 * Real ConfigStore + a recording wrapper, so "nothing was written" is provable
 * at the `setDomain` boundary (the same boundary the handlers must use).
 */
async function harness(options: {
  queueControl?: { get(): number; set(n: number): number };
  /** D-380: forward `setDomains` so the atomic path is exercised too. */
  atomic?: boolean;
  /** D-380: flip on after load to make every subsequent config write fail. */
  failWrites?: () => boolean;
} = {}): Promise<Harness> {
  const ports = createInMemoryPorts();
  const fs = {
    ...ports.ports.fs,
    async writeTextAtomic(path: string, text: string): Promise<void> {
      if (options.failWrites?.() === true) throw new Error('disk full');
      return ports.ports.fs.writeTextAtomic(path, text);
    },
  };
  const inner = new ConfigStore({ ports: { ...ports.ports, fs } });
  await inner.load();
  const templates = new CommandTemplateStore({ ports: ports.ports });
  await templates.init();

  const writes: WriteRecord[] = [];
  const appliedSlots: number[] = [];
  const config: IConfigStore = {
    get schemaVersion(): number { return inner.schemaVersion; },
    get<T>(domain: ConfigDomainName, key: string): T { return inner.get<T>(domain, key); },
    set<T>(domain: ConfigDomainName, key: string, value: T): Promise<void> {
      return inner.set(domain, key, value);
    },
    getDomain(domain: ConfigDomainName): Readonly<Record<string, unknown>> {
      return inner.getDomain(domain);
    },
    async setDomain(domain: ConfigDomainName, patch: Record<string, unknown>): Promise<void> {
      writes.push({ domain, patch: { ...patch } });
      await inner.setDomain(domain, patch);
    },
    ...(options.atomic === true ? {
      async setDomains(
        patches: Readonly<Partial<Record<ConfigDomainName, Record<string, unknown>>>>,
      ): Promise<void> {
        writes.push({ domain: '*', patch: patches as Record<string, unknown> });
        await inner.setDomains(patches);
      },
    } : {}),
    export(): Promise<string> { return inner.export(); },
    import(json: string): Promise<void> { return inner.import(json); },
  };

  const deps: M5ChannelDeps = {
    queue: { list: () => [], get: () => undefined },
    taskDetail: {
      async perform(taskId: string, action: TaskDetailAction): Promise<TaskDetailResult> {
        return { action, ok: true, code: 'OK', message: taskId };
      },
    },
    templates,
    config,
    systemAppearance: appearance,
    ...(options.queueControl === undefined ? {} : {
      queueControl: {
        get: () => options.queueControl!.get(),
        set: (value: number) => {
          const clamped = options.queueControl!.set(value);
          appliedSlots.push(clamped);
          return clamped;
        },
      },
    }),
  };
  const handlers = createM5Handlers(deps);
  return {
    handlers,
    config,
    writes,
    appliedSlots,
    call: (channel, payload) => {
      const handler = handlers.get(channel);
      if (handler === undefined) throw new Error(`unhandled ${channel}`);
      return handler(payload ?? {});
    },
  };
}

const get = (h: Harness) => h.call(IPC_CHANNELS.DOWNLOAD_CONTROL_GET, {});
const set = (h: Harness, payload: Record<string, unknown>) =>
  h.call(IPC_CHANNELS.DOWNLOAD_CONTROL_SET, payload);

describe('D-327 · DOWNLOAD_CONTROL_GET is a narrow DTO', () => {
  it('answers exactly the six documented fields — never the network domain', async () => {
    const h = await harness({ queueControl: { get: () => 5, set: (n) => n } });
    // A credential-shaped proxy in the same domain must not ride along.
    await h.config.setDomain('network', { proxy: 'http://user:s3cret@127.0.0.1:7890' });
    const dto = await get(h);
    expect(Object.keys(dto).sort()).toEqual([
      'aria2cConfigured', 'concurrency', 'concurrentFragments', 'ipv4Only', 'limits', 'maxRateKBps',
    ]);
    const text = JSON.stringify(dto);
    for (const forbidden of ['proxy', 'cookiesFile', 'userAgent', 's3cret']) {
      expect(text).not.toContain(forbidden);
    }
    expect(dto.limits).toEqual({
      maxRate: [0, 1_000_000], concurrency: [1, 8], fragments: [1, 8],
    });
  });

  it('reads the RUNNING queue limit, not the general.concurrency mirror', async () => {
    const h = await harness({ queueControl: { get: () => 2, set: (n) => n } });
    await h.config.setDomain('general', { concurrency: 6 });
    expect((await get(h)).concurrency).toBe(2);
  });

  it('falls back to the config mirror when the build ships no queue', async () => {
    const h = await harness();
    await h.config.setDomain('general', { concurrency: 7 });
    expect((await get(h)).concurrency).toBe(7);
    expect((await get(h)).aria2cConfigured).toBe(false);
  });

  it('reports aria2cConfigured once a path is configured (fragment field is ignored)', async () => {
    const h = await harness();
    await h.config.setDomain('network', { aria2cPath: 'C:/tools/aria2c.exe' });
    expect((await get(h)).aria2cConfigured).toBe(true);
  });
});

describe('D-327 · DOWNLOAD_CONTROL_SET validation', () => {
  it('accepts the full documented payload and writes ONE network patch', async () => {
    let limit = 3;
    const h = await harness({
      queueControl: { get: () => limit, set: (n) => { limit = Math.min(8, Math.max(1, n)); return limit; } },
    });
    const result = await set(h, {
      maxRate: 500, concurrency: 5, concurrentFragments: 4, ipv4Only: true,
    });
    expect(result.ok).toBe(true);
    expect(result.concurrencyApplied).toBe(true);
    expect(result.applied).toMatchObject({
      maxRateKBps: 500, concurrency: 5, concurrentFragments: 4, ipv4Only: true,
    });
    const network = h.writes.filter((write) => write.domain === 'network');
    expect(network).toHaveLength(1);
    expect(network[0].patch).toEqual({ maxRate: 500, concurrentFragments: 4, ipv4Only: true });
    expect(h.config.get('general', 'concurrency')).toBe(5);
    expect(h.appliedSlots).toEqual([5]);
    // The engine's own KB/s → `-r` bridge (D-165) sees the stored value: this is
    // the seam the manual acceptance step checks on a packaged build.
    expect(toRateLimit(h.config.get('network', 'maxRate'))).toBe('500K');
  });

  it('maxRate: 0 and 1,000,000 are the inclusive ends; trunc applies to decimals', async () => {
    const h = await harness();
    expect((await set(h, { maxRate: 0 })).applied.maxRateKBps).toBe(0);
    expect((await set(h, { maxRate: 1_000_000 })).applied.maxRateKBps).toBe(1_000_000);
    expect((await set(h, { maxRate: 499.9 })).applied.maxRateKBps).toBe(499);
  });

  it('maxRate rejects -1, 1e7, strings, null, NaN and Infinity', async () => {
    const h = await harness();
    for (const bad of [-1, 1_000_001, 1e7, '500', null, Number.NaN, Number.POSITIVE_INFINITY, true]) {
      await expect(set(h, { maxRate: bad })).rejects.toThrow(/maxRate/);
    }
    expect(h.writes).toHaveLength(0);
  });

  it('concurrency / concurrentFragments only take integers 1..8', async () => {
    const h = await harness();
    for (const field of ['concurrency', 'concurrentFragments'] as const) {
      for (const bad of [0, 9, -1, 3.5, '3', null, Number.NaN]) {
        await expect(set(h, { [field]: bad })).rejects.toThrow(new RegExp(field));
      }
      expect((await set(h, { [field]: 1 })).ok).toBe(true);
      expect((await set(h, { [field]: 8 })).ok).toBe(true);
    }
    expect((await get(h)).concurrentFragments).toBe(8);
  });

  it('ipv4Only is a strict boolean', async () => {
    const h = await harness();
    for (const bad of ['true', 1, 0, null]) {
      await expect(set(h, { ipv4Only: bad })).rejects.toThrow(/ipv4Only/);
    }
    expect((await set(h, { ipv4Only: false })).applied.ipv4Only).toBe(false);
  });

  it('one invalid key writes NOTHING (validate first, then one patch)', async () => {
    const h = await harness({ queueControl: { get: () => 3, set: (n) => n } });
    await expect(set(h, {
      maxRate: 500, concurrency: 5, concurrentFragments: 99, ipv4Only: true,
    })).rejects.toThrow(/concurrentFragments/);
    expect(h.writes).toHaveLength(0);
    expect(h.appliedSlots).toEqual([]);
    expect((await get(h)).maxRateKBps).toBe(0);
  });

  it('rejects payload keys outside the whitelist before touching config', async () => {
    const h = await harness();
    await expect(set(h, { maxRate: 10, proxy: 'http://evil' })).rejects.toThrow(/not allowed/);
    expect(h.writes).toHaveLength(0);
  });

  it('empty payload is a no-op that still answers the current state', async () => {
    const h = await harness();
    const result = await set(h, {});
    expect(result).toMatchObject({ ok: true, applied: { maxRateKBps: 0 } });
    expect(result.concurrencyApplied).toBeUndefined();
    expect(h.writes).toHaveLength(0);
  });
});

describe('D-327 · the runtime half of concurrency', () => {
  it('reports the CLAMPED value the queue actually applied', async () => {
    const clamp = (n: number): number => Math.min(8, Math.max(1, Math.trunc(n)));
    // A real queue stores the applied limit, so `get()` must see it afterwards.
    let limit = 3;
    const h = await harness({
      queueControl: { get: () => limit, set: (n) => { limit = clamp(n); return limit; } },
    });
    const result = await set(h, { concurrency: 8 });
    expect(result.concurrencyApplied).toBe(true);
    expect(result.applied.concurrency).toBe(8);
    expect(h.appliedSlots).toEqual([8]);
    expect((await get(h)).concurrency).toBe(8);
  });

  it('without a queue: config is written and the reply says restart is required', async () => {
    const h = await harness();
    const result = await set(h, { concurrency: 4 });
    expect(result.ok).toBe(true);
    expect(result.concurrencyApplied).toBe(false);
    expect(h.config.get('general', 'concurrency')).toBe(4);
    expect(h.appliedSlots).toEqual([]);
    const general = h.writes.filter((write) => write.domain === 'general');
    expect(general).toEqual([{ domain: 'general', patch: { concurrency: 4 } }]);
  });
});

/**
 * D-380 · a single DOWNLOAD_CONTROL_SET touches `network` AND `general`.
 * Two separate `setDomain()` calls made a disk failure on the second one
 * leave the first three keys persisted while the UI reported "保存失败".
 */
describe('D-380 · DOWNLOAD_CONTROL_SET 跨 config 域原子写', () => {
  it('persists both domains in ONE atomic config write', async () => {
    let limit = 3;
    const h = await harness({
      atomic: true,
      queueControl: { get: () => limit, set: (n) => { limit = n; return n; } },
    });
    const result = await set(h, {
      maxRate: 500, concurrency: 6, concurrentFragments: 4, ipv4Only: true,
    });
    expect(result.ok).toBe(true);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]).toEqual({
      domain: '*',
      patch: {
        network: { maxRate: 500, concurrentFragments: 4, ipv4Only: true },
        general: { concurrency: 6 },
      },
    });
    expect(h.config.get('network', 'maxRate')).toBe(500);
    expect(h.config.get('general', 'concurrency')).toBe(6);
    expect(h.appliedSlots).toEqual([6]);
  });

  it('a failed config write leaves BOTH domains and the live queue untouched', async () => {
    let fail = false;
    let limit = 3;
    const h = await harness({
      atomic: true,
      failWrites: () => fail,
      queueControl: { get: () => limit, set: (n) => { limit = n; return n; } },
    });
    const beforeRate = h.config.get('network', 'maxRate');
    const beforeConcurrency = h.config.get('general', 'concurrency');
    fail = true;
    await expect(set(h, {
      maxRate: 500, concurrency: 6, concurrentFragments: 4, ipv4Only: true,
    })).rejects.toThrow(/disk full/);
    expect(h.config.get('network', 'maxRate')).toBe(beforeRate);
    expect(h.config.get('general', 'concurrency')).toBe(beforeConcurrency);
    expect(h.appliedSlots).toEqual([]);
  });
});
