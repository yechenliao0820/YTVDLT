/**
 * D-358 · repair a restored DownloadRequest for the CURRENT data directory.
 *
 * Two environment-bound values are captured in `tasks.json` and go stale:
 *   1. `network.proxy` — D-236 already re-injects the current config value
 *      (never let a snapshot bring back a removed proxy or leak a stale one);
 *   2. `paths.tempDir` — an internal-work path (`<dataDir>/work/<taskId>`) was
 *      absolute and baked into the request. After user data moves from the old
 *      install directory to `%APPDATA%\YTVDLT`, retrying such a task would use
 *      a path under the deleted install directory. Rebase ONLY internal work
 *      paths (`.../<something>/work/<taskId>`, non-private, not the user's
 *      configured temp folder) onto the current `<dataDir>/work`. Everything
 *      else (configured temp dirs, private work roots, `.ytvdlt-incomplete`
 *      fallback dirs, empty paths) is returned unchanged.
 *
 * Pure function, no Electron / fs access — L0-testable and called once per
 * restored record by `TaskHost`.
 */
import type { DownloadRequest } from '@ytvdlt/shared';
import { expandEnvVars, PRIVATE_OUTPUT_DIR, sanitizeTaskSegment } from '@ytvdlt/core';

export interface RestoredRequestRepair {
  /** Current `network.proxy` from live config (`null` = none). */
  readonly proxy: string | null;
  /** Current `<dataDir>/work` root. Absent = leave tempDir untouched. */
  readonly internalWorkDir?: string | undefined;
  /** `%VAR%` expander shared with intake (D-117). */
  readonly expandPath?: ((raw: string) => string) | undefined;
  /** Raw configured `paths.tempDir`; a user folder literally named "work" must not be rebased. */
  readonly configuredTempDir?: string | undefined;
}

function normalizePath(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

function expanded(raw: string, ctx: RestoredRequestRepair): string {
  const expand = ctx.expandPath ?? ((text: string): string => expandEnvVars(text, process.env));
  return normalizePath(expand(raw));
}

function repairedTempDir(request: DownloadRequest, ctx: RestoredRequestRepair): string | null {
  const stored = typeof request.paths.tempDir === 'string' ? request.paths.tempDir.trim() : '';
  if (stored === '') return null;
  const task = sanitizeTaskSegment(request.taskId);
  if (task === '') return null;
  const normalized = normalizePath(stored);
  const suffix = `/${task}`;
  if (!normalized.endsWith(suffix)) return null;
  const parent = normalized.slice(0, -suffix.length);
  if (!parent.endsWith('/work')) return null;
  if (request.paths.privateMode === true) {
    const root = expanded(PRIVATE_OUTPUT_DIR, ctx);
    if (root === '') return null;
    const next = `${root}/work/${task}`;
    return next === normalized ? null : next;
  }
  const work = typeof ctx.internalWorkDir === 'string' ? normalizePath(ctx.internalWorkDir) : '';
  if (work === '') return null;
  if (normalized.startsWith(`${work}/`)) return null;
  const configured = typeof ctx.configuredTempDir === 'string' ? ctx.configuredTempDir.trim() : '';
  if (configured !== '' && expanded(configured, ctx) === parent) return null;
  return `${work}/${task}`;
}

export function repairRestoredRequest(
  request: DownloadRequest,
  ctx: RestoredRequestRepair,
): DownloadRequest {
  const withNetwork: DownloadRequest = {
    ...request,
    network: { ...request.network, proxy: ctx.proxy },
  };
  const tempDir = repairedTempDir(withNetwork, ctx);
  if (tempDir === null) return withNetwork;
  return { ...withNetwork, paths: { ...withNetwork.paths, tempDir } };
}
