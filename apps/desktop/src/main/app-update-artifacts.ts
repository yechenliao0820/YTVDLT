/**
 * app-update-artifacts — the pure file-artifact helpers of the update chain
 * (P8 8C, D-308).
 *
 * Extracted VERBATIM from `app-update-service.ts`: installer filename
 * sanitising, the D-104/D-219 diagnostic `.sha256` sidecar (atomic write,
 * guarded read), the isolate-don't-delete quarantine move and the
 * D-219/D-253 install baseline with its deliberate NO-third-leg contract.
 *
 * The update state machine (phase / installerPath / verifiedSha256 and the
 * check → download → verify → install chain) stays in
 * `app-update-service.ts`, which consumes these as imports and re-exports
 * `installBaseline` so every existing import path keeps working.
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import type { AppReleaseAsset } from '@ytvdlt/shared';

/** Asset names come from JSON; never let one become a path. */
export function safeFileName(name: string): string {
  const base = name.replace(/[\\/:*?"<>|]/g, '_').trim();
  return base === '' || base === '.' || base === '..' ? 'YTVDLT-Setup.exe' : base;
}

/**
 * D-104 · a locally persisted DIAGNOSTIC record, written atomically next to
 * the installer after the first verified download. It is NOT a trust root:
 * it stores a hash this app computed itself, so it can detect later corruption
 * of the cache but can never vouch for the first download's authenticity.
 * Cache reuse (see `verifiedCachedFile` in the service) requires the release's
 * published `digest`; the sidecar only rides along for support and inspection.
 */
export function sidecarPath(target: string): string { return `${target}.sha256`; }

/**
 * Diagnostic read of the `.sha256` sidecar. D-219: this record is NOT a trust
 * baseline — not for install, not for cache reuse. The only caller re-syncs
 * the diagnostic file AFTER the published-digest check has already decided
 * (see `verifiedCachedFile`); never use it to authorize anything.
 */
export async function readSidecar(target: string): Promise<string | null> {
  try {
    const raw = (await readFile(sidecarPath(target), 'utf8')).trim().toLowerCase();
    return /^[a-f0-9]{64}$/.test(raw) ? raw : null;
  } catch { return null; }
}

export async function writeSidecar(target: string, hex: string): Promise<void> {
  const sidecar = sidecarPath(target);
  const temp = `${sidecar}.tmp`;
  await writeFile(temp, `${hex.toLowerCase()}\n`, 'utf8');
  await rename(temp, sidecar);
}

/** Where a suspect installer went, and whether the move actually happened. */
export interface IsolateResult {
  /** The target name the installer WOULD have been moved to. */
  readonly path: string;
  /** true only when `rename` succeeded; false means the bytes may still be at
   *  the original path (locked by AV, already deleted, permission denied). */
  readonly moved: boolean;
}

/**
 * Move a suspect installer aside (never delete): support can still inspect it.
 *
 * D-318 (external audit P4): the old signature returned a path even when the
 * rename failed, so every caller told the user "quarantined as <path>" while
 * the file was still (or no longer) at its original name. The caller now gets
 * `moved` and must say the truth; this helper never throws and never deletes.
 */
export async function isolateFile(target: string, tag: string): Promise<IsolateResult> {
  const isolated = `${target}.${tag}-${Date.now()}`;
  try {
    await rename(target, isolated);
    return { path: isolated, moved: true };
  } catch {
    return { path: isolated, moved: false };
  }
}

/**
 * D-219 · the ONLY trust baselines `install()` may verify against, in priority
 * order:
 *  1. `verifiedSha256` — a hash verified on the exact bytes now sitting in
 *     `installerPath` (recorded by the ready paths, D-104);
 *  2. `asset.sha256` — the release's PUBLISHED digest, the root that still
 *     holds when a ready path ever fails to record `verifiedSha256`.
 *
 * There is deliberately NO third leg. `install()` used to fall back to
 * `?? readSidecar(executable)`: the moment any ready path left
 * `verifiedSha256` null, a locally written `.sha256` file — a hash THIS app
 * computed itself — would silently become the trust root, exactly the
 * contradiction D-219 removed (a self-computed hash proves nothing about the
 * first download's authenticity). The signature accepts no path and no
 * sidecar, so the baseline physically cannot reach one; `null` means "no
 * trusted baseline" and the install gate must fail closed on it.
 */
export function installBaseline(
  verifiedSha256: string | null,
  asset: AppReleaseAsset | null,
): string | null {
  return verifiedSha256 ?? asset?.sha256 ?? null;
}
