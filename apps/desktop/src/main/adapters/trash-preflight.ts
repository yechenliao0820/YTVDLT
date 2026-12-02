/**
 * Trash pre-flight gate — extracted verbatim from local-file-status-port.ts
 * (D-317 · S9). The D-207 decision tree and the D-221 root-identity
 * re-check are pure at the layer boundary: every filesystem primitive
 * arrives through the context / realpath arguments.
 */
import { dirname } from 'node:path';
import { canonicalContainmentRoots, isPathInsideRoots, normalizedForContainment } from '@ytvdlt/core';
import type { TrashPreflightVerdict } from '../m5-channels.js';
import { errnoDetail, errnoOf } from './trash-errors.js';

// ---------------------------------------------------------------------------
// D-207 · delete-chain pre-flight (the counterpart of D-204's open face)
// ---------------------------------------------------------------------------
// The string gate (`isPathInsideRoots`) compares NAMES. On Windows the kernel
// silently resolves a reparse point placed in a MIDDLE path component, so a
// recorded `<videoDir>/link/file.mp4` can physically live ANYWHERE while every
// name-level check passes — and the per-entry lstat guard below only sees the
// LAST component (`lstat('…/link/file.mp4')` reports a plain file). The
// deletion chain therefore gets the same treatment the open face got in
// D-204: resolve each path to its FINAL real location and re-run containment
// on the RESOLVED path before anything destructive may happen.
//
// Decision tree per path (fail-closed: the owner acceptance criterion is
// "a file that cannot be PROVEN to belong to the current task is never
// deleted"):
//   1. `lstat` reports a symlink/junction for the entry itself  -> refuse
//      (D-203 policy, hoisted here so a MIXED batch is refused as a whole
//      before any `trashItem` — nothing may enter the bin ahead of a refusal);
//   2. `realpath(path)` resolves and sits outside the roots     -> refuse;
//   3. `realpath(path)` resolves inside                         -> ok;
//   4. `realpath(path)` throws ENOENT/ENOTDIR -> disambiguate via the PARENT:
//        - parent resolves inside-or-equal-to a root -> `missing` (the D-120
//          idempotent case: the file was deleted externally, the context is
//          decidable, nothing there to delete — the record may go);
//        - parent resolves OUTSIDE (the recorded path escapes through a
//          mid-path junction; the escape target may itself have vanished)
//          -> refuse;
//        - parent unresolvable (dangling junction: ENOENT/EACCES/…) -> refuse
//          with the REAL errno — the context cannot prove ownership;
//   5. `realpath` throws anything else (EACCES / EPERM / ELOOP / …) -> refuse
//      with the REAL errno: a real path we cannot obtain is one we cannot
//      prove safe.
//
// `roots` equality is allowed ONLY where the parent is judged (step 4): a file
// that lived directly in `videoDir` and was deleted externally resolves its
// parent ONTO the trusted root itself. FILES (step 2) keep strict-inside —
// same asymmetry as D-204's `allowRootItself`.
//
// The per-entry lstat guard inside `trash()` stays in place UNCHANGED behind
// this gate as the TOCTOU second line (spec item: "预检之后、trash 之前的第二
// 道防线").

/** Single canonical refusal copy for an end-component symlink / junction. */
const LINK_REFUSAL_REASON = '符号链接/联接无法验证归属，已拒绝移入回收站';
/** Single canonical refusal copy for a real path that lands outside the roots. */
const OUTSIDE_REFUSAL_REASON = '产物真实路径指向任务输出目录之外（符号链接/联接），已拒绝回收';

/**
 * D-204 parity helper (`pathEqualsAnyRoot` there): true when the resolved path
 * IS one of the trusted roots (normalized equality). Needed only for the
 * parent-directory judgement, where the root itself is a legitimate
 * resolution target; strict-inside stays the rule for the file entries.
 */
function pathEqualsAnyRoot(candidate: string, roots: readonly string[]): boolean {
  const normalized = normalizedForContainment(candidate);
  if (normalized === null) return false;
  return roots.some((root) => normalizedForContainment(root) === normalized);
}

export interface TrashPreflightContext {
  /** The record's trusted output roots (`trustedArtifactRoots()`, non-null). */
  readonly roots: readonly string[];
  /** Resolves through every symlink / junction (production: `fs.realpath`). */
  readonly realpath: (path: string) => Promise<string>;
  /** Does NOT follow the final component (production: `fs.lstat`). */
  readonly lstat: (path: string) => Promise<{ isSymbolicLink(): boolean }>;
}

type PreflightEntry =
  | { readonly kind: 'ok' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'refused'; readonly reason: string };

async function preflightOnePath(
  path: string,
  context: TrashPreflightContext,
  // D-208: string roots PLUS their canonical (realpath) aliases — see
  // `canonicalContainmentRoots`. The verdicts below compare a REALPATH
  // resolution, which on Windows can legitimately be in a different form
  // (8.3 short name vs long name) than the configured root string.
  verificationRoots: readonly string[],
): Promise<PreflightEntry> {
  // (1) end-component link -> refuse. An lstat FAILURE is no verdict here: a
  // dangling mid-path junction lstat-ENOENTs through its children, and that
  // case is decided by the realpath tree below — never as "missing".
  try {
    if ((await context.lstat(path)).isSymbolicLink()) {
      return { kind: 'refused', reason: LINK_REFUSAL_REASON };
    }
  } catch {
    // fall through: only the realpath resolution below may classify absence.
  }
  // (2..4) resolve the FINAL real location through every junction / symlink.
  let real: string;
  try {
    real = await context.realpath(path);
  } catch (error) {
    const code = errnoOf(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      // The entry itself is gone. Split "deleted externally, decidable
      // context" from "undecidable context" BEFORE calling this `missing` —
      // misclassifying a dangling junction here is exactly the A-2c escape
      // (the record would be dropped while the reparse point stays behind).
      let parentReal: string;
      try {
        parentReal = await context.realpath(dirname(path));
      } catch (parentError) {
        return {
          kind: 'refused',
          reason: `无法解析产物父目录真实路径（${errnoDetail(parentError)}），`
            + '无法证明产物归属（悬空符号链接/联接或目录上下文不可判定），已拒绝回收',
        };
      }
      if (!isPathInsideRoots(parentReal, verificationRoots) && !pathEqualsAnyRoot(parentReal, verificationRoots)) {
        // The parent resolved, but through a junction its REAL location sits
        // outside the roots — the recorded path escapes containment exactly
        // like the resolved-file case, so it cannot be proven to be this
        // task's own.
        return { kind: 'refused', reason: OUTSIDE_REFUSAL_REASON };
      }
      return { kind: 'missing' };
    }
    // (5) EACCES / EPERM / ELOOP / …: fail closed with the real errno.
    return {
      kind: 'refused',
      reason: `无法解析产物真实路径（${errnoDetail(error)}），无法证明产物归属，已拒绝回收`,
    };
  }
  if (!isPathInsideRoots(real, verificationRoots)) {
    return { kind: 'refused', reason: OUTSIDE_REFUSAL_REASON };
  }
  return { kind: 'ok' };
}

/**
 * D-207: validate a WHOLE removal batch before anything destructive. Pure at
 * the layer boundary: every filesystem primitive arrives via `context`, so the
 * decision tree is unit-testable without disk access.
 *
 * ONE unprovable path refuses the WHOLE batch (`kind: 'refused'` with the
 * FIRST offender's real reason and the honest offender count) — the caller
 * must then never reach the recycle bin and must keep the record. Provably
 * gone entries come back as `missingPaths` (exact input strings) and are the
 * caller's D-120 `filesMissing` bookkeeping; they are excluded from the trash
 * call.
 *
 * D-221 re-audit · root binding: an `ok` verdict also carries the
 * `verificationRoots` this verdict was judged against (the D-208 canonical
 * alias list), so the caller can hand them back to `trash()` as its
 * `expectedCanonicalRoots` — the executor then verifies root IDENTITY against
 * the pre-flight record instead of re-deriving the roots at execution time.
 * A `refused` verdict carries no roots: nothing may execute behind it.
 */
export async function preflightTrashPaths(
  paths: readonly string[],
  context: TrashPreflightContext,
): Promise<TrashPreflightVerdict> {
  // D-208: the verdicts compare realpath RESOLUTIONS — give them the string
  // roots plus their canonical aliases so an 8.3 short-name / reparse-point
  // root form does not refuse legitimate files.
  const verificationRoots = await canonicalContainmentRoots(context.roots, context.realpath);
  const missingPaths: string[] = [];
  let refusedReason: string | null = null;
  let refusedCount = 0;
  for (const path of paths) {
    const entry = await preflightOnePath(path, context, verificationRoots);
    if (entry.kind === 'refused') {
      refusedReason ??= entry.reason;
      refusedCount += 1;
    } else if (entry.kind === 'missing') {
      missingPaths.push(path);
    }
  }
  if (refusedReason !== null) {
    return { kind: 'refused', reason: refusedReason, refusedCount };
  }
  return { kind: 'ok', missingPaths, verificationRoots };
}

/**
 * D-221 re-audit · root identity re-verification (the trust-baseline half of
 * the executor backstop). `expectedCanonicalRoots` is the pre-flight verdict's
 * `verificationRoots` passed back verbatim — the canonical root list the
 * verdict was judged against. `roots` is the same string-root list the caller
 * gave the pre-flight (both wired callers pass it to both calls).
 *
 * The naive "re-realpath every recorded entry" cannot distinguish a root that
 * was CONFIRMED by realpath at pre-flight and has since been swapped / deleted
 * from a root that NEVER resolved at pre-flight: `canonicalContainmentRoots`
 * keeps the string form of an unresolvable root as comparison-only evidence
 * (a request's `tempDir` legitimately may not exist on disk yet — it is still
 * a judging root). Requiring the latter to resolve would refuse every
 * legitimate batch whose record names a not-yet-created directory. The check
 * therefore re-derives EXACTLY what the pre-flight derived — same primitive,
 * same string roots — and compares it against the recorded baseline:
 *
 *   - any RE-DERIVED entry the pre-flight never recorded -> the baseline moved:
 *     a root swapped identity (e.g. replaced by a junction pointing elsewhere)
 *     -> refuse (identity). Post-fix review precision note: only a NEWLY
 *     derived entry whose normalized identity differs from the baseline refuses
 *     here; a same-identity benign creation (e.g. the tempDir being mkdir-ed
 *     between pre-flight and trash) re-derives to an already-recorded string
 *     form and does NOT refuse.
 *   - a RECORDED entry the re-derivation can no longer produce -> only a
 *     confirmed realpath ALIAS can go missing (string forms always re-derive):
 *     the root that used to resolve to it is gone / dangling / unreadable.
 *     Diagnosed at the recorded form itself:
 *       ENOENT / ENOTDIR -> refuse (D-203: an unresolvable confirmed root can
 *       prove ownership of nothing beneath it — never "missing");
 *       anything else (EACCES / ELOOP / …) -> refuse, fail-closed;
 *       resolves but the alias still no longer derives -> the root moved away
 *       while the old target persists -> refuse (identity).
 *   - everything re-derives -> the trust baseline is intact; the per-entry
 *     re-validation judges against the RECORDED list, not the re-derived one.
 *
 * Comparison is by `normalizedForContainment` (D-208: an 8.3 short-name root
 * resolving to its long-form alias is the SAME directory, not drift).
 *
 * `roots` omitted (undefined — no wired caller does this): nothing to
 * re-derive from, so every recorded form is treated as pre-flight-confirmed
 * and re-checked strictly (ENOENT refuses). Defensive fail-closed corner.
 *
 * Returns the refusal reason for the WHOLE batch, or `null` when the recorded
 * baseline still reproduces exactly.
 */
const ROOT_IDENTITY_CHANGED_REASON = '回收前复检发现输出根目录身份已变化，已拒绝移入回收站';
const ROOT_GONE_REASON = '回收前复检发现输出根目录已消失或悬空（无法解析真实路径），已拒绝移入回收站';

function rootUnresolvableReason(error: unknown): string {
  return `回收前复检无法解析输出根目录真实路径（${errnoDetail(error)}），已拒绝移入回收站`;
}

export async function verifyBoundRootIdentity(
  expectedCanonicalRoots: readonly string[],
  roots: readonly string[] | undefined,
  realpath: (path: string) => Promise<string>,
): Promise<string | null> {
  const recorded = new Set<string>();
  for (const root of expectedCanonicalRoots) {
    const normalized = normalizedForContainment(root);
    if (normalized !== null) recorded.add(normalized);
  }
  if (roots === undefined) {
    // Defensive corner: no string roots to re-derive from — strict per-form.
    for (const root of expectedCanonicalRoots) {
      let real: string;
      try {
        real = await realpath(root);
      } catch (error) {
        const code = errnoOf(error);
        return code === 'ENOENT' || code === 'ENOTDIR' ? ROOT_GONE_REASON : rootUnresolvableReason(error);
      }
      const normalizedReal = normalizedForContainment(real);
      if (normalizedReal === null || !recorded.has(normalizedReal)) {
        return ROOT_IDENTITY_CHANGED_REASON;
      }
    }
    return null;
  }
  // One canonical-alias re-derivation per BATCH (the same call shape the
  // unbound legacy path makes — no extra primitive per entry).
  const derived = await canonicalContainmentRoots(roots, realpath);
  const derivedSet = new Set<string>();
  for (const entry of derived) {
    const normalized = normalizedForContainment(entry);
    if (normalized === null || !recorded.has(normalized)) {
      // A resolution the pre-flight never confirmed: never judge containment
      // under the NEW identity — refuse the whole batch instead.
      return ROOT_IDENTITY_CHANGED_REASON;
    }
    derivedSet.add(normalized);
  }
  for (const root of expectedCanonicalRoots) {
    const normalized = normalizedForContainment(root);
    if (normalized === null || derivedSet.has(normalized)) continue;
    // A recorded form the re-derivation can no longer produce — a confirmed
    // alias whose root stopped resolving to it. Diagnose at the recorded form.
    try {
      await realpath(root);
    } catch (error) {
      const code = errnoOf(error);
      return code === 'ENOENT' || code === 'ENOTDIR' ? ROOT_GONE_REASON : rootUnresolvableReason(error);
    }
    // The recorded form itself still resolves, but the root that used to
    // resolve to it no longer does — the resolution target moved.
    return ROOT_IDENTITY_CHANGED_REASON;
  }
  return null;
}
