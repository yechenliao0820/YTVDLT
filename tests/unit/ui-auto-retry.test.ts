/**
 * D-381 · Smart Automatic Retry — UI feedback (queue card + task detail page).
 *
 * Executes the REAL page scripts. Assertions pin the contract: the waiting
 * task keeps its Error badge + real error reason, shows the auto-retry line
 * (zh/en), never claims to be downloading, and the static fixtures (no
 * `autoRetry`) paint exactly nothing new.
 */
import { describe, it, expect, vi, afterEach, afterAll, beforeAll } from 'vitest';
import {
  harness, dto, onlyCard, metaRowOf, failureBriefOf, findAll, type FakeNode,
} from './helpers/queue-page-harness.js';
import {
  installUiGlobals, loadUiModule, uiNode, type UiGlobals, type UiNode,
} from './helpers/ui-harness.js';

const ZH = {
  waiting: (attempt: number, max: number, seconds: number) => `自动重试 ${attempt}/${max} · ${seconds} 秒后`,
  requeueing: '正在重新加入队列',
  exhausted: '自动重试次数已用尽，可手动重试',
};
const EN = {
  waiting: (attempt: number, max: number, seconds: number) => `Auto-retry ${attempt}/${max} · in ${seconds}s`,
  requeueing: 'Re-queuing',
  exhausted: 'Auto-retries exhausted — retry manually',
};

const autoSpan = (card: FakeNode): FakeNode | null =>
  findAll(card, (n) => n.className === 'card-auto-retry')[0] ?? null;

const failed = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  state: 'Error', percent: 12, errorCode: 'NETWORK_TIMEOUT', failureKind: 'network', ...overrides,
});

describe('D-381 · queue card shows auto-retry without hiding the real failure', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waiting: "自动重试 1/3 · 3 秒后", Error badge + real error reason still there', () => {
    const card = onlyCard(harness({
      items: [dto(failed({ autoRetry: { phase: 'waiting', attempt: 1, maxAttempts: 3, remainingMs: 2500 } }))],
    }));
    const note = autoSpan(card);
    expect(note).not.toBeNull();
    expect(note?.textContent).toBe(ZH.waiting(1, 3, 3));
    expect(note?.getAttribute('data-auto-retry')).toBe('waiting');
    expect(note?.getAttribute('role')).toBe('status');
    // The meta row still carries the red Error badge, the error code and the reason.
    const row = metaRowOf(card);
    expect(row.textContent).toContain('NETWORK_TIMEOUT');
    expect(row.textContent).toContain('网络连接失败');
    expect(failureBriefOf(card)?.textContent).toBe('网络连接失败');
    expect(findAll(row, (n) => n.className === 'badge')[0]?.getAttribute('data-state')).toBe('Error');
    // Never disguised as downloading, retry button stays available.
    expect(card.getAttribute('data-state')).toBe('Error');
    expect(card.getAttribute('data-progress-mode')).not.toBe('waiting');
    expect(card.getAttribute('data-progress-mode')).not.toBe('unknown');
    expect(card.textContent).not.toContain('下载中');
    expect(findAll(card, (n) => n.tagName === 'button').map((b) => b.getAttribute('data-action')))
      .toContain('retry');
  });

  it('second / third wait numbers and the re-queuing + exhausted phases', () => {
    const second = onlyCard(harness({
      items: [dto(failed({ autoRetry: { phase: 'waiting', attempt: 2, maxAttempts: 3, remainingMs: 9000 } }))],
    }));
    expect(autoSpan(second)?.textContent).toBe(ZH.waiting(2, 3, 9));

    const requeue = onlyCard(harness({
      items: [dto(failed({ autoRetry: { phase: 'requeueing', attempt: 1, maxAttempts: 3 } }))],
    }));
    expect(autoSpan(requeue)?.textContent).toBe(ZH.requeueing);
    expect(autoSpan(requeue)?.getAttribute('data-auto-retry')).toBe('requeueing');

    const exhausted = onlyCard(harness({
      items: [dto(failed({ autoRetry: { phase: 'exhausted', attempt: 3, maxAttempts: 3 } }))],
    }));
    expect(autoSpan(exhausted)?.textContent).toBe(ZH.exhausted);
    expect(autoSpan(exhausted)?.getAttribute('data-auto-retry')).toBe('exhausted');
    expect(findAll(exhausted, (n) => n.tagName === 'button').map((b) => b.getAttribute('data-action')))
      .toContain('retry');
  });

  it('English locale has the full copy too', () => {
    const waiting = onlyCard(harness({
      lang: 'en',
      items: [dto(failed({ autoRetry: { phase: 'waiting', attempt: 1, maxAttempts: 3, remainingMs: 2500 } }))],
    }));
    expect(autoSpan(waiting)?.textContent).toBe(EN.waiting(1, 3, 3));
    const requeue = onlyCard(harness({
      lang: 'en', items: [dto(failed({ autoRetry: { phase: 'requeueing', attempt: 2, maxAttempts: 3 } }))],
    }));
    expect(autoSpan(requeue)?.textContent).toBe(EN.requeueing);
    const exhausted = onlyCard(harness({
      lang: 'en', items: [dto(failed({ autoRetry: { phase: 'exhausted', attempt: 3, maxAttempts: 3 } }))],
    }));
    expect(autoSpan(exhausted)?.textContent).toBe(EN.exhausted);
  });

  it('live polling patches the countdown text as remainingMs decreases', async () => {
    vi.useFakeTimers();
    const h = harness({
      live: true,
      items: [
        dto(failed({ id: 't1', autoRetry: { phase: 'waiting', attempt: 1, maxAttempts: 3, remainingMs: 2500 } })),
        dto(failed({ id: 't2', percent: null, autoRetry: { phase: 'waiting', attempt: 2, maxAttempts: 3, remainingMs: 9000 } })),
      ],
    });
    await h.settle();
    const cardOf = (id: string) => h.cards.children.find((c) => c.getAttribute('data-task-id') === id) as FakeNode;
    expect(autoSpan(cardOf('t1'))?.textContent).toBe(ZH.waiting(1, 3, 3));
    expect(autoSpan(cardOf('t2'))?.textContent).toBe(ZH.waiting(2, 3, 9));

    await h.setItems([
      dto(failed({ id: 't1', autoRetry: { phase: 'waiting', attempt: 1, maxAttempts: 3, remainingMs: 800 } })),
      dto(failed({ id: 't2', percent: null, autoRetry: { phase: 'requeueing', attempt: 2, maxAttempts: 3 } })),
    ]);
    expect(autoSpan(cardOf('t1'))?.textContent).toBe(ZH.waiting(1, 3, 1));
    expect(autoSpan(cardOf('t2'))?.textContent).toBe(ZH.requeueing);

    await h.setItems([
      dto(failed({ id: 't1', autoRetry: { phase: 'exhausted', attempt: 3, maxAttempts: 3 } })),
      dto(failed({ id: 't2', percent: null })),
    ]);
    expect(autoSpan(cardOf('t1'))?.textContent).toBe(ZH.exhausted);
    expect(autoSpan(cardOf('t2'))).toBeNull();
  });

  it('fixtures without autoRetry render no auto-retry node (E2E baseline untouched)', () => {
    const card = onlyCard(harness({ items: [dto(failed())] }));
    // `failed()` without autoRetry → no autoRetry field at all.
    expect(autoSpan(card)).toBeNull();
    expect(card.textContent).not.toContain('自动重试');
  });

  it('unknown auto-retry payloads are sanitised and never paint a raw status', async () => {
    vi.useFakeTimers();
    const h = harness({ live: true, items: [] });
    await h.settle();
    for (const bad of [null, 'oops', 42, { phase: 'bogus' }]) {
      await h.setItems([dto(failed({ autoRetry: bad }))]);
      expect(autoSpan(onlyCard(h))).toBeNull();
    }
    // Valid phase with missing / non-finite numbers falls back to honest zeros,
    // never NaN or a raw i18n placeholder.
    await h.setItems([dto(failed({ autoRetry: { phase: 'waiting' } }))]);
    expect(autoSpan(onlyCard(h))?.textContent).toBe('自动重试 0/0 · 0 秒后');
    await h.setItems([dto(failed({ autoRetry: { phase: 'waiting', attempt: 1, maxAttempts: 3, remainingMs: 'x' } }))]);
    expect(autoSpan(onlyCard(h))?.textContent).toBe('自动重试 1/3 · 0 秒后');
    await h.setItems([dto(failed({ autoRetry: { phase: 'waiting', attempt: 2, maxAttempts: 3, remainingMs: -500 } }))]);
    expect(autoSpan(onlyCard(h))?.textContent).toBe('自动重试 2/3 · 0 秒后');
  });
});

// ---------------------------------------------------------------------------
// Task detail page (live world, same pattern as ui-task-detail-page.test.ts)
// ---------------------------------------------------------------------------

type TestNode = UiNode & { parentNode: TestNode | null };
const ACTIONS = ['open-file', 'open-folder', 'copy-url', 'copy-error-report', 'cancel', 'remove', 'retry'];
const PAGE_IDS = [
  'ytvdlt-task-detail', 'detail-empty', 'detail-body', 'detail-actions',
  'detail-id', 'detail-state', 'detail-progress', 'detail-code',
  'detail-artifacts', 'detail-url', 'ytvdlt-output',
] as const;

let globals: UiGlobals | null = null;
let byId: (id: string) => TestNode | null = () => null;
let detailReplies: unknown[] = [];
let detailCalls = 0;

function seededElements(): Record<string, UiNode> {
  return Object.fromEntries(PAGE_IDS.map((id) => [id, uiNode(id === 'ytvdlt-output' ? 'pre' : 'div')]));
}

function enhanceDoc(g: UiGlobals): void {
  const localById = new Map<string, TestNode>();
  const doc = g.document as any;
  const rawCreate = doc.createElement.bind(doc);
  doc.createElement = (tag?: string): TestNode => {
    const n = rawCreate(tag ?? 'div') as TestNode;
    Object.defineProperty(n, 'id', {
      get: () => n.attrs['id'] ?? '',
      set: (value: string) => { n.attrs['id'] = String(value); localById.set(String(value), n); },
      configurable: true,
    });
    return n;
  };
  doc.getElementById = (id: string): UiNode | null => g.nodes.get(id) ?? localById.get(id) ?? null;
  const actionNodes = new Map<string, TestNode>();
  for (const action of ACTIONS) {
    const button = doc.createElement('button') as TestNode;
    button.setAttribute('data-action', action);
    actionNodes.set(action, button);
  }
  doc.querySelector = (selector: string): UiNode | null => {
    const m = /\[data-action="([^"]+)"\]/.exec(String(selector));
    return m === null ? null : actionNodes.get(m[1]) ?? null;
  };
  byId = (id: string) => localById.get(id) ?? null;
}

async function tick(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
}

const BASE_TASK = {
  id: 't9', state: 'Error', percent: 12, errorCode: 'NETWORK_TIMEOUT',
  errorMessage: '网络超时，可重试', artifacts: [], url: 'https://example.org/v',
};

describe('D-381 · task detail page shows the same auto-retry status', () => {
  beforeAll(async () => {
    vi.useFakeTimers();
    globals = installUiGlobals({
      bridge: {
        invoke(channel: string) {
          if (channel === 'ytvdlt:task:detail') {
            detailCalls += 1;
            return Promise.resolve(detailReplies.shift() ?? { found: false });
          }
          return Promise.resolve({ ok: true });
        },
      },
      location: { href: 'file:///C:/app/pages/task-detail/index.html', search: '?taskId=t9', protocol: 'file:' },
      elements: seededElements(),
      extraWindow: {
        YTVDLTNav: { pageUrl: (p: string) => `../${p}/index.html` },
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
      },
    });
    enhanceDoc(globals);
    await loadUiModule('i18n/messages.js', globals);
    await loadUiModule('i18n/i18n.js', globals);
    detailReplies = [{
      found: true,
      task: {
        ...BASE_TASK,
        autoRetry: { phase: 'waiting', attempt: 1, maxAttempts: 3, remainingMs: 2500 },
      },
    }];
    await loadUiModule('pages/task-detail/task-detail.js', globals);
    await tick();
  });

  afterAll(() => {
    globals?.restore();
    globals = null;
    vi.useRealTimers();
  });

  afterEach(async () => {
    // Replies are consumed per test; the waiting poll (if any) is driven explicitly.
    detailReplies = [];
    await tick();
  });

  it('renders the live-only row with the countdown text and keeps the real error code', () => {
    expect(detailCalls).toBe(1);
    const label = byId('detail-auto-retry-label');
    const value = byId('detail-auto-retry');
    expect(label).not.toBeNull();
    expect(label?.textContent).toBe('自动重试');
    expect(value?.textContent).toBe('自动重试 1/3 · 3 秒后');
    expect(value?.getAttribute('data-auto-retry')).toBe('waiting');
    expect(value?.getAttribute('hidden')).toBe('false');
    // The real failure stays visible.
    expect((globals!.nodes.get('detail-code') as UiNode).textContent).toBe('NETWORK_TIMEOUT');
    expect((globals!.nodes.get('detail-state') as UiNode).textContent).toBe('Error');
  });

  it('polls while waiting, then shows exhausted and stops polling', async () => {
    detailReplies = [{
      found: true,
      task: { ...BASE_TASK, autoRetry: { phase: 'waiting', attempt: 2, maxAttempts: 3, remainingMs: 900 } },
    }];
    await vi.advanceTimersByTimeAsync(1000);
    await tick();
    expect(detailCalls).toBe(2);
    expect(byId('detail-auto-retry')?.textContent).toBe('自动重试 2/3 · 1 秒后');

    detailReplies = [{
      found: true,
      task: { ...BASE_TASK, autoRetry: { phase: 'exhausted', attempt: 3, maxAttempts: 3 } },
    }];
    await vi.advanceTimersByTimeAsync(1000);
    await tick();
    expect(detailCalls).toBe(3);
    expect(byId('detail-auto-retry')?.textContent).toBe('自动重试次数已用尽，可手动重试');
    expect(byId('detail-auto-retry')?.getAttribute('data-auto-retry')).toBe('exhausted');

    const before = detailCalls;
    await vi.advanceTimersByTimeAsync(5000);
    await tick();
    expect(detailCalls).toBe(before); // no timer while exhausted
  });

  it('a task without autoRetry hides the row and schedules no polling', async () => {
    detailReplies = [{ found: true, task: BASE_TASK }];
    const retryButton = globals!.document.querySelector('[data-action="copy-url"]') as TestNode;
    retryButton.dispatch('click');
    await tick();
    expect(byId('detail-auto-retry')?.getAttribute('hidden')).toBe('true');
    expect(byId('detail-auto-retry')?.textContent).toBe('');
    expect(byId('detail-auto-retry')?.getAttribute('data-auto-retry')).toBeNull();
    expect(byId('detail-auto-retry-label')?.getAttribute('hidden')).toBe('true');
    const before = detailCalls;
    await vi.advanceTimersByTimeAsync(5000);
    await tick();
    expect(detailCalls).toBe(before);
  });

  it('requeueing / unknown phase / missing remainingMs branches behave honestly', async () => {
    const copyUrl = globals!.document.querySelector('[data-action="copy-url"]') as TestNode;
    const loadWith = async (task: Record<string, unknown>): Promise<void> => {
      detailReplies = [{ found: true, task }];
      copyUrl.dispatch('click');
      await tick();
    };

    await loadWith({ ...BASE_TASK, autoRetry: { phase: 'requeueing', attempt: 1, maxAttempts: 3 } });
    expect(byId('detail-auto-retry')?.textContent).toBe('正在重新加入队列');
    expect(byId('detail-auto-retry')?.getAttribute('data-auto-retry')).toBe('requeueing');
    const requeueCalls = detailCalls;
    await vi.advanceTimersByTimeAsync(3000);
    await tick();
    expect(detailCalls).toBe(requeueCalls); // requeueing never polls

    await loadWith({ ...BASE_TASK, autoRetry: { phase: 'weird' } });
    expect(byId('detail-auto-retry')?.getAttribute('hidden')).toBe('true');
    expect(byId('detail-auto-retry')?.getAttribute('data-auto-retry')).toBeNull();

    // Waiting without a numeric remainingMs: default 1 s poll + "0 秒后".
    await loadWith({ ...BASE_TASK, autoRetry: { phase: 'waiting', attempt: 1, maxAttempts: 3 } });
    expect(byId('detail-auto-retry')?.textContent).toBe('自动重试 1/3 · 0 秒后');
    // A second paint while the timer is still armed replaces it (never doubles).
    await loadWith({ ...BASE_TASK, autoRetry: { phase: 'waiting', attempt: 1, maxAttempts: 3, remainingMs: 500 } });
    expect(byId('detail-auto-retry')?.textContent).toBe('自动重试 1/3 · 1 秒后');
    const waitingCalls = detailCalls;
    detailReplies = [{ found: true, task: BASE_TASK }];
    await vi.advanceTimersByTimeAsync(1000);
    await tick();
    expect(detailCalls).toBe(waitingCalls + 1);
    expect(byId('detail-auto-retry')?.getAttribute('hidden')).toBe('true');

    // Missing detail reply while a wait timer is pending → showMissing clears it.
    await loadWith({ ...BASE_TASK, autoRetry: { phase: 'waiting', attempt: 2, maxAttempts: 3, remainingMs: 900 } });
    detailReplies = [{ found: false }];
    await vi.advanceTimersByTimeAsync(1000);
    await tick();
    expect((globals!.nodes.get('ytvdlt-task-detail') as UiNode).getAttribute('data-state')).toBe('empty');
    const afterMissing = detailCalls;
    await vi.advanceTimersByTimeAsync(3000);
    await tick();
    expect(detailCalls).toBe(afterMissing); // no zombie countdown after the record vanished
  });
});
