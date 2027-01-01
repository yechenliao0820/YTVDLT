/**
 * L2 `pause-resume-local` (D-383 特别测试): REAL bundled yt-dlp against the
 * 127.0.0.1 fixture server.
 *
 * The SAME video is downloaded twice:
 *   A) straight through to completion (baseline);
 *   B) paused mid-transfer, resumed with the same taskId/tempDir.
 * The resumed output must be byte-identical to the baseline (same SHA-256 as
 * the fixture manifest) and must pass the same ArtifactVerifier gate.
 */
import { describe, it, expect } from 'vitest';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { startMockServer } from '../helpers/mock-server.js';
import {
  createL2Context, buildRequest, makeRecord, waitFor, FIXTURE, FIXTURE_MANIFEST,
} from '../helpers/l2-harness.js';

const manifest = JSON.parse(await readFile(FIXTURE_MANIFEST, 'utf8'));
// This yt-dlp build flushes its `.part` in ~256 KiB blocks (observed: the on-disk
// size steps 0 -> 261120 -> ... while progress climbs). The 308 KB fixture is
// throttled slowly so that by the pause point (>= 90 %) the first 261120-byte
// block is on disk and the remaining ~45 KB still takes over a second — enough
// for taskkill to land mid-transfer without racing completion.
const RATE = 20_000;
const PAUSE_AT_PERCENT = 90;

const expectedManifest = {
  sha256: manifest.sha256, sizeBytes: manifest.sizeBytes, durationSec: manifest.durationSec,
  videoCodec: manifest.videoCodec, audioCodec: manifest.audioCodec,
  expectedFormat: manifest.expectedFormat ?? null, c8Golden: null,
};

async function listPartFiles(dir: string): Promise<Array<{ path: string; size: number }>> {
  const out: Array<{ path: string; size: number }> = [];
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await listPartFiles(full));
    else if (entry.name.endsWith('.part') || entry.name.endsWith('.ytdl')) {
      out.push({ path: full, size: (await stat(full)).size });
    }
  }
  return out;
}

describe('pause-resume-local · real yt-dlp full vs paused+resumed output', () => {
  it('pause keeps the partial data, resume uses the same task and byte-identical output', async () => {
    // A) baseline full download.
    const baseline = await createL2Context('pause-baseline', expectedManifest);
    const serverA = await startMockServer(FIXTURE, { rateBytesPerSec: RATE });
    let baselineSha = '';
    try {
      const req = buildRequest('baseline-1', serverA.url, baseline);
      await baseline.queue.enqueue(makeRecord(req));
      await waitFor(() => baseline.queue.get(req.taskId)?.state === 'Completed', 120_000, 'baseline Completed');
      const record = baseline.queue.get(req.taskId);
      const artifact = record?.artifacts[0] ?? '';
      baselineSha = await baseline.ports.hash.sha256File(artifact);
      expect(baselineSha).toBe(manifest.sha256);
    } finally {
      await serverA.close();
      await baseline.cleanup();
    }

    // B) paused mid-transfer, then resumed.
    const pausedRun = await createL2Context('pause-resumed', expectedManifest);
    const serverB = await startMockServer(FIXTURE, { rateBytesPerSec: RATE });
    try {
      const req = buildRequest('resume-1', serverB.url, pausedRun);
      await pausedRun.queue.enqueue(makeRecord(req));
      // Wait until the flushed 256 KiB block is on disk (>= 90 % ≈ 277 KB) but
      // the transfer has not completed yet.
      await waitFor(() => {
        const p = pausedRun.events.find((e) => e.type === 'progress'
          && (e.percent ?? 0) >= PAUSE_AT_PERCENT && (e.percent ?? 0) < 100);
        return p !== undefined;
      }, 90_000, 'mid-transfer progress');
      const recordBeforePause = pausedRun.queue.get(req.taskId);
      expect(recordBeforePause?.state).toBe('Running');

      await pausedRun.queue.pause(req.taskId);
      const pausedRecord = pausedRun.queue.get(req.taskId);
      expect(pausedRecord?.state).toBe('Paused');
      expect(pausedRecord?.error).toBeNull();
      expect(pausedRun.queue.activeTaskIds).not.toContain(req.taskId);
      // Not a cancel / not history.
      expect((await pausedRun.history.query({})).length).toBe(0);

      // Partial data survived in the SAME per-task temp dir.
      const parts = await listPartFiles(pausedRun.tempDir);
      expect(parts.length).toBeGreaterThan(0);
      expect(parts.some((entry) => entry.size > 0)).toBe(true);

      // Resume: same taskId / request / tempDir, engine reports fresh progress.
      const requestBefore = JSON.stringify(pausedRun.queue.get(req.taskId)?.request);
      await pausedRun.queue.resume(req.taskId);
      await waitFor(() => pausedRun.queue.get(req.taskId)?.state === 'Completed', 120_000, 'resumed Completed');

      const done = pausedRun.queue.get(req.taskId);
      expect(done?.id).toBe(req.taskId);
      expect(JSON.stringify(done?.request)).toBe(requestBefore);
      expect(done?.state).toBe('Completed');
      expect(done?.error).toBeNull();
      expect(done?.artifacts).toHaveLength(1);
      // Same verified output as the uninterrupted baseline.
      const resumedSha = await pausedRun.ports.hash.sha256File(done?.artifacts[0] ?? '');
      expect(resumedSha).toBe(baselineSha);
      expect(resumedSha).toBe(manifest.sha256);
      // History written exactly once, for the one completed run.
      const history = await pausedRun.history.query({});
      expect(history).toHaveLength(1);
      expect(history[0]?.videoPath).toBe(done?.artifacts[0]);
      // No duplicate final artifacts in the output directory.
      const outFiles = (await readdir(pausedRun.outDir)).filter((name) => !name.endsWith('.part'));
      expect(outFiles.filter((name) => name.includes('fixture'))).toHaveLength(1);
    } finally {
      await serverB.close();
      await pausedRun.cleanup();
    }
  }, 240_000);
});
