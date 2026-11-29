/**
 * artifact-acceptance — the pure decision core of the D-184 containment main
 * gate (P8 8A, D-306).
 *
 * Extracted VERBATIM from `TaskQueue.acceptContainedArtifacts` (task-queue.ts):
 * everything that needs no class state — the trusted-roots split and the
 * refusal/warning shapes — lives here as free functions over explicit
 * arguments. The stateful edges stay in the class owner: the `logSink`
 * WARNING write, the `record.error` assignment and the `Error` transition are
 * unchanged; the run only consumes the returned verdict.
 */
import type { AppError, DownloadRequest } from '@ytvdlt/shared';
import { splitArtifactsByRoots, trustedArtifactRoots } from '../path-resolver/containment.js';

/** Payload of the `artifact.outsideRoots` WARNING (diagnostic parity with `manifest.droppedLines`). */
export interface OutsideRootsWarning {
  taskId: string;
  rejected: number;
  /** Present only when the paths list was capped (first 10). */
  capped?: number;
  paths: string[];
}

export interface ArtifactAcceptanceVerdict {
  /** Manifest paths that are inside the request's own output roots. */
  kept: string[];
  /** Manifest paths that fell outside (or ALL of them when roots are unprovable, D-193). */
  rejected: string[];
  /** Warning payload to log — `null` when nothing was rejected. */
  outsideRootsWarning: OutsideRootsWarning | null;
  /**
   * The record error for the all-rejected case (`kept.length === 0`): the
   * owner assigns it to `record.error` and transitions the record to `Error`.
   */
  refusalError: AppError | null;
}

/**
 * D-184: split the run's manifest against the request's trusted output roots.
 *
 * D-193: a LIVE request must yield at least one specific root. `paths: {}`
 * or a volume root means the request is malformed; accepting anything under
 * empty roots would put the whole manifest into the record (the action gate
 * afterwards derives its roots from that SAME record). Fail closed here.
 */
export function evaluateArtifactAcceptance(
  taskId: string,
  requestPaths: DownloadRequest['paths'],
  artifacts: readonly string[],
): ArtifactAcceptanceVerdict {
  const trustedRoots = trustedArtifactRoots(requestPaths);
  const { kept, rejected } = trustedRoots === null
    ? { kept: [] as string[], rejected: [...artifacts] }
    : splitArtifactsByRoots(artifacts, trustedRoots);
  if (rejected.length === 0) {
    return { kept, rejected: [], outsideRootsWarning: null, refusalError: null };
  }
  // Diagnostic parity with `manifest.droppedLines`: the WARNING carries the
  // paths themselves (capped) so logs/app-*.jsonl alone explains the loss.
  const capped = rejected.slice(0, 10);
  const outsideRootsWarning: OutsideRootsWarning = {
    taskId,
    rejected: rejected.length,
    ...(rejected.length > capped.length ? { capped: capped.length } : {}),
    paths: capped,
  };
  const refusalError: AppError | null = kept.length === 0
    ? {
      code: 'ARTIFACT_INCOMPLETE',
      message: '产物路径超出任务输出目录，已拒绝入库',
      detail: `all ${rejected.length} manifest path(s) outside the task output roots; first: ${capped[0] ?? ''}`,
      retryable: true,
      report: `ARTIFACT_OUTSIDE_ROOTS: ${rejected.length} path(s) rejected (containment)`,
    }
    : null;
  return { kept, rejected, outsideRootsWarning, refusalError };
}
