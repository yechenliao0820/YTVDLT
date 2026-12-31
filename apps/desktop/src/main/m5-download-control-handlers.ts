/**
 * D-327 · download-control domain (global rate limit / queue slots / fragment
 * concurrency / IPv4-only).
 *
 * Why a domain of its own instead of two more lines in `m5-settings-handlers`:
 * the four keys live in the `network` domain, which `CONFIG_GET` refuses to
 * read (it holds `proxy` and `cookiesFile`, D-168). Widening that whitelist to
 * paint a speed field would hand the renderer the two credential-shaped keys
 * for free. This surface therefore answers exactly four values plus two derived
 * fields, and writes exactly four keys — the same "narrow DTO, never the whole
 * domain" rule `TASK_LIST` follows for URLs.
 *
 * The two sides are deliberately asymmetric:
 *   - GET reads the RUNNING queue limit (`queueControl.get()`), not the
 *     `general.concurrency` mirror, so a config edited elsewhere cannot make
 *     the panel show a number the queue is not honouring;
 *   - SET validates EVERY key before the first write. A payload with one bad
 *     field must leave all four untouched — a half-applied rate limit is worse
 *     than a refusal, because the user sees "保存失败" and a changed number.
 *
 * `concurrency` is the only key with a runtime half: the config write lands
 * first, then the queue is re-clamped, and the queue's own answer is what the
 * renderer receives. Without a queue (headless / unit builds) the config is
 * still written and the reply says `concurrencyApplied:false`, which the panel
 * paints as "重启后生效" instead of a silent no-op.
 */
import { IPC_CHANNELS } from '@ytvdlt/shared';
import { normalizeConcurrency } from '@ytvdlt/core';
import { validateM5Payload } from './m5-contracts.js';
import type { M5ChannelDeps, M5Handler, M5HandlerContext, M5HandlerMap } from './m5-channels.js';

/** Bounds mirrored in the renderer's `limits` field and its input attributes. */
const MAX_RATE_KBPS = 1_000_000;
const MIN_SLOTS = 1;
const MAX_SLOTS = 8;

export interface DownloadControlDto {
  /** KB/s; `0` = unlimited (the engine's `-r` is omitted). */
  readonly maxRateKBps: number;
  /** The RUNNING slot limit (1..8), never the stale config mirror. */
  readonly concurrency: number;
  /** `--concurrent-fragments`; suppressed by aria2c at plan time (pre-existing). */
  readonly concurrentFragments: number;
  readonly ipv4Only: boolean;
  /** `network.aria2cPath` is set → the fragment control has no effect. */
  readonly aria2cConfigured: boolean;
  readonly limits: {
    readonly maxRate: readonly [number, number];
    readonly concurrency: readonly [number, number];
    readonly fragments: readonly [number, number];
  };
}

const LIMITS = {
  maxRate: [0, MAX_RATE_KBPS],
  concurrency: [MIN_SLOTS, MAX_SLOTS],
  fragments: [MIN_SLOTS, MAX_SLOTS],
} as const;

/**
 * Tolerant READ (never a write path): a hand-edited / migrated config may hold
 * a string or an out-of-range number, and the panel must still paint something
 * honest instead of NaN. Clamped, because the value shown must be one the
 * engine could actually use.
 */
function readNumber(value: unknown, fallback: number, min: number, max: number): number {
  const numeric = typeof value === 'number'
    ? value
    : (typeof value === 'string' && value.trim() !== '' ? Number(value.trim()) : Number.NaN);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(numeric)));
}

/** STRICT write path: integers only — a decimal slot count is a caller bug. */
function assertInteger(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`下载控制：${field} 必须是 ${min}–${max} 的整数`);
  }
  if (value < min || value > max) {
    throw new Error(`下载控制：${field} 超出范围（${min}–${max}）`);
  }
  return value;
}

function readControl(deps: M5ChannelDeps): DownloadControlDto {
  const aria2cRaw = deps.config.get('network', 'aria2cPath');
  const liveSlots = deps.queueControl === undefined ? undefined : deps.queueControl.get();
  return {
    maxRateKBps: readNumber(deps.config.get('network', 'maxRate'), 0, 0, MAX_RATE_KBPS),
    concurrency: normalizeConcurrency(
      liveSlots === undefined ? deps.config.get('general', 'concurrency') : liveSlots,
    ),
    concurrentFragments: readNumber(
      deps.config.get('network', 'concurrentFragments'), MAX_SLOTS, MIN_SLOTS, MAX_SLOTS,
    ),
    ipv4Only: deps.config.get('network', 'ipv4Only') === true,
    aria2cConfigured: typeof aria2cRaw === 'string' && aria2cRaw.trim() !== '',
    limits: LIMITS,
  };
}

export function createDownloadControlHandlers(ctx: M5HandlerContext): M5HandlerMap {
  const handlers = new Map<string, M5Handler>();
  const deps = ctx.deps;

  handlers.set(IPC_CHANNELS.DOWNLOAD_CONTROL_GET, async (payload) => {
    validateM5Payload(IPC_CHANNELS.DOWNLOAD_CONTROL_GET, payload);
    // A DTO literal, never `getDomain('network')`: proxy / cookiesFile /
    // userAgent are structurally absent from this object.
    return readControl(deps);
  });

  handlers.set(IPC_CHANNELS.DOWNLOAD_CONTROL_SET, async (payload) => {
    const record = validateM5Payload(IPC_CHANNELS.DOWNLOAD_CONTROL_SET, payload);

    // ---- 1) validate EVERY key before the first write ----------------------
    const networkPatch: Record<string, unknown> = {};
    if (record['maxRate'] !== undefined) {
      const maxRate = record['maxRate'];
      // `Math.trunc` is the documented unit bridge (KB/s, D-165); strings and
      // NaN are refused here rather than coerced, because this is a write.
      if (typeof maxRate !== 'number' || !Number.isFinite(maxRate)) {
        throw new Error('下载控制：maxRate 必须是数字（KB/s）');
      }
      if (maxRate < 0 || maxRate > MAX_RATE_KBPS) {
        throw new Error(`下载控制：maxRate 超出范围（0–${MAX_RATE_KBPS}）`);
      }
      networkPatch['maxRate'] = Math.trunc(maxRate);
    }
    if (record['concurrentFragments'] !== undefined) {
      networkPatch['concurrentFragments'] = assertInteger(
        record['concurrentFragments'], 'concurrentFragments', MIN_SLOTS, MAX_SLOTS,
      );
    }
    if (record['ipv4Only'] !== undefined) {
      if (typeof record['ipv4Only'] !== 'boolean') throw new Error('下载控制：ipv4Only 必须是布尔值');
      networkPatch['ipv4Only'] = record['ipv4Only'];
    }
    const slots = record['concurrency'] === undefined
      ? null
      : assertInteger(record['concurrency'], 'concurrency', MIN_SLOTS, MAX_SLOTS);

    // ---- 2) ONE atomic config write across both domains -------------------
    // D-380: two separate `setDomain()` calls could persist the network keys
    // and then fail on `general.concurrency`, leaving a half-applied save that
    // the UI reported as "保存失败". `setDomains()` reuses the same
    // persist-first queue so either BOTH domains land or NEITHER does.
    const hasNetwork = Object.keys(networkPatch).length > 0;
    if (hasNetwork || slots !== null) {
      if (deps.config.setDomains !== undefined) {
        await deps.config.setDomains({
          ...(hasNetwork ? { network: networkPatch } : {}),
          ...(slots === null ? {} : { general: { concurrency: slots } }),
        });
      } else {
        // Legacy fakes without `setDomains`: keep the previous two-write path.
        if (hasNetwork) await deps.config.setDomain('network', networkPatch);
        if (slots !== null) await deps.config.setDomain('general', { concurrency: slots });
      }
    }

    // ---- 3) the runtime half: config first, then the live queue -----------
    let concurrencyApplied = false;
    if (slots !== null && deps.queueControl !== undefined) {
      deps.queueControl.set(slots);
      concurrencyApplied = true;
    }

    return {
      ok: true,
      applied: readControl(deps),
      ...(slots === null ? {} : { concurrencyApplied }),
    };
  });

  return handlers;
}
