/**
 * D-107 · queue card progress truthfulness (A-4.4-16 / A-4.4-21).
 *
 * Executes the REAL `queue.js` (plus the real `messages.js` and `app-shell.js`)
 * against the shared fake DOM from `helpers/queue-page-harness.ts` and audits:
 *
 *   1. Running + unknown percent keeps the D-102 wait animation — never "0.0%";
 *   2. a REAL 0 is legal data and renders as `0.0%` (null and 0 are different);
 *   3. real bytes without a percent are shown, no total/percent is invented;
 *   4. Canceled / Error without a number get an inert track (terminal wins);
 *   5. Idle / FetchingInfo / ReadyWithInfo each show their own stage copy;
 *   6. the live poll keeps `null` across `toTask()` and repaints on null → 0 → 42.5.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  harness, cardTask, dto, onlyCard, barOf, progressOf, hintOf, FakeNode,
} from './helpers/queue-page-harness.js';

describe('D-107 · Running with an unknown percent keeps the wait animation', () => {
  it('renders the indeterminate bar and never invents 0.0%', () => {
    const card = onlyCard(harness({ items: [cardTask({ percent: null })] }));
    expect(card.getAttribute('data-progress-mode')).toBe('unknown');
    const bar = barOf(card);
    expect(bar.getAttribute('data-mode')).toBe('indeterminate');
    expect(bar.getAttribute('data-percent')).toBeNull();
    expect(bar.getAttribute('role')).toBe('progressbar');
    expect(bar.getAttribute('aria-label')).toBe('正在准备，进度未知');
    // D-112: the badge already says 下载中, so this line must not say 准备下载.
    expect(progressOf(card).textContent).toBe('正在连接服务器');
    expect(card.textContent).not.toContain('%');
  });

  it('keeps the D-102 segment: one <i> with a stable id-derived phase', () => {
    const first = onlyCard(harness({ items: [cardTask({ percent: null })] }));
    const second = onlyCard(harness({ items: [cardTask({ percent: null })] }));
    const segment = (card: FakeNode): FakeNode | undefined => barOf(card).children[0];
    expect(barOf(first).children).toHaveLength(1);
    expect(segment(first)?.style['animationDelay']).toMatch(/^-\d+ms$/);
    expect(segment(first)?.style['animationDelay']).toBe(segment(second)?.style['animationDelay']);
  });

  it('shows real bytes while the percent is still unknown', () => {
    const card = onlyCard(harness({ items: [cardTask({ percent: null, downloadedBytes: 2048 })] }));
    expect(card.getAttribute('data-progress-mode')).toBe('unknown');
    expect(barOf(card).getAttribute('data-mode')).toBe('indeterminate');
    expect(progressOf(card).textContent).toBe('已下载 2.0 KB · 正在获取下载进度');
    expect(card.textContent).not.toContain('%');
  });
});

describe('D-107 · a real 0 is data, not "unknown"', () => {
  it('renders 0.0% with a numeric bar when the backend reported 0', () => {
    const card = onlyCard(harness({ items: [cardTask({ percent: 0 })] }));
    expect(card.getAttribute('data-progress-mode')).toBe('value');
    const bar = barOf(card);
    expect(bar.getAttribute('data-percent')).toBe('0');
    expect(bar.getAttribute('data-mode')).toBeNull();
    expect(progressOf(card).getAttribute('data-progress')).toBe('0');
    expect(progressOf(card).textContent).toBe('0.0%');
  });

  it('adds real bytes to a rounded-down 0.0% without inventing a number', () => {
    const card = onlyCard(harness({ items: [cardTask({ percent: 0, downloadedBytes: 1024, totalBytes: 1048576 })] }));
    expect(progressOf(card).textContent).toBe('0.0% · 1.0 KB / 1.0 MB');
  });

  it('renders a normal numeric card with size, speed and ETA', () => {
    const card = onlyCard(harness({
      items: [cardTask({ percent: 42.5, downloadedBytes: 1024, totalBytes: 2048, speed: 512, eta: 16 })],
    }));
    const text = progressOf(card).textContent;
    expect(text).toContain('42.5%');
    expect(text).toContain('1.0 KB / 2.0 KB');
    expect(text).toContain('512 B/s');
    expect(text).toContain('剩余 0:16');
  });
});

describe('D-107 · terminal states win over the animation', () => {
  it('Canceled without a number gets an inert track, not a fake 0%', () => {
    const card = onlyCard(harness({ items: [cardTask({ state: 'Canceled', percent: null })] }));
    expect(card.getAttribute('data-progress-mode')).toBe('none');
    const bar = barOf(card);
    expect(bar.getAttribute('data-mode')).toBe('idle');
    expect(bar.getAttribute('data-percent')).toBeNull();
    expect(bar.getAttribute('aria-hidden')).toBe('true');
    expect(progressOf(card).textContent).toBe('无进度信息');
    expect(card.textContent).not.toContain('%');
  });

  it('Error without a number does the same, and the error code stays visible', () => {
    const card = onlyCard(harness({ items: [cardTask({ state: 'Error', percent: null, errorCode: 'HTTP_403' })] }));
    expect(card.getAttribute('data-progress-mode')).toBe('none');
    expect(barOf(card).getAttribute('data-mode')).toBe('idle');
    expect(card.textContent).toContain('HTTP_403');
    expect(progressOf(card).textContent).toBe('无进度信息');
  });

  it('Canceled / Error with a real number keep the last known progress', () => {
    const canceled = onlyCard(harness({ items: [cardTask({ state: 'Canceled', percent: 37 })] }));
    expect(canceled.getAttribute('data-progress-mode')).toBe('value');
    expect(progressOf(canceled).textContent).toBe('37.0%');
    const failed = onlyCard(harness({ items: [cardTask({ state: 'Error', percent: 12, errorCode: 'HTTP_403' })] }));
    expect(failed.getAttribute('data-progress-mode')).toBe('value');
    expect(progressOf(failed).textContent).toBe('12.0%');
  });

  it('Completed always reports 100% regardless of the last stored percent', () => {
    const card = onlyCard(harness({ items: [cardTask({ state: 'Completed', percent: 99, artifacts: 2 })] }));
    expect(progressOf(card).textContent).toBe('100.0%');
  });
});

describe('D-107 · stage copy reflects the real phase', () => {
  it('Idle is "queued", FetchingInfo is "reading link info", ReadyWithInfo is "parsed"', () => {
    const idle = onlyCard(harness({ items: [cardTask({ state: 'Idle', percent: null })] }));
    expect(idle.getAttribute('data-progress-mode')).toBe('waiting');
    expect(barOf(idle).getAttribute('data-mode')).toBe('indeterminate');
    expect(hintOf(idle).textContent).toBe('排队中');

    const fetching = onlyCard(harness({ items: [cardTask({ state: 'FetchingInfo', percent: null })] }));
    expect(fetching.getAttribute('data-progress-mode')).toBe('waiting');
    expect(hintOf(fetching).textContent).toBe('正在解析链接');

    const ready = onlyCard(harness({ items: [cardTask({ state: 'ReadyWithInfo', percent: null })] }));
    expect(ready.getAttribute('data-progress-mode')).toBe('waiting');
    expect(hintOf(ready).textContent).toBe('已解析，待开始');
  });

  it('English copy comes from the same catalogue', () => {
    const running = onlyCard(harness({ lang: 'en', items: [cardTask({ percent: null })] }));
    expect(progressOf(running).textContent).toBe('Connecting to the server');
    const fetching = onlyCard(harness({ lang: 'en', items: [cardTask({ state: 'FetchingInfo', percent: null })] }));
    expect(hintOf(fetching).textContent).toBe('Reading link info');
  });
});

describe('D-107 · the live poll keeps null and repaints on every real change', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('unknown → 0 → non-zero → terminal', async () => {
    vi.useFakeTimers();
    const h = harness({ live: true, items: [dto({ percent: null })] });
    // D-141: before the first `TASK_LIST` reply the queue is UNKNOWN, so nothing
    // is painted. The six-row screenshot fixture used to be rendered here into
    // the real window (it was even asserted as "expected"); that is the bug.
    expect(h.cards.children.length).toBe(0);
    expect(h.root.getAttribute('data-state')).toBe('loading');

    await h.settle();
    expect(onlyCard(h).getAttribute('data-progress-mode')).toBe('unknown');
    expect(onlyCard(h).textContent).not.toContain('0.0%');

    await h.setItems([dto({ percent: 0 })]);
    let card = onlyCard(h);
    expect(card.getAttribute('data-progress-mode')).toBe('value');
    expect(progressOf(card).textContent).toBe('0.0%');

    await h.setItems([dto({ percent: 42.5, downloadedBytes: 1024, totalBytes: 2048 })]);
    card = onlyCard(h);
    expect(card.getAttribute('data-progress-mode')).toBe('value');
    expect(progressOf(card).getAttribute('data-progress')).toBe('42.5');

    await h.setItems([dto({ state: 'Error', percent: null, errorCode: 'HTTP_403' })]);
    card = onlyCard(h);
    expect(card.getAttribute('data-progress-mode')).toBe('none');
    expect(card.textContent).toContain('HTTP_403');
  });
});

// ---------------------------------------------------------------------------
// D-339 · 终态进度条颜色（data-tone）——只换填充色，真实进度一个字节都不动
// ---------------------------------------------------------------------------
describe('D-339 · a terminal task keeps its real progress but stops looking live', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('Running with a real percent keeps the accent default: no tone at all', () => {
    const bar = barOf(onlyCard(harness({ items: [cardTask({ state: 'Running', percent: 42 })] })));
    expect(bar.getAttribute('data-mode')).toBeNull();
    expect(bar.getAttribute('data-percent')).toBe('42');
    expect(bar.getAttribute('data-tone')).toBeNull(); // 品牌蓝，CSS 不写 tone
  });

  it('Canceled with a real percent: value mode + canceled tone, percent preserved', () => {
    const card = onlyCard(harness({ items: [cardTask({ state: 'Canceled', percent: 37 })] }));
    expect(card.getAttribute('data-progress-mode')).toBe('value');
    const bar = barOf(card);
    expect(bar.getAttribute('data-tone')).toBe('canceled');
    expect(bar.getAttribute('data-percent')).toBe('37');      // 真实进度保留
    expect(bar.children[0]?.style['width']).toBe('37%');      // 宽度不清零
    expect(progressOf(card).textContent).toBe('37.0%');       // 不转成不确定动画
  });

  it('Error with a real percent: value mode + failed tone, percent preserved', () => {
    const card = onlyCard(harness({
      items: [cardTask({ state: 'Error', percent: 12, errorCode: 'HTTP_403' })],
    }));
    expect(card.getAttribute('data-progress-mode')).toBe('value');
    const bar = barOf(card);
    expect(bar.getAttribute('data-tone')).toBe('failed');     // 与 canceled 明确区分
    expect(bar.getAttribute('data-percent')).toBe('12');
    expect(progressOf(card).textContent).toBe('12.0%');
  });

  it('Canceled without a number stays an inert track: no tone, no invented 0%', () => {
    const card = onlyCard(harness({ items: [cardTask({ state: 'Canceled', percent: null })] }));
    expect(card.getAttribute('data-progress-mode')).toBe('none');
    const bar = barOf(card);
    expect(bar.getAttribute('data-mode')).toBe('idle');
    expect(bar.getAttribute('data-tone')).toBeNull();
    expect(progressOf(card).textContent).toBe('无进度信息');
    expect(card.textContent).not.toContain('%');
  });

  it('Error without a number keeps the existing inert track', () => {
    const card = onlyCard(harness({
      items: [cardTask({ state: 'Error', percent: null, errorCode: 'HTTP_403' })],
    }));
    expect(card.getAttribute('data-progress-mode')).toBe('none');
    const bar = barOf(card);
    expect(bar.getAttribute('data-mode')).toBe('idle');
    expect(bar.getAttribute('data-tone')).toBeNull();
    expect(card.textContent).toContain('HTTP_403');
  });

  it('Completed keeps the green full bar (done tone), never a terminal tone', () => {
    const bar = barOf(onlyCard(harness({
      items: [cardTask({ state: 'Completed', percent: 99, artifacts: 2 })],
    })));
    expect(bar.getAttribute('data-mode')).toBe('done');
    expect(bar.getAttribute('data-tone')).toBe('done');
  });

  it('Running → Canceled repaints the card and switches to the canceled tone', async () => {
    vi.useFakeTimers();
    const h = harness({ live: true, items: [dto({ state: 'Running', percent: 42 })] });
    await h.settle();
    expect(barOf(onlyCard(h)).getAttribute('data-tone')).toBeNull();
    await h.setItems([dto({ state: 'Canceled', percent: 42 })]);
    const bar = barOf(onlyCard(h));
    expect(bar.getAttribute('data-tone')).toBe('canceled');   // 状态变 → paintKey 变 → 整卡重绘
    expect(bar.getAttribute('data-percent')).toBe('42');      // 取消不清零
  });

  it('a percent-only change on a Canceled card patches in place and keeps the gray tone', async () => {
    vi.useFakeTimers();
    const h = harness({ live: true, items: [dto({ state: 'Canceled', percent: 30 })] });
    await h.settle();
    const before = barOf(onlyCard(h));
    expect(before.getAttribute('data-tone')).toBe('canceled');
    await h.setItems([dto({ state: 'Canceled', percent: 55 })]);
    const after = barOf(onlyCard(h));
    expect(after).toBe(before);                               // 原地补丁，不重建卡片
    expect(after.getAttribute('data-tone')).toBe('canceled'); // 颜色属性不丢
    expect(after.children[0]?.style['width']).toBe('55%');
  });
});

// ---------------------------------------------------------------------------
// D-376 · 进度行不能截断大小 / 速度 / 剩余时间：自然换行 + 完整文本 tooltip
// ---------------------------------------------------------------------------
describe('D-376 · progress line keeps every figure visible', () => {
  it('wraps instead of ellipsizing and carries the full text in title', async () => {
    const { readFileSync } = await import('node:fs');
    const html = readFileSync('packages/ui/src/pages/queue/index.html', 'utf8');
    const rule = /\.card-progress\s*\{([^}]*)\}/.exec(html)?.[1] ?? '';
    expect(rule).toContain('white-space: normal');
    expect(rule).not.toContain('text-overflow: ellipsis');

    vi.useFakeTimers();
    const h = harness({ live: true, items: [dto({ percent: 12.2, downloadedBytes: 35651584, totalBytes: 292000000, speed: 5662310, eta: 29 })] });
    await h.settle();
    const line = progressOf(onlyCard(h));
    expect(line.textContent).toContain('34.0 MB');
    expect(line.textContent).toContain('0:29');
    expect(line.getAttribute('title')).toBe(line.textContent);

    await h.setItems([dto({ percent: 42.5, downloadedBytes: 1024, totalBytes: 2048, speed: 2097152, eta: 12 })]);
    expect(progressOf(onlyCard(h)).getAttribute('title')).toBe(progressOf(onlyCard(h)).textContent);
  });
});
