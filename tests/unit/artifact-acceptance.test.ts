/**
 * P8 8A (D-306) · artifact-acceptance — the pure decision core of the D-184
 * containment main gate, extracted verbatim from `TaskQueue.acceptContainedArtifacts`.
 *
 * The class-level integration (gate wired into the run, record transition,
 * logSink WARNING line) stays pinned in task-queue-containment.test.ts; here
 * the VERDICT itself is exercised directly: trusted-roots split, warning
 * payload shape (capped paths) and the all-rejected refusal error.
 */
import { describe, it, expect } from 'vitest';
import { evaluateArtifactAcceptance } from '@ytvdlt/core';

const paths = {
  videoDir: 'C:/Videos', audioDir: 'C:/Music', tempDir: 'C:/temp/t1',
};

describe('P8 8A · evaluateArtifactAcceptance (D-184 main gate, pure core)', () => {
  it('accepts every path when all manifest paths sit inside the request roots', () => {
    const verdict = evaluateArtifactAcceptance('t1', paths, [
      'C:/Videos/clip.mp4',
      'C:/Music/song.mp3',
      'C:/temp/t1/manifest.ytdl',
      'c:\\videos\\sub\\dup (1).mp4', // Windows case/slash-insensitive root match
    ]);
    expect(verdict.kept).toHaveLength(4);
    expect(verdict.rejected).toEqual([]);
    expect(verdict.outsideRootsWarning).toBeNull();
    expect(verdict.refusalError).toBeNull();
  });

  it('rejects outside paths with a warning payload and keeps the rest', () => {
    const verdict = evaluateArtifactAcceptance('t1', paths, [
      'C:/Videos/clip.mp4',
      'D:/elsewhere/clip.mp4',
    ]);
    expect(verdict.kept).toEqual(['C:/Videos/clip.mp4']);
    expect(verdict.rejected).toEqual(['D:/elsewhere/clip.mp4']);
    expect(verdict.outsideRootsWarning).toEqual({
      taskId: 't1', rejected: 1, paths: ['D:/elsewhere/clip.mp4'],
    });
    expect(verdict.refusalError).toBeNull();
  });

  it('caps the warning paths at 10 and marks the truncation', () => {
    const rejected = Array.from({ length: 12 }, (_, index) => `E:/far/${index}.mp4`);
    const verdict = evaluateArtifactAcceptance('t1', paths, ['C:/Videos/ok.mp4', ...rejected]);
    expect(verdict.outsideRootsWarning).toMatchObject({ rejected: 12, capped: 10 });
    expect(verdict.outsideRootsWarning?.paths).toHaveLength(10);
    expect(verdict.refusalError).toBeNull();
  });

  it('does not set the capped marker when the paths fit the cap', () => {
    const verdict = evaluateArtifactAcceptance('t1', paths, Array.from(
      { length: 10 }, (_, index) => `E:/far/${index}.mp4`,
    ));
    expect(verdict.outsideRootsWarning).not.toHaveProperty('capped');
    expect(verdict.outsideRootsWarning?.paths).toHaveLength(10);
  });

  it('refuses the whole run when NOTHING is acceptable (ARTIFACT_INCOMPLETE)', () => {
    const verdict = evaluateArtifactAcceptance('t1', paths, ['D:/x.mp4', 'D:/y.mp4']);
    expect(verdict.kept).toEqual([]);
    expect(verdict.refusalError).toEqual({
      code: 'ARTIFACT_INCOMPLETE',
      message: '产物路径超出任务输出目录，已拒绝入库',
      detail: 'all 2 manifest path(s) outside the task output roots; first: D:/x.mp4',
      retryable: true,
      report: 'ARTIFACT_OUTSIDE_ROOTS: 2 path(s) rejected (containment)',
    });
  });

  it('fails closed on unprovable roots — empty paths reject everything (D-193)', () => {
    const verdict = evaluateArtifactAcceptance('t1', {}, ['C:/Videos/clip.mp4']);
    expect(verdict.kept).toEqual([]);
    expect(verdict.rejected).toEqual(['C:/Videos/clip.mp4']);
    expect(verdict.refusalError).not.toBeNull();
    expect(verdict.outsideRootsWarning?.rejected).toBe(1);
  });

  it('fails closed on a volume root (not a specific root, D-193/D-211)', () => {
    const verdict = evaluateArtifactAcceptance('t1', { videoDir: 'C:/' }, ['C:/x.mp4']);
    expect(verdict.kept).toEqual([]);
    expect(verdict.refusalError?.report).toContain('ARTIFACT_OUTSIDE_ROOTS');
  });
});
