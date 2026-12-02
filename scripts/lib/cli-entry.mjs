/**
 * Shared entry-point guard for the standalone gates (D-316).
 *
 * Why this exists: `check-file-size.mjs` / `frozen-gate.mjs` are also imported
 * by unit tests, so their bodies must not run on import. The first guard
 * compared `pathToFileURL(process.argv[1]).href` with `import.meta.url`. That
 * comparison is exact-string: on Windows a junction (or any realpath
 * difference — symlink, 8.3 short name) makes the two disagree, and the gate
 * then did NOTHING and exited 0. A gate that cannot confirm it is the entry
 * must never report green (D-316).
 *
 * The verdict has three values, never two:
 *   'entry'       — argv[1] and this module are the same file (realpath +
 *                   case normalised), run the gate;
 *   'imported'    — argv[1] is some other program (vitest, node -e), stay quiet;
 *   'unconfirmed' — argv[1] names this same basename but identity could not be
 *                   proven: the caller MUST fail closed, not skip.
 */
import { realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function normalise(path) {
  let out = resolve(path);
  try {
    out = realpathSync.native(out);
  } catch {
    // Nonexistent / unreadable path: the resolved spelling is all we have.
  }
  return process.platform === 'win32' ? out.toLowerCase() : out;
}

/** True when argv[1] and `metaUrl` resolve to the same file on disk. */
export function isCliEntry(metaUrl, argv1 = process.argv[1]) {
  if (argv1 === undefined) return false;
  try {
    return normalise(argv1) === normalise(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

/** True when argv[1] names a file with this module's basename (a direct-run candidate). */
export function looksLikeDirectRun(metaUrl, argv1 = process.argv[1]) {
  if (argv1 === undefined) return false;
  try {
    return basename(argv1).toLowerCase() === basename(fileURLToPath(metaUrl)).toLowerCase();
  } catch {
    return false;
  }
}

/** 'entry' | 'imported' | 'unconfirmed' — see the file header for the contract. */
export function classifyCliEntry(metaUrl, argv1 = process.argv[1]) {
  if (isCliEntry(metaUrl, argv1)) return 'entry';
  if (looksLikeDirectRun(metaUrl, argv1)) return 'unconfirmed';
  return 'imported';
}
