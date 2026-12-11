/**
 * D-345 · integration: one task, two streams, the full lifecycle.
 *
 * Replays the exact wire sequence a merged `bestvideo+bestaudio` download
 * produces — video 0→100, audio 0→40→100, merging, postprocess, verifying,
 * completed — through the REAL TaskQueue, then projects the record the way the
 * settings/queue DTO does. No network, no process, no third-party site.
 */
import { describe, it, expect } from 'vitest';
import { HistoryStore, TaskQueue } from '@ytvdlt/core';
import type {
  DownloadEngine, DownloadRequest, EngineEvent, MediaInfo, TaskRecord,
} from '@ytvdlt/shared';
import { toTaskListItem } from '../../apps/desktop/src/main/m5-contracts.js';
import { createInMemoryPorts } from '../unit/helpers/in-memory-ports.js';

const artifact = 'C:/out/t1.mp4';

const mediaInfo = (): MediaInfo => ({
  id: 'fixture', title: 'fixture', uploader: 'chan', uploader_id: null, duration: 10,
  thumbnail: null, webpage_url: 'http://127.0.0.1:1/fixture.mp4', extractor_key: 'generic',
  description: null, upload_date: null, ext: 'mp4',
  formats: [{ format_id: '0', ext: 'mp4', width: 320, height: 240, vcodec: 'h264', acodec: 'aac', filesize: 1, filesize_approx: null, tbr: 1, fps: 25, format_note: null }],
  subtitles: {}, automatic_captions: {}, chapters: null, _type: 'video',
});

const request: DownloadRequest = {
  taskId: 't1', url: 'https://example.org/v',
  format: { quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null, extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto', audioFormat: null, audioMultistreams: false },
  subtitle: { enabled: false, languages: 'en.*', autoCaptions: false, skipTranslated: true, convertTo: 'none', embed: false, keepSubtitleFile: false },
  paths: { videoDir: 'C:/out', audioDir: 'C:/out', commandDir: 'C:/cmd', privateMode: false, subdirByExtractor: false, subdirByPlaylist: false, outputTemplate: '%(title)s.%(ext)s', tempDir: 'C:/temp' },
  network: { rateLimit: null, proxy: null, cookiesFile: null, userAgent: null, ipv4Only: false, concurrentFragments: null, aria2cPath: null },
  advanced: { sponsorblockRemove: null, downloadSections: null, splitChapters: false, customTitle: null, debug: false, downloadArchive: null, customCommand: null },
};

const record: TaskRecord = {
  id: 't1', url: 'https://example.org/v', kind: 'video', state: 'Idle',
  createdAt: '2026-11-05T00:00:00.000Z', updatedAt: '2026-11-05T00:00:00.000Z',
  mediaInfo: null, request, artifacts: [], lastPercent: null,
  error: null, privateMode: false, postprocessed: false,
};

const PLAN = [
  { streamId: '137', kind: 'video' as const, formatId: '137', totalBytes: 1000, totalBytesEstimate: null },
  { streamId: '140', kind: 'audio' as const, formatId: '140', totalBytes: 200, totalBytesEstimate: null },
];

const line = (formatId: string, kind: 'video' | 'audio', percent: number, downloaded: number, total: number): EngineEvent => ({
  type: 'progress', taskId: 't1', percent, downloadedBytes: downloaded, totalBytes: total,
  totalBytesEstimate: null, speedBps: 2_000_000, etaSec: 30, rawLine: 'YTVDLT|…',
  stream: { streamId: formatId, kind, formatId }, expectedStreams: PLAN,
});

/** Video 0→30→70→100, audio 0→40→100, then merge → postprocess → verify. */
const SEQUENCE: readonly EngineEvent[] = [
  line('137', 'video', 0, 0, 1000),
  line('137', 'video', 30, 300, 1000),
  line('137', 'video', 70, 700, 1000),
  line('137', 'video', 100, 1000, 1000),
  line('140', 'audio', 0, 0, 200),
  line('140', 'audio', 40, 80, 200),
  line('140', 'audio', 100, 200, 200),
  { type: 'stage', taskId: 't1', stage: 'merging' },
  { type: 'stage', taskId: 't1', stage: 'postprocess' },
];

function engine(): DownloadEngine {
  return {
    async version() { return 'fake'; },
    async probe() { return mediaInfo(); },
    async probePlaylist() { throw new Error('unused'); },
    download(req: DownloadRequest, onEvent) {
      let settled = false;
      queueMicrotask(() => {
        if (settled) return;
        for (const event of SEQUENCE) onEvent(event);
        onEvent({ type: 'completed', taskId: req.taskId, artifacts: [{ taskId: req.taskId, path: artifact, kind: 'video', sizeBytes: 1200 }] });
      });
      return { pid: 1, async cancel() { settled = true; return true; } };
    },
    async selfUpdate() {
      return { fromVersion: '', toVersion: '', channel: 'stable', changed: false };
    },
  };
}

const tick = (ms = 80): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

describe('D-345 · multi-stream lifecycle', () => {
  it('keeps each stream independent, weights the total, and never completes early', async () => {
    const mem = createInMemoryPorts();
    mem.state.files.set(artifact, 'bytes');
    const history = new HistoryStore({ ports: mem.ports });
    const seen: EngineEvent[] = [];
    const queue = new TaskQueue({
      ports: mem.ports,
      engine: engine(),
      verifier: {
        async verify() {
          return {
            taskId: 't1', artifacts: [artifact], postprocessed: false,
            criteria: [{ id: 'C1' as const, status: 'PASS' as const, detail: 'ok' }],
            ok: true, failureCode: null, durationMs: 1,
          };
        },
      },
      history,
      jsRuntimePath: 'C:/runtime/node.exe',
      persistIntervalMs: 0,
    });
    queue.onEvent((event) => seen.push(event as EngineEvent));

    await queue.enqueue(record);
    await tick();

    const task = queue.get('t1');
    expect(task?.state).toBe('Completed');
    expect(task?.streams).toHaveLength(2);
    expect(task?.streams?.map((stream) => (stream as { streamId: string }).streamId)).toEqual(['137', '140']);
    expect(task?.streams?.every((stream) => (stream as { status: string }).status === 'complete')).toBe(true);
    expect(task?.overallPercent).toBe(100);
    expect(task?.overallTotalBytes).toBe(1200);
    // The task percent is never a per-stream value renamed.
    expect(task?.lastPercent).toBe(100);
    expect(task?.lastStage).toBe('verifying');

    // The progress lines carry `downloading`; the stage events below must stay
    // forward-only even though a SECOND stream also reported `downloading`
    // (D-115's monotonic rule still holds with two streams).
    const stages = seen.filter((event) => (event as { type: string }).type === 'stage')
      .map((event) => (event as { stage: string }).stage);
    expect(stages).toEqual(['merging', 'postprocess', 'verifying']);
    expect(history.keys()).toHaveLength(1);
  });

  it('projects ONE bar value (task %) plus the stream rows in the DTO', async () => {
    const mem = createInMemoryPorts();
    mem.state.files.set(artifact, 'bytes');
    const queue = new TaskQueue({
      ports: mem.ports,
      engine: engine(),
      verifier: {
        async verify() {
          return {
            taskId: 't1', artifacts: [artifact], postprocessed: false,
            criteria: [{ id: 'C1' as const, status: 'PASS' as const, detail: 'ok' }],
            ok: true, failureCode: null, durationMs: 1,
          };
        },
      },
      history: new HistoryStore({ ports: mem.ports }),
      jsRuntimePath: 'C:/runtime/node.exe',
      persistIntervalMs: 0,
    });
    await queue.enqueue(record);
    await tick();

    const dto = toTaskListItem(queue.get('t1') as TaskRecord);
    expect(dto.percent).toBe(100);
    expect(dto.streamPercent).toBe(100);
    expect(dto.streamMode).toBe('exact');
    expect(dto.streams?.map((stream) => stream.kind)).toEqual(['video', 'audio']);
    // One bar: the DTO carries exactly one `percent`; the streams are detail.
    expect(Object.keys(dto).filter((key) => key === 'percent')).toHaveLength(1);
  });
});
