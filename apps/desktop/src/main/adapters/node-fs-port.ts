/**
 * FileSystemPort adapter — extracted verbatim from node-ports.ts (D-317 · S7A).
 *
 * Why a separate file: node-ports.ts is the assembly root for six ports; the
 * atomic-write + realpath filesystem port is the largest of them and changes
 * for its own reasons (D-145 / D-204). Moving it keeps each port reviewable
 * without touching the public surface: node-ports.ts re-exports the two
 * ATOMIC_REPLACE_* constants, so existing imports keep working.
 */
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import type { FileSystemPort } from '@ytvdlt/shared';

/**
 * D-145: bounded retry for the final "replace target" step of the atomic
 * writes. On Windows an antivirus scanner / search indexer / a lingering
 * viewer routinely holds the TARGET file open for tens of milliseconds, which
 * makes the replace-rename fail with EPERM / EBUSY / EACCES. Such locks clear
 * on their own, so a few short retries turn a spurious save failure into a
 * success. The bound (at most ~ATOMIC_REPLACE_MAX_RETRIES *
 * ATOMIC_REPLACE_RETRY_DELAY_MS of extra waiting) keeps a genuinely stuck
 * lock from hanging a config save forever.
 */
export const ATOMIC_REPLACE_MAX_RETRIES = 3;
export const ATOMIC_REPLACE_RETRY_DELAY_MS = 50;

/** D-145: true for the transient "target momentarily locked" errno set. */
function isTransientReplaceLockError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

function replaceRetryDelay(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

/**
 * T2 (concurrent atomic writes): every temp file gets a UNIQUE name.
 *
 * The fixed `${path}.tmp` had a real race: two tasks finishing at once both
 * opened/truncated/wrote the SAME scratch file and then raced the rename, so a
 * save could fail outright or an older snapshot could overwrite a newer one.
 * With `pid + monotonic counter` every in-flight write owns its own scratch
 * file; the final rename stays the single atomic commit (D-145), so the target
 * always ends up holding one of the fully written contents — never torn bytes.
 * The counter is process-wide: within one process the pid is constant and the
 * counter is monotonic, across processes the pid differs.
 */
let atomicWriteSeq = 0;

function uniqueTmpPath(path: string): string {
  atomicWriteSeq += 1;
  return `${path}.${process.pid}-${atomicWriteSeq}.tmp`;
}

/**
 * D-145: replace `target` with `tmp` in ONE step — a plain rename.
 *
 * WHY IT IS ATOMIC: on Windows libuv implements `fs.rename` with
 * `MoveFileExW(MOVEFILE_REPLACE_EXISTING)`, which swaps an existing target in
 * a single kernel call; on POSIX it is rename(2), atomic by definition. The
 * target therefore never points at a missing or truncated file, even if the
 * process dies mid-write.
 *
 * WHY THE TARGET IS NO LONGER `rm`'ED FIRST: the old sequence
 * (`rm target` → `rename tmp target`) had a window between the two calls in
 * which the ONLY good copy of the file (config.json, history, task store...)
 * did not exist. A crash in that window — or a rename failure — destroyed it,
 * which is exactly what an "atomic write" must never do. Nothing here touches
 * `target` before the rename succeeds.
 *
 * On failure the tmp file is cleaned up (best effort, so cleanup cannot mask
 * the real error) and the ORIGINAL rename error is rethrown: the caller keeps
 * the previous good contents on disk.
 */
async function renameReplaceExisting(tmp: string, target: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(tmp, target);
      return;
    } catch (error) {
      // Only the Windows lock-churn errno set is transient (see D-145 above);
      // anything else (e.g. ENOENT on the tmp file) is a real bug — no retry.
      if (!isTransientReplaceLockError(error) || attempt >= ATOMIC_REPLACE_MAX_RETRIES) {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
      await replaceRetryDelay(ATOMIC_REPLACE_RETRY_DELAY_MS);
    }
  }
}

export function fileSystemPort(): FileSystemPort {
  return {
    async readText(path: string): Promise<string> {
      return fs.readFile(path, 'utf8');
    },
    async writeTextAtomic(path: string, text: string): Promise<void> {
      await fs.mkdir(dirname(path), { recursive: true });
      const tmp = uniqueTmpPath(path);
      try {
        const handle = await fs.open(tmp, 'w');
        try {
          await handle.writeFile(text, 'utf8');
          await handle.sync();
        } finally {
          await handle.close();
        }
      } catch (error) {
        // T2 scratch hygiene: a failure BEFORE the rename leaves OUR tmp
        // behind; remove exactly that file (best effort) and rethrow. The
        // target is never touched here.
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
      // D-145: atomic replace — the target is never deleted first.
      await renameReplaceExisting(tmp, path);
    },
    async writeBytesAtomic(path: string, data: Uint8Array): Promise<void> {
      await fs.mkdir(dirname(path), { recursive: true });
      const tmp = uniqueTmpPath(path);
      try {
        const handle = await fs.open(tmp, 'w');
        try {
          await handle.writeFile(data);
          await handle.sync();
        } finally {
          await handle.close();
        }
      } catch (error) {
        // T2 scratch hygiene: see writeTextAtomic.
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
      // D-145: atomic replace — the target is never deleted first.
      await renameReplaceExisting(tmp, path);
    },
    async exists(path: string): Promise<boolean> {
      try {
        await fs.stat(path);
        return true;
      } catch {
        return false;
      }
    },
    async stat(path: string): Promise<{ sizeBytes: number; isFile: boolean }> {
      const info = await fs.stat(path);
      return { sizeBytes: info.size, isFile: info.isFile() };
    },
    async mkdir(dir: string): Promise<void> {
      await fs.mkdir(dir, { recursive: true });
    },
    // D-118: NON-recursive on purpose. `fs.rm(..., {recursive:true})` would
    // delete resumable `.part` bytes if a caller ever got the path wrong; an
    // empty-dir-only primitive fails loudly instead.
    async rmdir(path: string): Promise<void> {
      await fs.rmdir(path);
    },
    // D-145: a plain rename. libuv's MoveFileExW(MOVEFILE_REPLACE_EXISTING)
    // on Windows / rename(2) on POSIX replaces an existing target atomically,
    // so callers that swap a file in place (engine self-update backup/swap,
    // D-62; ConfigStore corrupt-file backup; crash-guard rotation) never
    // observe a missing target. The old rm-then-rename had a crash window in
    // which `to` did not exist.
    async rename(from: string, to: string): Promise<void> {
      await fs.rename(from, to);
    },
    async unlink(path: string): Promise<void> {
      await fs.rm(path, { force: true });
    },
    async readdir(dir: string): Promise<string[]> {
      return fs.readdir(dir);
    },
    // M5 append-only (D-62): bytes for the engine self-updater's backup step.
    async readBytes(path: string): Promise<Uint8Array> {
      const buffer = await fs.readFile(path);
      return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    },
    /**
     * D-204 (append-only): resolve a path through every symlink / NTFS
     * junction to its FINAL real location — the guard point the open-file /
     * open-folder gate re-runs containment on. On Windows libuv implements
     * this via the final-path API, so a junction or symlink is reported as
     * its TARGET; a junction pointing at a FILE is treated as broken by the
     * OS itself (stat/realpath both fail with ENOENT, so nothing can be
     * opened through it). A `.lnk` shell link is NOT followed — it is a
     * regular file to the fs layer, matching the shell's own behaviour.
     *
     * UNC / long-path notes: depending on the Node/libuv version the result
     * may be the plain absolute path or the extended-length form
     * (`\\?\C:\...` for drives, `\\?\UNC\srv\share\...` for network shares)
     * regardless of how the input was spelled. That is fine: the containment
     * normalization (normalizedForContainment) unwraps both prefixes before
     * comparing, so the RAW result is handed to the caller untouched and
     * containment judges it as an ordinary path.
     *
     * Rejections keep the raw errno of the underlying call: ENOENT / ENOTDIR
     * mean "not there" (callers treat that as artifact-missing), while
     * EACCES / EPERM / ELOOP mean "cannot prove where this points" (callers
     * fail closed).
     */
    async realpath(path: string): Promise<string> {
      return fs.realpath(path);
    },
  };
}
