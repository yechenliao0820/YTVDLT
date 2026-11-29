/**
 * subtitle-ownership — the ownership triple-check behind the D-131 embedded-
 * subtitle cleanup (P8 8A, D-306).
 *
 * Extracted VERBATIM from `task-queue.ts` as free functions over explicit
 * arguments: the per-task candidate selection (own media × non-empty language
 * × not shared with another task) and the guarded recycle + artifact filter
 * need no class state — the recycler and the cross-task sharing probe are
 * injected. The sharing probe reads the queue's OWN records map, passed by
 * reference: the mutable field stays owned by the class, nothing is copied.
 */
import type { SubtitleFileLink, TaskRecord } from '@ytvdlt/shared';
import type { resolveDownloadPlan } from '../decision/download-plan.js';
import { mediaArtifactsOf } from '../artifact-classify/index.js';
import { trustedArtifactRoots } from '../path-resolver/containment.js';

/** Windows path equality: case-insensitive, slash-insensitive. */
export function pathKeyOf(path: string): string {
  return path.replace(/\//g, '\\').toLowerCase();
}

/**
 * D-131: a second task may legitimately reference the same physical file.
 * Reads the queue's OWN records snapshot (passed by reference from the owner).
 */
export function isArtifactSharedWithOtherTasks(
  records: ReadonlyMap<string, TaskRecord>,
  path: string,
  ownId: string,
): boolean {
  const key = pathKeyOf(path);
  for (const [id, other] of records) {
    if (id === ownId) continue;
    if ((other.artifacts ?? []).some((candidate) => pathKeyOf(candidate) === key)) return true;
  }
  return false;
}

/** The seams `discardEmbeddedSubtitleArtifacts` needs (injected, testable). */
export interface SubtitleOwnershipDeps {
  /**
   * The D-131 recycle primitive (`TaskQueueDeps.recycleSubtitleFiles`).
   * Absent = the pre-D-131 behaviour (no cleanup).
   */
  readonly recycle:
    | ((paths: readonly string[], roots: readonly string[]) => Promise<readonly string[]>)
    | undefined;
  /** Cross-task sharing probe over the queue's own records (D-131). */
  readonly isShared: (path: string, ownId: string) => boolean;
}

/**
 * D-131 / D-209: after a verified download with `--embed-subs` and
 * `keepSubtitleFile=false`, drop the standalone subtitle copies that existed
 * ONLY to feed the embed — but only the ones THIS task owns.
 *
 *     a mid-path junction inside `videoDir` could make a subtitle path that
 *     looks contained resolve outside the output roots. The adapter gets the
 *     task's trusted roots and refuses the WHOLE batch when it cannot prove
 *     ownership; `null` roots mean "unprovable" and skip cleanup entirely
 *     (nothing is deleted, the artifact list is untouched).
 */
export async function discardEmbeddedSubtitleArtifacts(
  record: TaskRecord,
  artifacts: readonly string[],
  links: readonly SubtitleFileLink[],
  plan: ReturnType<typeof resolveDownloadPlan>,
  deps: SubtitleOwnershipDeps,
): Promise<{ artifacts: readonly string[]; links: readonly SubtitleFileLink[] }> {
  const unchanged = { artifacts, links };
  const recycle = deps.recycle;
  if (recycle === undefined || !plan.embedSubs || plan.keepSubtitleFile) return unchanged;
  if (links.length === 0) return unchanged;
  // D-209: fail closed when the record's own roots are unprovable. The
  // recycler must be able to re-check every path against them for real.
  const roots = trustedArtifactRoots(record.request?.paths ?? {});
  if (roots === null) return unchanged;

  const ownMedia = new Set(mediaArtifactsOf(artifacts));
  const candidates = links
    .filter((link) => ownMedia.has(link.mediaPath))
    .filter((link) => link.language !== '')
    .filter((link) => !deps.isShared(link.path, record.id))
    .map((link) => link.path);
  if (candidates.length === 0) return unchanged;

  let removed: readonly string[];
  try {
    removed = await recycle(candidates, roots);
  } catch {
    // Cleanup is cosmetic; the verified media is already on disk.
    return unchanged;
  }
  const removedKeys = new Set(removed.map(pathKeyOf));
  if (removedKeys.size === 0) return unchanged;
  return {
    artifacts: artifacts.filter((path) => !removedKeys.has(pathKeyOf(path))),
    links: links.filter((link) => !removedKeys.has(pathKeyOf(link.path))),
  };
}
