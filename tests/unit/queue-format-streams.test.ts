/**
 * D-345 · `queue-format.js` copy rules, exercised directly (import route, so the
 * coverage provider sees them). The page-level tests cover the painted result;
 * these cover the branches a DOM harness never reaches (missing totals, ETA
 * absent, single-stream rows, every `cardText` mode).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installUiGlobals, loadUiModule, type UiGlobals } from './helpers/ui-harness.js';

let globals: UiGlobals;
let format: {
  transferParts: (task: unknown) => string[];
  progressText: (task: unknown) => string;
  unknownProgressText: (task: unknown) => string;
  cardText: (task: unknown, mode: string) => string;
  stageText: (stage: string) => string;
  streamRows: (task: unknown) => string[];
};

beforeAll(async () => {
  globals = installUiGlobals();
  await loadUiModule('app-shell.js', globals);
  await loadUiModule('pages/queue/queue-model.js', globals);
  await loadUiModule('pages/queue/queue-format.js', globals);
  const factory = globals.window.YTVDLTQueueFormat as (ctx: unknown) => typeof format;
  format = factory({ t: (key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ''}` });
});

afterAll(() => {
  globals?.restore();
});

const stream = (patch: Record<string, unknown> = {}) => ({
  streamId: '137', kind: 'video', formatId: '137', percent: 50, status: 'downloading',
  downloadedBytes: 500, totalBytes: 1000, ...patch,
});

const task = (patch: Record<string, unknown> = {}) => ({
  id: 't1', state: 'Running', percent: 40, streamPercent: 40, streamMode: 'exact',
  streams: [stream(), stream({ streamId: '140', kind: 'audio', formatId: '140' })],
  downloadedBytes: 400, totalBytes: null, speed: 0, eta: null,
  streamSpeed: 0, streamEta: null,
  overallDownloadedBytes: 400, overallTotalBytes: null,
  ...patch,
});

describe('D-345 · transferParts branches', () => {
  it('downloaded bytes without a total fall back to the single-value label', () => {
    const parts = format.transferParts(task());
    expect(parts.some((part) => part.startsWith('queue.card.downloaded'))).toBe(true);
    expect(parts.some((part) => part.startsWith('queue.card.size'))).toBe(false);
  });

  it('a multi-stream task uses the stream speed with an explicit label, and no ETA when unknown', () => {
    const parts = format.transferParts(task({ streamSpeed: 2_000_000, streamEta: 8 }));
    expect(parts.some((part) => part.startsWith('queue.card.currentSpeed'))).toBe(true);
    expect(parts.some((part) => part.startsWith('queue.card.currentEta'))).toBe(true);

    const noEta = format.transferParts(task({ streamSpeed: 2_000_000, streamEta: null }));
    expect(noEta.some((part) => part.startsWith('queue.card.currentEta'))).toBe(false);
  });

  it('a single-stream task keeps the bare speed/ETA wording', () => {
    const single = task({ streams: [stream()], streamMode: 'single', speed: 2_000_000, eta: 8, downloadedBytes: 500, totalBytes: 1000 });
    const parts = format.transferParts(single);
    expect(parts.some((part) => part.startsWith('queue.card.currentSpeed'))).toBe(false);
    expect(parts.some((part) => part.startsWith('queue.card.eta'))).toBe(true);
  });
});

describe('D-345 · cardText modes', () => {
  it('working mode shows the stage copy, never a percent', () => {
    expect(format.cardText(task({ stage: 'merging' }), 'working')).toBe('queue.stage.merging');
    expect(format.cardText(task({ stage: 'verifying' }), 'working')).toBe('queue.stage.finalizing');
  });

  it('complete mode keeps the weighted bytes for a merged task', () => {
    const text = format.cardText(task({
      state: 'Completed', percent: 100, overallDownloadedBytes: 1200, overallTotalBytes: 1200,
    }), 'complete');
    // Completed always shows a bare 100.0% (the bar is full); the SIZE is the
    // weighted total, which is the part this test is about.
    expect(text).toContain('100.0%');
    expect(text).toContain('1.2 KB');
  });

  it('unknown mode names the stream when bytes exist, else "connecting"', () => {
    expect(format.cardText(task({ percent: null, downloadedBytes: 10 }), 'unknown'))
      .toContain('queue.card.measuring');
    expect(format.cardText(task({ percent: null, downloadedBytes: null, totalBytes: null, streams: [], streamMode: 'unknown' }), 'unknown'))
      .toContain('queue.card.connecting');
  });

  it('D-353 · a finished task reports the size of what it produced', () => {
    // Last stream (audio) reported 1 KB; the merged product measured 300 KB.
    const text = format.cardText(task({
      state: 'Completed', percent: 100,
      downloadedBytes: 1000, totalBytes: 1000,
      overallDownloadedBytes: null, overallTotalBytes: null, streamMode: 'degraded',
      artifactBytes: 307_200,
    }), 'complete');
    expect(text).toContain('100.0%');
    expect(text).toContain('queue.card.totalSize');
    expect(text).toContain('300 KB');
    // The per-stream transfer figure must not appear at all.
    expect(text).not.toContain('1 KB / 1 KB');
  });

  it('D-353 · a cancelled/failed task keeps the transfer numbers (no product)', () => {
    const parts = format.transferParts(task({
      state: 'Canceled', streams: [stream()], streamMode: 'single',
      downloadedBytes: 500, totalBytes: 1000, artifactBytes: null,
    }));
    expect(parts.some((part) => part.startsWith('queue.card.totalSize'))).toBe(false);
    expect(parts.some((part) => part.startsWith('queue.card.size'))).toBe(true);
  });
});

describe('D-345 · streamRows branches', () => {
  it('a single stream yields no rows at all', () => {
    expect(format.streamRows(task({ streams: [stream()] }))).toEqual([]);
    expect(format.streamRows(task({ streams: undefined }))).toEqual([]);
  });

  it('each row names the kind and its own state', () => {
    const rows = format.streamRows(task({
      streams: [
        stream({ status: 'complete', percent: 100 }),
        stream({ streamId: '140', kind: 'audio', formatId: '140', percent: 40 }),
      ],
    }));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('queue.stream.video');
    expect(rows[0]).toContain('queue.stream.complete');
    expect(rows[1]).toContain('queue.stream.audio');
    expect(rows[1]).toContain('queue.stream.downloading');
  });
});

describe('D-359 · video stream downloading while audio has not started', () => {
  const pendingTask = (patch: Record<string, unknown> = {}) => task({
    streams: [stream({ percent: 42, status: 'downloading' })],
    awaitsAudioStream: true, streamMode: 'single', percent: 42, streamPercent: 42,
    downloadedBytes: 420, totalBytes: 1000, streamSpeed: 2_000_000, streamEta: 8,
    ...patch,
  });

  it('adds the 音频流 · 尚未开始 row after the downloading video row', () => {
    const rows = format.streamRows(pendingTask());
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('queue.stream.video');
    expect(rows[0]).toContain('queue.stream.downloading');
    expect(rows[1]).toContain('queue.stream.audio');
    expect(rows[1]).toContain('queue.stream.pending');
  });

  it('keeps 已完成 + 尚未开始 in the gap after the video stream finishes', () => {
    const rows = format.streamRows(pendingTask({
      streams: [stream({ percent: 100, status: 'complete' })],
    }));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('queue.stream.complete');
    expect(rows[1]).toContain('queue.stream.pending');
  });

  it('no placeholder without the flag, or when the video row is not a video-only stream', () => {
    expect(format.streamRows(pendingTask({ awaitsAudioStream: false }))).toEqual([]);
    expect(format.streamRows(task({
      streams: [stream({ kind: 'audio' })], awaitsAudioStream: true,
    }))).toEqual([]);
  });

  it('labels the running numbers 当前流 while the audio stream is still pending', () => {
    const text = format.progressText(pendingTask());
    expect(text).toContain('queue.card.currentStream');
    expect(text).not.toContain('queue.card.overall');
    expect(format.transferParts(pendingTask()).join('|')).toContain('queue.card.currentSpeed');
  });
});
