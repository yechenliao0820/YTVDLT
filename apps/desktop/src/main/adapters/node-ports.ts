/**
 * createNodePorts() — the assembly root for the CorePorts adapters.
 *
 * The node:* imports live in the adapter files that own each port
 * (node-fs-port.ts / node-process-port.ts and their siblings); every other
 * layer receives the ports through constructor injection (D-317).
 *
 * All Core components are pure TS and receive these ports via constructor
 * injection. Both production (Electron main) and `scripts/check-runtime.mjs`
 * assemble the SAME adapter, so self-check logic is never duplicated.
 *
 * spawn 铁律: absolute `file` + `argv[]` + `shell: false` + `windowsHide: true`.
 */
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { release } from 'node:os';
import { join } from 'node:path';
import type {
  CorePorts, HashPort, ClockPort,
  EnvPort, LogSinkPort, IShellPort, HttpPort, HttpFetchOptions,
} from '@ytvdlt/shared';
import { fileSystemPort } from './node-fs-port.js';
import { processPort } from './node-process-port.js';
import {
  allowAnyHttpUrl, fetchFollowingRedirects, isPublicResolvedAddress, type RedirectPolicy,
} from './http-policy.js';
import { createShellPort } from './shell-port.js';

/** The atomic-write knobs stay importable from here (their historical home). */
export { ATOMIC_REPLACE_MAX_RETRIES, ATOMIC_REPLACE_RETRY_DELAY_MS } from './node-fs-port.js';
/** R1-07: same reason — probe-output-limit / termination-confirmation import it here. */
export { OVERFLOW_SETTLE_GRACE_MS } from './node-process-port.js';

export interface NodePortsOptions {
  packaged: boolean;
  resourcesPath: string;
  /** Absolute runtime root, already resolved by resolveRuntimeDir(). */
  runtimeDir: string;
  appDataDir: string;
  configDir: string;
  logsDir: string;
  appVersion: string;
  platform?: string;
  osRelease?: string;
  getEnv?: (name: string) => string | undefined;
  /** Test hook: capture shell invocations instead of launching explorer. */
  onShellInvoke?: (operation: 'open' | 'reveal', argv: readonly string[]) => void;
  /**
   * M3 B3 (append-only, F057): app-host injects the Electron `IShellPort`.
   * When absent, the M2 `explorer.exe` adapter remains the non-Electron
   * fallback (shell-port.ts is intentionally unchanged).
   */
  shell?: IShellPort;
}

function hashPort(): HashPort {
  return {
    async sha256File(path: string): Promise<string> {
      const hash = createHash('sha256');
      const stream = (await import('node:fs')).createReadStream(path);
      for await (const chunk of stream) hash.update(chunk as Buffer);
      return hash.digest('hex');
    },
    async sha256Bytes(data: Uint8Array): Promise<string> {
      return createHash('sha256').update(data).digest('hex');
    },
  };
}


/**
 * M5 (D-67): the app's only outbound network call, routed through
 * `fetchFollowingRedirects`. D-143 moved the transport from global `fetch` to
 * `node:http`/`node:https` so every connection is pinned to policy-verified
 * DNS answers (see the header of `http-policy.ts`).
 *
 * D-137 (F-02): `arrayBuffer()` used to read the WHOLE body before any size
 * check — a hostile or simply endless cover-image stream could grow the main
 * process without bound, and the timeout was cleared as soon as headers arrived,
 * so a slow trickle was unbounded in TIME as well. The body is now read through
 * a byte-counted stream under ONE deadline that covers headers + every chunk.
 *
 * `maxBytes` defaults are generous on purpose: `getBytes` also serves the
 * bundled-engine binary (~tens of MiB). Callers with a tighter budget (the
 * thumbnail cache) pass their own `maxBytes` and `urlPolicy`.
 */
const DEFAULT_TEXT_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_BINARY_MAX_BYTES = 64 * 1024 * 1024;

function httpPort(): HttpPort {
  const readBounded = async (
    url: string,
    opts: HttpFetchOptions | undefined,
    defaults: { readonly maxBytes: number; readonly timeoutMs: number },
  ): Promise<Uint8Array> => {
    const maxBytes = opts?.maxBytes ?? defaults.maxBytes;
    const controller = new AbortController();
    // ONE deadline for the whole operation. It is cleared in `finally`, i.e.
    // only after the last byte (or an error) — never at the response headers.
    const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? defaults.timeoutMs);
    try {
      const policy: RedirectPolicy = opts?.urlPolicy === undefined
        ? allowAnyHttpUrl
        // D-143: any caller-supplied URL policy also validates RESOLVED
        // addresses and pins the socket to them (thumbnail cache
        // `isPublicHttpsUrl`, official updater `isTrustedReleaseHost`).
        // D-161: an operator-configured intranet mirror opts out of the
        // PUBLIC-only address check with `allowPrivateAddresses: true`, because
        // its loopback / RFC1918 address is the intended target. Its own
        // `urlPolicy` still judges hop 0 and every Location, so this is not a
        // return to the unvalidated no-policy default.
        : {
          allow: opts.urlPolicy,
          ...(opts.allowPrivateAddresses === true
            ? {}
            : { allowResolvedAddress: isPublicResolvedAddress }),
        };
      const response = await fetchFollowingRedirects(url, {
        signal: controller.signal,
        headers: { 'user-agent': 'YTVDLT' },
      }, policy);
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);

      // A declared length is a cheap early rejection, but it is NOT trusted:
      // the stream counter below is what actually enforces the ceiling.
      const declared = Number(response.headers.get('content-length') ?? '');
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`response too large: ${declared} bytes`);
      }
      if (response.body === null) return new Uint8Array(0);

      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value === undefined) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            controller.abort();
            await reader.cancel().catch(() => undefined);
            throw new Error(`response exceeded ${maxBytes} bytes`);
          }
          chunks.push(value);
        }
      } finally {
        try { reader.releaseLock(); } catch { /* stream already closed */ }
      }
      controller.signal.throwIfAborted();
      const joined = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
      return joined;
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    async getText(url: string, opts?: HttpFetchOptions): Promise<string> {
      const bytes = await readBounded(url, opts, {
        maxBytes: DEFAULT_TEXT_MAX_BYTES, timeoutMs: 20_000,
      });
      return new TextDecoder().decode(bytes);
    },
    async getBytes(url: string, opts?: HttpFetchOptions): Promise<Uint8Array> {
      return readBounded(url, opts, {
        maxBytes: DEFAULT_BINARY_MAX_BYTES, timeoutMs: 120_000,
      });
    },
  };
}

function clockPort(): ClockPort {
  return {
    nowIso: () => new Date().toISOString(),
    nowEpochMs: () => Date.now(),
  };
}

function envPort(options: NodePortsOptions): EnvPort {
  const get = options.getEnv ?? ((name: string) => process.env[name]);
  return {
    isPackaged: () => options.packaged,
    resourcesPath: () => options.resourcesPath,
    appDataDir: () => options.appDataDir,
    configDir: () => options.configDir,
    logsDir: () => options.logsDir,
    runtimeDir: () => options.runtimeDir,
    platform: () => options.platform ?? 'win32',
    osRelease: () => options.osRelease ?? release(),
    appVersion: () => options.appVersion,
    get,
  };
}

function logSinkPort(options: NodePortsOptions): LogSinkPort {
  return {
    async appendJsonl(line: string): Promise<void> {
      const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const path = join(options.logsDir, `app-${date}.jsonl`);
      await fs.mkdir(options.logsDir, { recursive: true });
      await fs.appendFile(path, `${line}\n`, 'utf8');
    },
  };
}

/** Assemble the full CorePorts used by both Electron main and check-runtime.mjs. */
export function createNodePorts(options: NodePortsOptions): CorePorts {
  return {
    fs: fileSystemPort(),
    hash: hashPort(),
    process: processPort(),
    clock: clockPort(),
    env: envPort(options),
    logSink: logSinkPort(options),
    // M2 append-only: artifact open/reveal (A-4.6-02).
    // M3 B3: an injected Electron shell port wins; explorer.exe stays the
    // non-Electron fallback (D-39 / F057).
    http: httpPort(),
    shell: options.shell ?? createShellPort(
      options.onShellInvoke === undefined ? {} : { onInvoke: options.onShellInvoke },
    ),
  };
}
