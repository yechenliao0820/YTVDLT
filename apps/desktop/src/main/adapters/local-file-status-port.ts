/**
 * D-120 — real filesystem adapters for the two main-process jobs that must
 * distinguish "gone" from "cannot be deleted".
 *
 * This file belongs in `apps/desktop/src/main/adapters`: it is the ONLY place
 * that touches `node:fs` for these features. Everything above it (channel
 * layer, core, renderer) receives ports and stays offline-testable.
 *
 * `shell.trashItem` is injected, not imported, so the adapter has no `electron`
 * dependency and its error classification can be unit tested with fakes.
 */
import { promises as fs } from 'node:fs';
import { canonicalContainmentRoots, isPathInsideRoots } from '@ytvdlt/core';
import type { TrashFileOutcome, TrashFilesPort, TrashPreflightVerdict } from '../m5-channels.js';
import {
  createLocalFileStatusProbe, type LocalFileStatusPort, type StatOutcome,
} from '../local-file-status.js';
import { classifyTrashError, errnoDetail, errnoOf, reasonOf } from './trash-errors.js';
import { preflightTrashPaths, verifyBoundRootIdentity } from './trash-preflight.js';

/** The public trash helpers keep their historical import path (D-317 · S9). */
export { classifyTrashError, reasonOf } from './trash-errors.js';
export { preflightTrashPaths } from './trash-preflight.js';

/** `stat` never throws: the errno is data, not a crash. */
export async function nodeStat(path: string): Promise<StatOutcome> {
  try {
    const info = await fs.stat(path);
    if (info.isDirectory()) return { kind: 'dir' };
    if (info.isFile()) return { kind: 'file' };
    return { kind: 'other' };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return { kind: 'error', code: typeof code === 'string' ? code : 'UNKNOWN' };
  }
}

export function createLocalFileStatusPort(): LocalFileStatusPort {
  return createLocalFileStatusProbe({ stat: nodeStat });
}

/**
 * Idempotent local-file cleanup:
 *  - exists        -> move to the Recycle Bin (`trashed`)
 *  - ENOENT        -> already cleaned (`missing`); NOT a failure
 *  - stat/trash error other than not-found -> `error` + the real reason
 *
 * No path is ever unlinked. Deletions stay inside the OS recycle bin, and the
 * caller decides whether a record may be dropped — never this adapter.
 *
 * D-203 · symlink / junction guard: a symbolic link (on Windows an NTFS
 * junction is indistinguishable from one under `lstat`) cannot prove WHERE its
 * target lives. The link's own path may sit inside a trusted root while the
 * target is any external file, so the DESTRUCTIVE call must never follow it:
 * every entry is `lstat`-ed before `trashItem` and a link is refused with an
 * `error` outcome. The refusal applies even when the link itself is inside a
 * trusted root — "we cannot prove the target is internal" is enough. A dangling
 * entry (lstat fails) is left to the `stat` probe below, which keeps the
 * ENOENT -> `missing` idempotency contract byte-for-byte unchanged.
 *
 * D-207 · the port now also carries the `preflight` pre-flight gate described
 * above: the M5 withFiles branch runs it over the WHOLE batch BEFORE `trash()`
 * and refuses the batch when any path cannot be proven to belong to the task.
 *
 * D-207 backstop · executor-side re-validation: the pre-flight and `trash()`
 * are two separate calls, so a local attacker with write access to an output
 * directory still has a window BETWEEN them to swap a recorded path (or one of
 * its middle components) for a junction pointing outside the roots —
 * `shell.trashItem` follows reparse points and would bin the EXTERNAL target.
 * When the caller passes `roots`, `trash()` therefore re-resolves every entry
 * through `realpath` IMMEDIATELY before its `trashItem` call (after the per-
 * entry lstat guard and the stat probe) and re-runs containment on the
 * RESOLVED path with the same `canonicalContainmentRoots` aliases the
 * pre-flight uses. Decision tree per entry (fail-closed):
 *   - resolves outside the roots          -> `error`（回收前复检）, NO trashItem;
 *   - realpath throws ENOENT/ENOTDIR      -> the existing `missing` idempotent
 *     semantics (the entry vanished after the stat probe said "present" —
 *     exactly what `trashItem` itself would have classified as `missing`);
 *   - realpath throws anything else       -> `error` with the real errno
 *     (same wording as the pre-flight), NO trashItem;
 *   - `roots` is an empty array           -> refuse (a verdict that compares
 *     against NO roots cannot prove ownership — `isPathInsideRoots` fails OPEN
 *     on empty roots by design, so the empty case must never reach it);
 *   - `roots` omitted (undefined)         -> behaviour byte-for-byte unchanged
 *     (lstat + stat + trashItem), legacy callers keep their contract.
 *
 * This narrows the race from "any time between the pre-flight and the recycle
 * bin" to "between this realpath and `trashItem`" — two adjacent path-level
 * calls. It cannot reach zero at the kernel level (see the residual-window
 * note below); the acceptance criterion it implements is the D-203/D-207 one:
 * a file that cannot be PROVEN to belong to the current task is never deleted.
 *
 * D-221 re-audit · root binding (optional third parameter
 * `expectedCanonicalRoots`): the check above still re-derives the canonical
 * roots from the `roots` argument AT EXECUTION TIME, so a root directory
 * itself swapped between the pre-flight and `trash()` (e.g. replaced by a
 * junction pointing elsewhere) would be re-judged under its NEW identity —
 * trust-baseline drift. When the caller passes the pre-flight verdict's
 * `verificationRoots` here, `trash()` first verifies that baseline (see
 * `verifyBoundRootIdentity`: the canonical roots are re-derived from the same
 * string roots and must reproduce the recorded list — a swapped / dangling /
 * unreadable confirmed root refuses the WHOLE batch with every entry `error`
 * and zero `trashItem` calls); the per-entry re-validation then judges
 * against these pre-flight-confirmed roots instead of re-derived ones.
 * Omitted (undefined) → the legacy re-derive-at-execution behaviour above,
 * byte-for-byte unchanged.
 */

export function createTrashFilesPort(
  trashItem: (path: string) => Promise<void>,
  stat: (path: string) => Promise<StatOutcome> = nodeStat,
  // Injected for the unit tests of the re-validation itself; production uses
  // the real `fs.realpath` (same primitive the pre-flight gate resolves with).
  realpath: (path: string) => Promise<string> = (path: string) => fs.realpath(path),
): TrashFilesPort {
  return {
    preflight: (paths: readonly string[], roots: readonly string[]): Promise<TrashPreflightVerdict> =>
      preflightTrashPaths(paths, {
        roots,
        realpath: (path: string) => fs.realpath(path),
        lstat: (path: string) => fs.lstat(path),
      }),
    async trash(
      paths: readonly string[],
      roots?: readonly string[],
      expectedCanonicalRoots?: readonly string[],
    ): Promise<readonly TrashFileOutcome[]> {
      // D-221 re-audit · root binding (third parameter): when the caller hands
      // back the pre-flight's `verificationRoots`, verify the IDENTITY of every
      // bound root FIRST — a root swapped / gone / unresolvable since the
      // pre-flight refuses the WHOLE batch before a single `trashItem` call.
      // The per-entry re-validation below then judges against these
      // pre-flight-confirmed roots, NOT against roots re-derived here.
      if (expectedCanonicalRoots !== undefined) {
        const rootRefusal = await verifyBoundRootIdentity(expectedCanonicalRoots, roots, realpath);
        if (rootRefusal !== null) {
          return paths.map((path) => ({ path, status: 'error' as const, reason: rootRefusal }));
        }
      }
      // One canonical-alias resolution per BATCH (not per entry): the verdicts
      // compare realpath resolutions against the same D-208 alias list the
      // pre-flight uses, so an 8.3 short-name / reparse-point root form never
      // refuses a legitimate file. With a bound root list the re-derivation is
      // SKIPPED on purpose — the pre-flight's confirmed roots are the trust
      // baseline; re-deriving them here would judge under whatever identity
      // the root directory has NOW.
      const verificationRoots = expectedCanonicalRoots !== undefined
        ? expectedCanonicalRoots
        : roots === undefined
          ? undefined
          : await canonicalContainmentRoots(roots, realpath);
      const outcomes: TrashFileOutcome[] = [];
      for (const path of paths) {
        // D-203: refuse links BEFORE any destructive action. This runs ahead of
        // the `stat` probe on purpose — a junction `stat`s as its TARGET (often
        // a directory), which would misreport the reason and, for a link to a
        // file, would otherwise sail through to `trashItem`. Only an lstat
        // failure falls through: an absent entry is the probe's ENOENT business.
        try {
          if ((await fs.lstat(path)).isSymbolicLink()) {
            outcomes.push({ path, status: 'error', reason: '符号链接/联接无法验证归属，已拒绝移入回收站' });
            continue;
          }
        } catch {
          // Absent or unreadable for lstat: the stat probe below decides.
        }
        const probe = await stat(path);
        if (probe.kind === 'error') {
          if (probe.code === 'ENOENT' || probe.code === 'ENOTDIR') {
            outcomes.push({ path, status: 'missing' });
          } else {
            outcomes.push({ path, status: 'error', reason: `无法访问本地文件（${probe.code ?? 'UNKNOWN'}）` });
          }
          continue;
        }
        if (probe.kind !== 'file') {
          outcomes.push({ path, status: 'error', reason: '记录的产物路径不是文件' });
          continue;
        }
        // D-207 backstop · executor-side re-validation, immediately before the
        // destructive call. The pre-flight already ran in the caller, but the
        // two calls are separated in time: this re-check is what closes the
        // swap-in window down to the irreducible realpath→trashItem gap.
        if (verificationRoots !== undefined) {
          if (verificationRoots.length === 0) {
            // Fail closed: with NO roots to compare against, ownership cannot
            // be proven (`isPathInsideRoots` fails OPEN on empty roots by
            // design — the empty case must never be allowed to reach it).
            outcomes.push({
              path, status: 'error',
              reason: '无法验证产物文件归属（回收前复检缺少可用的输出根目录），已拒绝移入回收站',
            });
            continue;
          }
          let real: string;
          try {
            real = await realpath(path);
          } catch (error) {
            const code = errnoOf(error);
            if (code === 'ENOENT' || code === 'ENOTDIR') {
              // Vanished between the stat probe and here — the same situation
              // `trashItem` itself classifies as `missing` (existing D-120
              // idempotency). One outcome per path, never a double report.
              outcomes.push({ path, status: 'missing' });
              continue;
            }
            // EACCES / EPERM / ELOOP / …: fail closed with the real errno —
            // same wording as the pre-flight's unresolvable-real-path refusal.
            outcomes.push({
              path, status: 'error',
              reason: `无法解析产物真实路径（${errnoDetail(error)}），无法证明产物归属，已拒绝回收`,
            });
            continue;
          }
          if (!isPathInsideRoots(real, verificationRoots)) {
            // The string sat inside the roots, its FINAL resolution does not:
            // a middle component was (or became) a reparse point. The external
            // target must never enter the bin under this record's name.
            outcomes.push({
              path, status: 'error',
              reason: '产物真实路径指向任务输出目录之外（回收前复检）',
            });
            continue;
          }
        }
        // Residual window (honest note): `realpath` and `trashItem` are still
        // two separate path-level calls — an attacker who wins the race
        // BETWEEN them can still swap the path. Zeroing that requires
        // opening the target by handle and unlink-by-handle OS semantics,
        // which `shell.trashItem` (Electron) does not expose. This backstop
        // reduces the exploitability from "any moment after the pre-flight"
        // to "the microseconds between two adjacent syscalls", which is the
        // accepted, registered residual risk (AI-MAINTENANCE §10). The bound
        // roots above close a DIFFERENT gap — trust-baseline drift (the
        // executor judging by roots re-derived from a root directory whose
        // identity changed after the pre-flight confirmed them); they do NOT
        // change this remaining realpath→trashItem window, which stays as
        // registered.
        try {
          await trashItem(path);
          outcomes.push({ path, status: 'trashed' });
        } catch (error) {
          const kind = classifyTrashError(error);
          outcomes.push(kind === 'missing'
            ? { path, status: 'missing' }
            : { path, status: 'error', reason: reasonOf(error) });
        }
      }
      return outcomes;
    },
  };
}
