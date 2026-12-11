/**
 * D-345 · the queue publishes per-stream state and a byte-weighted task percent.
 *
 * These cases drive the REAL `TaskQueue` with a scripted engine (no network, no
 * process) and read the record the queue itself would hand to the UI:
 *   - two streams → `exact` mode, weighted total, hand-over keeps the first;
 *   - one stream at 100% never completes the task (the state machine decides);
 *   - an estimated size degrades the mode instead of inventing a total;
 *   - restart() clears the previous run's streams (D-107 parity).
 */
import { describe, it, expect } from 'vitest';
import { HistoryStore, TaskQueue } from '@ytvdlt/core';
import type {
  DownloadEngine, DownloadRequest, EngineEvent, MediaInfo, TaskRecord,
} from '@ytvdlt/shared';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';

const artifactFor = (taskId: string): string => `C:/out/${taskId}.mp4`;

const mediaInfo = (): MediaInfo => ({
  id: 'fixture', title: 'fixture', uploader: 'chan', uploader_id: null, duration: 10,
  thumbnail: null, webpage_url: 'http://127.0.0.1:1/fixture.mp4', extractor_key: 'generic',
  description: null, upload_date: null, ext: 'mp4',
  formats: [{ format_id: '0', ext: 'mp4', width: 320, height: 240, vcodec: 'h264', acodec: 'aac', filesize: 1, filesize_approx: null, tbr: 1, fps: 25, format_note: null }],
  subtitles: {}, automatic_captions: {}, chapters: null, _type: 'video',
});

const request = (taskId: string): DownloadRequest => ({
  taskId, url: 'https://example.org/v',
  format: { quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null, extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto', audioFormat: null, audioMultistreams: false },
  subtitle: { enabled: false, languages: 'en.*', autoCaptions: false, skipTranslated: true, convertTo: 'none', embed: false, keepSubtitleFile: false },
  paths: { videoDir: 'C:/out', audioDir: 'C:/out', commandDir: 'C:/cmd', privateMode: false, subdirByExtractor: false, subdirByPlaylist: false, outputTemplate: '%(title)s.%(ext)s', tempDir: 'C:/temp' },
  network: { rateLimit: null, proxy: null, cookiesFile: null, userAgent: null, ipv4Only: false, concurrentFragments: null, aria2cPath: null },
  advanced: { sponsorblockRemove: null, downloadSections: null, splitChapters: false, customTitle: null, debug: false, downloadArchive: null, customCommand: null },
});

const record = (taskId: string): TaskRecord => ({
  id: taskId, url: 'https://example.org/v', kind: 'video', state: 'Idle',
  createdAt: '2026-11-05T00:00:00.000Z', updatedAt: '2026-11-05T00:00:00.000Z',
  mediaInfo: null, request: request(taskId), artifacts: [], lastPercent: null,
  error: null, privateMode: false, postprocessed: false,
});

const PLAN = [
  { streamId: '137', kind: 'video' as const, formatId: '137', totalBytes: 900, totalBytesEstimate: null },
  { streamId: '140', kind: 'audio' as const, formatId: '140', totalBytes: 100, totalBytesEstimate: null },
];

/**
 * Scripted engine: replays `lines` on the FIRST run only, then either finishes
 * with an artifact or hangs. `emitted` tells the test whether the retry path
 * really started a fresh (silent) run.
 */
function scriptedEngine(
  lines: readonly EngineEvent[],
  finish: 'complete' | 'fail' | 'hang',
): DownloadEngine {
  let calls = 0;
  return {
    async version() { return 'fake'; },
    async probe() { return mediaInfo(); },
    async probePlaylist() { throw new Error('unused'); },
    download(req: DownloadRequest, onEvent) {
      calls += 1;
      const first = calls === 1;
      let settled = false;
      queueMicrotask(() => {
        if (settled) return;
        if (first) for (const line of lines) onEvent(line);
        if (finish === 'hang') return;
        if (finish === 'fail') {
          onEvent({
            type: 'failed',
            taskId: req.taskId,
            error: {
              code: 'UNKNOWN' as never, message: 'scripted failure', detail: '',
              retryable: true, report: '',
            },
          });
          return;
        }
        onEvent({
          type: 'completed',
          taskId: req.taskId,
          artifacts: [{ taskId: req.taskId, path: artifactFor(req.taskId), kind: 'video', sizeBytes: 1000 }],
        });
      });
      return { pid: 1, async cancel() { settled = true; return true; } };
    },
    async selfUpdate() {
      return { fromVersion: '', toVersion: '', channel: 'stable', changed: false };
    },
  };
}

const progressLine = (
  formatId: string,
  kind: 'video' | 'audio',
  percent: number,
  downloadedBytes: number,
  totalBytes: number,
  expectedStreams = PLAN,
): EngineEvent => ({
  type: 'progress', taskId: 't1', percent, downloadedBytes,
  totalBytes, totalBytesEstimate: null, speedBps: 1000, etaSec: 3, rawLine: 'YTVDLT|…',
  stream: { streamId: formatId, kind, formatId },
  expectedStreams,
});

function harness(lines: readonly EngineEvent[], finish: 'complete' | 'fail' | 'hang' = 'hang') {
  const mem = createInMemoryPorts();
  mem.state.files.set(artifactFor('t1'), 'bytes');
  const history = new HistoryStore({ ports: mem.ports });
  const queue = new TaskQueue({
    ports: mem.ports,
    engine: scriptedEngine(lines, finish),
    verifier: {
      async verify() {
        return {
          taskId: 't1', artifacts: [artifactFor('t1')], postprocessed: false,
          criteria: [{ id: 'C1' as const, status: 'PASS' as const, detail: 'ok' }],
          ok: true, failureCode: null, durationMs: 1,
        };
      },
    },
    history,
    jsRuntimePath: 'C:/runtime/node.exe',
    persistIntervalMs: 0,
  });
  return { queue, history, mem };
}

const tick = (ms = 40): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

describe('D-345 · queue publishes stream state', () => {
  it('video 100% → audio 0%: keeps the finished stream and reports 90% overall', async () => {
    const { queue } = harness([
      progressLine('137', 'video', 42, 378, 900),
      progressLine('137', 'video', 100, 900, 900),
      progressLine('140', 'audio', 0, 0, 100),
    ]);
    await queue.enqueue(record('t1'));
    await tick();

    const task = queue.get('t1');
    expect(task?.state).toBe('Running');
    expect(task?.streamMode).toBe('exact');
    expect(task?.overallPercent).toBe(90);
    expect(task?.overallDownloadedBytes).toBe(900);
    expect(task?.overallTotalBytes).toBe(1000);
    expect(task?.streams?.map((stream) => [stream.streamId, stream.status, stream.downloadedBytes]))
      .toEqual([['137', 'complete', 900], ['140', 'downloading', 0]]);
    // The legacy field keeps its old meaning: the CURRENT stream's percent.
    expect(task?.lastPercent).toBe(0);
    await queue.cancel('t1');
  });

  it('a single stream at 100% does not complete the task', async () => {
    const { queue } = harness([progressLine('137', 'video', 100, 900, 900)]);
    await queue.enqueue(record('t1'));
    await tick();
    const task = queue.get('t1');
    expect(task?.state).toBe('Running');
    expect(task?.overallPercent).toBe(90);
    await queue.cancel('t1');
  });

  it('degrades (no overall percent) when an expected size is only an estimate', async () => {
    const estimatePlan = [
      { streamId: '137', kind: 'video' as const, formatId: '137', totalBytes: 900, totalBytesEstimate: null },
      { streamId: '140', kind: 'audio' as const, formatId: '140', totalBytes: null, totalBytesEstimate: 100 },
    ];
    const { queue } = harness([progressLine('137', 'video', 50, 450, 900, estimatePlan)]);
    await queue.enqueue(record('t1'));
    await tick();
    const task = queue.get('t1');
    expect(task?.streamMode).toBe('degraded');
    expect(task?.overallPercent).toBeNull();
    expect(task?.streams?.[0]?.kind).toBe('video');
    await queue.cancel('t1');
  });

  it('never surfaces a stream speed as the task speed when several streams exist', async () => {
    const { queue } = harness([
      progressLine('137', 'video', 100, 900, 900),
      progressLine('140', 'audio', 10, 10, 100),
    ]);
    await queue.enqueue(record('t1'));
    await tick();
    const task = queue.get('t1');
    // The record keeps the raw observation; the DTO (m5-contracts) moves it to
    // `streamSpeedBps` and nulls the task-level field — asserted in
    // `m5-channels.test.ts` via toTaskListItem.
    expect(task?.lastSpeedBps).toBe(1000);
    expect(task?.overallPercent).toBe(91);
    await queue.cancel('t1');
  });

  it('restart() clears the previous run’s streams (D-107 parity)', async () => {
    const { queue } = harness([progressLine('137', 'video', 100, 900, 900)], 'fail');
    await queue.enqueue(record('t1'));
    await tick(60);
    expect(queue.get('t1')?.state).toBe('Error');
    expect(queue.get('t1')?.streams?.length).toBe(1);
    await queue.restart('t1');
    await tick();
    // The second run emits nothing (scriptedEngine only speaks once), so what
    // remains must be the RESET state, not the first run's rows.
    const task = queue.get('t1');
    expect(task?.streams ?? []).toEqual([]);
    expect(task?.overallPercent ?? null).toBeNull();
    await queue.cancel('t1');
  });

  it('completion still comes from the state machine, and the streams stay visible', async () => {
    const { queue, history } = harness([
      progressLine('137', 'video', 100, 900, 900),
      progressLine('140', 'audio', 100, 100, 100),
    ], 'complete');
    await queue.enqueue(record('t1'));
    await tick(80);
    const task = queue.get('t1');
    expect(task?.state).toBe('Completed');
    expect(task?.overallPercent).toBe(100);
    expect(task?.streams?.every((stream) => stream.status === 'complete')).toBe(true);
    expect(history.keys()).toHaveLength(1);
  });
});
