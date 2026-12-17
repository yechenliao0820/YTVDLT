/**
 * D-345 · the queue card's multi-stream presentation.
 *
 * Executes the REAL `queue.js` + `queue-model.js` + `queue-card.js` +
 * `messages.js` against the shared fake DOM (static mode: the injected records
 * are exactly what `tasks()` returns) and pins what the user sees:
 *   - ONE bar, whose value is the TASK percent (never a stream renamed);
 *   - `总体 …` only when the byte-weighted denominator is exact;
 *   - `当前流 …` when it is not — no invented total;
 *   - per-stream rows only with ≥2 streams, and they say what they are;
 *   - a single-stream card keeps its pre-D-345 copy exactly.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  harness, cardTask, dto, onlyCard, barOf, progressOf, findAll, FakeNode,
} from './helpers/queue-page-harness.js';

const video = (percent: number, status: 'downloading' | 'complete', downloaded = 1000, total = 1000) => ({
  streamId: '137', kind: 'video', formatId: '137', percent, status, downloadedBytes: downloaded, totalBytes: total,
});
const audio = (percent: number, status: 'downloading' | 'complete', downloaded = 40, total = 200) => ({
  streamId: '140', kind: 'audio', formatId: '140', percent, status, downloadedBytes: downloaded, totalBytes: total,
});

function rowsOf(card: FakeNode): FakeNode[] {
  return findAll(card, (node) => String(node.className || '') === 'card-stream');
}

describe('D-345 · exact two-stream card', () => {
  it('one bar at the TASK percent and a `总体` label', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', percent: 92, streamPercent: 60, streamMode: 'exact',
        streams: [video(100, 'complete'), audio(60, 'downloading', 120, 200)],
        overallDownloadedBytes: 1120, overallTotalBytes: 1200,
        downloadedBytes: 120, totalBytes: 200, speed: 0, streamSpeed: 5_000_000,
        streamEta: 16, eta: null,
      })],
    }));

    expect(card.getAttribute('data-progress-mode')).toBe('value');
    expect(barOf(card).getAttribute('data-percent')).toBe('92');
    expect(progressOf(card).textContent).toContain('总体 92.0%');
    // ONE bar per card, whatever the stream count.
    expect(findAll(card, (node) => String(node.className || '') === 'bar')).toHaveLength(1);
    // The task-level size is the weighted total, not the audio stream's.
    expect(progressOf(card).textContent).toContain('1.1 KB / 1.2 KB');
  });

  it('draws one row per stream with its own state', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', percent: 92, streamPercent: 60, streamMode: 'exact',
        streams: [video(100, 'complete'), audio(60, 'downloading', 120, 200)],
        overallDownloadedBytes: 1120, overallTotalBytes: 1200,
        downloadedBytes: 120, totalBytes: 200,
      })],
    }));
    const rows = rowsOf(card);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('视频流');
    expect(rows[0]?.textContent).toContain('已完成');
    expect(rows[1]?.textContent).toContain('音频流');
    expect(rows[1]?.textContent).toContain('60.0%');
    expect(rows[0]?.getAttribute('data-stream-kind')).toBe('video');
    expect(rows[1]?.getAttribute('data-stream-status')).toBe('downloading');
  });

  it('labels the stream speed instead of presenting it as the task speed', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', percent: 92, streamPercent: 60, streamMode: 'exact',
        streams: [video(100, 'complete'), audio(60, 'downloading', 120, 200)],
        overallDownloadedBytes: 1120, overallTotalBytes: 1200,
        downloadedBytes: 120, totalBytes: 200,
        speed: 0, streamSpeed: 5_000_000, streamEta: 16, eta: null,
      })],
    }));
    const text = progressOf(card).textContent ?? '';
    expect(text).toContain('当前流');
    expect(text).toContain('MB/s');
    expect(text).toContain('当前流剩余');
  });
});

describe('D-345 · degraded / unknown shapes', () => {
  it('says `当前流` (not 总体) when the denominator is not exact', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', percent: 60, streamPercent: 60, streamMode: 'degraded',
        streams: [video(100, 'complete'), audio(60, 'downloading', 120, 200)],
        downloadedBytes: 120, totalBytes: 200,
      })],
    }));
    expect(progressOf(card).textContent).toContain('当前流 60.0%');
    expect(progressOf(card).textContent).not.toContain('总体');
    expect(barOf(card).getAttribute('data-percent')).toBe('60');
  });

  it('a single stream keeps the old copy and gets NO stream rows', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', percent: 42, streamPercent: 42, streamMode: 'single',
        streams: [video(42, 'downloading', 420, 1000)],
        downloadedBytes: 420, totalBytes: 1000, speed: 1_000_000,
      })],
    }));
    expect(progressOf(card).textContent).toContain('42.0%');
    expect(progressOf(card).textContent).not.toContain('总体');
    expect(progressOf(card).textContent).toContain('977 KB/s');
    expect(rowsOf(card)).toHaveLength(0);
  });

  it('an unknown identity is never labelled 音频 or 视频', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', percent: 30, streamPercent: 30, streamMode: 'degraded',
        streams: [
          { streamId: 'unknown', kind: 'unknown', formatId: null, percent: 30, status: 'downloading', downloadedBytes: 30, totalBytes: 100 },
          { streamId: 'unknown-2', kind: 'unknown', formatId: null, percent: 0, status: 'downloading', downloadedBytes: 0, totalBytes: 100 },
        ],
      })],
    }));
    const text = (rowsOf(card).map((row) => row.textContent) ?? []).join(' ');
    expect(text).toContain('媒体流');
    expect(text).not.toContain('音频流');
    expect(text).not.toContain('视频流');
  });
});

describe('D-345 · terminal states', () => {
  it('a completed merged task reports the weighted size, not the audio stream', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Completed', percent: 100, streamPercent: 100, streamMode: 'exact',
        streams: [video(100, 'complete', 1000, 1000), audio(100, 'complete', 200, 200)],
        downloadedBytes: 200, totalBytes: 200,
        overallDownloadedBytes: 1200, overallTotalBytes: 1200,
      })],
    }));
    expect(card.getAttribute('data-progress-mode')).toBe('complete');
    expect(progressOf(card).textContent).toContain('1.2 KB / 1.2 KB');
    expect(progressOf(card).textContent).not.toContain('200 B / 200 B');
  });

  it('merging hides the stream percent but keeps the rows', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', stage: 'merging', percent: 100, streamPercent: 100, streamMode: 'exact',
        streams: [video(100, 'complete', 1000, 1000), audio(100, 'complete', 200, 200)],
        overallDownloadedBytes: 1200, overallTotalBytes: 1200,
      })],
    }));
    expect(card.getAttribute('data-progress-mode')).toBe('working');
    expect(progressOf(card).textContent).toBe('合并视频中');
    expect(rowsOf(card)).toHaveLength(2);
  });
});

describe('D-345 · copy fallbacks', () => {
  it('exact mode with bytes but no total falls back to the downloaded label', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', percent: 40, streamPercent: 40, streamMode: 'exact',
        streams: [
          { streamId: '137', kind: 'video', formatId: '137', percent: 40, status: 'downloading', downloadedBytes: 400, totalBytes: null },
          { streamId: '140', kind: 'audio', formatId: '140', percent: 0, status: 'downloading', downloadedBytes: 0, totalBytes: null },
        ],
        overallDownloadedBytes: 400, overallTotalBytes: null,
        downloadedBytes: 400, totalBytes: null,
      })],
    }));
    expect(progressOf(card).textContent).toContain('总体 40.0%');
    expect(progressOf(card).textContent).toContain('400 B');
  });

  it('a muxed stream is labelled as such, never as audio or video', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', percent: 50, streamPercent: 50, streamMode: 'degraded',
        streams: [
          { streamId: '18', kind: 'muxed', formatId: '18', percent: 50, status: 'downloading', downloadedBytes: 50, totalBytes: 100 },
          { streamId: '19', kind: 'muxed', formatId: '19', percent: 0, status: 'downloading', downloadedBytes: 0, totalBytes: 100 },
        ],
      })],
    }));
    const text = (rowsOf(card).map((row) => row.textContent) ?? []).join(' ');
    expect(text).toContain('音视频流');
  });
});

describe('D-345 · live polling patches the rows in place', () => {
  it('the second stream advancing updates text without rebuilding the card', async () => {
    vi.useFakeTimers();
    try {
      const h = harness({
        live: true,
        items: [dto({
          state: 'Running', percent: 82, streamPercent: 50, streamMode: 'exact',
          streams: [video(100, 'complete'), audio(50, 'downloading', 100, 200)],
          overallDownloadedBytes: 1100, overallTotalBytes: 1200,
          downloadedBytes: 100, totalBytes: 200,
          streamSpeedBps: 1_000_000, streamEtaSec: 9,
        })],
      });
      await h.settle();
      const card = onlyCard(h);
      expect(rowsOf(card)[1]?.textContent).toContain('50.0%');

      await h.setItems([dto({
        state: 'Running', percent: 95, streamPercent: 90, streamMode: 'exact',
        streams: [video(100, 'complete'), audio(90, 'downloading', 180, 200)],
        overallDownloadedBytes: 1180, overallTotalBytes: 1200,
        downloadedBytes: 180, totalBytes: 200,
        streamSpeedBps: 1_000_000, streamEtaSec: 2,
      })]);
      const patched = onlyCard(h);
      // Same card node (patch, not a rebuild) and the row text moved with it.
      expect(patched).toBe(card);
      expect(rowsOf(patched)[1]?.textContent).toContain('90.0%');
      // The bar attribute is only written by a full paint; the in-place patch
      // moves the line's data-progress (same contract as D-107's live test).
      expect(progressOf(patched).getAttribute('data-progress')).toBe('95');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('D-359 · video stream downloading, audio stream not started yet', () => {
  it('paints 视频流 · 正在下载 + 音频流 · 尚未开始 while only the video stream runs', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', percent: 42, streamPercent: 42, streamMode: 'single',
        streams: [video(42, 'downloading', 420, 1000)],
        awaitsAudioStream: true,
        downloadedBytes: 420, totalBytes: 1000,
        speed: 0, streamSpeedBps: 2_000_000, streamEtaSec: 8, eta: null,
      })],
    }));

    const rows = rowsOf(card);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('视频流');
    expect(rows[0]?.textContent).toContain('正在下载 42.0%');
    expect(rows[0]?.getAttribute('data-stream-kind')).toBe('video');
    expect(rows[0]?.getAttribute('data-stream-status')).toBe('downloading');
    expect(rows[1]?.textContent).toContain('音频流');
    expect(rows[1]?.textContent).toContain('尚未开始');
    expect(rows[1]?.getAttribute('data-stream-kind')).toBe('audio');
    expect(rows[1]?.getAttribute('data-stream-status')).toBe('pending');

    const text = progressOf(card).textContent ?? '';
    // The pending companion makes this a multi-stream presentation: the
    // running numbers are labelled as the current stream, never the task's.
    expect(text).toContain('当前流 42.0%');
    expect(text).toContain('当前流');
    expect(text).not.toContain('总体');
  });

  it('shows 视频流 · 已完成 + 音频流 · 尚未开始 in the gap before audio starts', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', percent: 100, streamPercent: 100, streamMode: 'single',
        streams: [video(100, 'complete', 1000, 1000)],
        awaitsAudioStream: true,
        downloadedBytes: 1000, totalBytes: 1000,
      })],
    }));
    const rows = rowsOf(card);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('已完成');
    expect(rows[1]?.textContent).toContain('音频流');
    expect(rows[1]?.textContent).toContain('尚未开始');
  });

  it('replaces the placeholder when the audio stream actually starts (live)', async () => {
    vi.useFakeTimers();
    try {
      const h = harness({
        live: true,
        items: [dto({
          state: 'Running', percent: 42, streamPercent: 42, streamMode: 'single',
          streams: [video(42, 'downloading', 420, 1000)],
          awaitsAudioStream: true,
          downloadedBytes: 420, totalBytes: 1000,
          streamSpeedBps: 2_000_000, streamEtaSec: 8,
        })],
      });
      await h.settle();
      const pending = onlyCard(h);
      expect(rowsOf(pending)).toHaveLength(2);
      expect(rowsOf(pending)[1]?.textContent).toContain('尚未开始');

      await h.setItems([dto({
        state: 'Running', percent: 55, streamPercent: 55, streamMode: 'degraded',
        streams: [video(100, 'complete', 1000, 1000), audio(55, 'downloading', 110, 200)],
        downloadedBytes: 110, totalBytes: 200,
        streamSpeedBps: 1_000_000, streamEtaSec: 3,
      })]);
      const active = onlyCard(h);
      const rows = rowsOf(active);
      expect(rows).toHaveLength(2);
      expect(rows[0]?.textContent).toContain('已完成');
      expect(rows[1]?.textContent).toContain('音频流');
      expect(rows[1]?.textContent).toContain('正在下载 55.0%');
      expect(rows[1]?.getAttribute('data-stream-status')).toBe('downloading');
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves an explicit single-stream task exactly as before (no rows)', () => {
    const card = onlyCard(harness({
      items: [cardTask({
        state: 'Running', percent: 42, streamPercent: 42, streamMode: 'single',
        streams: [video(42, 'downloading', 420, 1000)],
        downloadedBytes: 420, totalBytes: 1000, speed: 1_000_000,
      })],
    }));
    expect(rowsOf(card)).toHaveLength(0);
    expect(progressOf(card).textContent).not.toContain('当前流');
  });
});
