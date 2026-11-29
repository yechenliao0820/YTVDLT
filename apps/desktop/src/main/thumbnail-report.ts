/**
 * thumbnail-report — the operation-report shapes of the cover cache (P8 8B,
 * D-307).
 *
 * Extracted VERBATIM from `thumbnail-cache.ts`: the prune report and the
 * D-258 cover-purge report. The state machine builds the values; this module
 * only owns the shapes and the empty-report factory. `thumbnail-cache.ts`
 * re-exports both types so every existing consumer (`m5-channels.ts` and the
 * test suites) keeps importing from the same path.
 */

export interface ThumbnailPruneReport {
  readonly ok: boolean;
  readonly reason: string;
  readonly filesBefore: number;
  readonly bytesBefore: number;
  readonly filesAfter: number;
  readonly bytesAfter: number;
  readonly freedBytes: number;
  readonly removed: number;
  readonly failed: number;
  readonly removedByReason: Readonly<Record<'purge-pending' | 'lost-reference' | 'expired' | 'over-budget', number>>;
  readonly truncated: boolean;
  readonly lastPrunedAt: string | null;
}

/**
 * What `purgeCovers()` reports to the caller (the close / quit path). The
 * accounting is complete (D-258): every name the exclusivity rule identified
 * is either recycled, honestly reported as still owed, kept because a
 * reference appeared after the proof, or deferred to the next prune pass —
 * `marked === removed + failed + keptReferenced + deferred` always holds.
 */
export interface ThumbnailCoverPurgeReport {
  /** Cover names the exclusivity rule identified for the given task ids. */
  readonly marked: number;
  /** Names actually handed to the recycle bin in this pass. */
  readonly removed: number;
  /**
   * Names that still owe a recycle after this pass because THIS pass could not
   * do it: the recycle-bin port was absent, a trash call failed / refused, or
   * (D-258) the `purgePending` marker could not be written so the deletion was
   * skipped. They stay in the index for the next prune pass — bytes are never
   * touched without their marker.
   */
  readonly failed: number;
  /**
   * D-258: names skipped at DELETE time because a reference outside the purge
   * appeared after the exclusivity proof (another task or a live task
   * re-ensured the cover). Their stale marker is cleared and the regular
   * retention rules own them again.
   */
  readonly keptReferenced: number;
  /**
   * D-258: names beyond this pass's `pruneBatch` cap. They stay marked and the
   * next prune pass (boot included, switch-independent) continues the recycle —
   * the same truncate semantics as `planThumbnailPrune`.
   */
  readonly deferred: number;
}

export function emptyReport(reason: string, lastPrunedAt: string | null): ThumbnailPruneReport {
  return {
    ok: false, reason,
    filesBefore: 0, bytesBefore: 0, filesAfter: 0, bytesAfter: 0, freedBytes: 0,
    removed: 0, failed: 0,
    removedByReason: { 'purge-pending': 0, 'lost-reference': 0, expired: 0, 'over-budget': 0 },
    truncated: false, lastPrunedAt,
  };
}
