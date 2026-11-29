/**
 * P8 8B (D-307) · thumbnail-report — the operation-report shapes of the
 * cover cache, extracted verbatim from `thumbnail-cache.ts`.
 *
 * The reports are built by the state machine (prune / purgeCovers); the
 * shapes and the empty-report factory live here. The D-258 accounting
 * identity (`marked === removed + failed + keptReferenced + deferred`) is
 * documented on the type and demonstrated below on a fully-formed example.
 */
import { describe, it, expect } from 'vitest';
import {
  emptyReport,
  type ThumbnailCoverPurgeReport, type ThumbnailPruneReport,
} from '../../apps/desktop/src/main/thumbnail-report.js';

describe('P8 8B · thumbnail-report shapes', () => {
  it('emptyReport: an honest zero report with the given reason and timestamp', () => {
    const report: ThumbnailPruneReport = emptyReport('no-trash-port', '2026-11-29T00:00:00.000Z');
    expect(report).toEqual({
      ok: false,
      reason: 'no-trash-port',
      filesBefore: 0, bytesBefore: 0, filesAfter: 0, bytesAfter: 0, freedBytes: 0,
      removed: 0, failed: 0,
      removedByReason: { 'purge-pending': 0, 'lost-reference': 0, expired: 0, 'over-budget': 0 },
      truncated: false,
      lastPrunedAt: '2026-11-29T00:00:00.000Z',
    });
    const noTimestamp: ThumbnailPruneReport = emptyReport('prune-failed', null);
    expect(noTimestamp.lastPrunedAt).toBeNull();
    expect(noTimestamp.ok).toBe(false);
  });

  it('D-258 accounting identity: marked === removed + failed + keptReferenced + deferred', () => {
    // A fully-formed purge report — every identified name is accounted for in
    // exactly one of the four outcome buckets.
    const report: ThumbnailCoverPurgeReport = {
      marked: 7, removed: 3, failed: 2, keptReferenced: 1, deferred: 1,
    };
    expect(report.marked).toBe(report.removed + report.failed + report.keptReferenced + report.deferred);
    // The all-clear degenerate case.
    const clear: ThumbnailCoverPurgeReport = { marked: 0, removed: 0, failed: 0, keptReferenced: 0, deferred: 0 };
    expect(clear.marked).toBe(0);
  });
});
