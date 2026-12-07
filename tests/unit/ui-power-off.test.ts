/**
 * D-324 · the queue page's "全部完成后关机" control.
 *
 * The renderer is a thin reader here: it may only arm/disarm and paint the
 * countdown the MAIN process reports. These cases pin that shape — the control
 * exists only with a live bridge (frozen baselines stay identical), the arm
 * payload carries `{armed, seconds}` and nothing else, and every terminal
 * reason reaches the user as shipped copy.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installUiGlobals, loadUiModule, uiNode, type UiGlobals, type UiNode } from './helpers/ui-harness.js';

let globals: UiGlobals;
let host: UiNode;
let notify: ReturnType<typeof vi.fn>;
let control: {
  install(): boolean;
  refresh(): void;
  state(): Record<string, unknown>;
};
let catalogue: Record<string, string>;

/** Main-process status replies the fake bridge hands out. */
let statusReply: Record<string, unknown> = {
  supported: true, armed: false, phase: 'idle', secondsLeft: 0, reason: '', failedTasks: 0,
};

const armCalls: unknown[] = [];

function t(key: string, params?: Record<string, unknown>): string {
  const raw = catalogue[key] ?? `MISSING:${key}`;
  return raw.replace(/\{(\w+)\}/g, (_all, name: string) => String((params ?? {})[name] ?? ''));
}

beforeAll(async () => {
  vi.useFakeTimers();
  host = uiNode('div');
  notify = vi.fn();
  globals = installUiGlobals({
    elements: { 'queue-tools': host },
    bridge: {
      invoke(channel: string, payload?: unknown): Promise<unknown> {
        if (channel === 'ytvdlt:powerOff:arm') {
          armCalls.push(payload);
          return Promise.resolve(statusReply);
        }
        if (channel === 'ytvdlt:powerOff:status') return Promise.resolve(statusReply);
        return Promise.resolve({});
      },
    },
  });
  await loadUiModule('i18n/messages.js', globals);
  catalogue = (globals.window as any).YTVDLT_I18N.MESSAGES['zh-CN'];
  await loadUiModule('pages/queue/queue-power-off.js', globals);
  const factory = (globals.window as any).YTVDLTQueuePowerOff;
  control = factory({ doc: globals.document, t, call: (c: string, p: unknown) => (globals.window as any).ytvdltBridge.invoke(c, p), notify, isLive: () => true });
  expect(control.install()).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
});

afterAll(() => {
  vi.useRealTimers();
  globals?.restore();
});

/** Depth-first: the checkbox lives INSIDE the label, not beside it. */
function byId(id: string, root: UiNode = host): UiNode {
  for (const node of root.children) {
    if ((node as unknown as { id?: string }).id === id) return node;
    const hit = byId(id, node);
    if ((hit as unknown as { id?: string }).id === id) return hit;
  }
  return uiNode();
}

describe('D-324 · queue power-off control', () => {
  it('live 模式装出 勾选框 / 秒数 / 状态 / 取消 四件套，默认 60 秒', () => {
    expect(host.children).toHaveLength(4);
    const box = byId('queue-power-off');
    expect(box.tagName).toBe('INPUT');
    expect(box.checked).toBe(false);
    const seconds = byId('queue-power-off-seconds');
    expect(seconds.children.map((option) => option.value)).toEqual(['30', '60', '120', '300']);
    const sixty = seconds.children.find((option) => option.value === '60');
    expect(String(sixty?.textContent)).toBe('60 秒');
    expect(byId('queue-power-off-cancel').hidden).toBe(true);
    expect(byId('queue-power-off-status').hidden).toBe(true);
  });

  it('勾选即 arm：payload 只有 {armed, seconds}', async () => {
    const box = byId('queue-power-off');
    statusReply = { supported: true, armed: true, phase: 'idle', secondsLeft: 0, reason: '', failedTasks: 0 };
    box.checked = true;
    box.dispatch('change');
    await vi.advanceTimersByTimeAsync(0);
    expect(armCalls.at(-1)).toEqual({ armed: true, seconds: 60 });
    expect(control.state()).toMatchObject({ armed: true, phase: 'idle' });

    // 换 120 秒再勾一次，秒数跟着走
    byId('queue-power-off-seconds').value = '120';
    box.checked = false;
    box.dispatch('change');
    box.checked = true;
    box.dispatch('change');
    expect(armCalls.at(-1)).toEqual({ armed: true, seconds: 120 });
  });

  it('倒计时：显示剩余秒数、勾选框锁定、取消按钮出现', async () => {
    statusReply = { supported: true, armed: true, phase: 'counting', secondsLeft: 59, reason: '', failedTasks: 0 };
    control.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(byId('queue-power-off-status').textContent).toBe('59 秒后关机');
    expect(byId('queue-power-off-status').hidden).toBe(false);
    expect(byId('queue-power-off-cancel').hidden).toBe(false);
    expect(byId('queue-power-off').disabled).toBe(true);
  });

  it('点「取消关机」→ 只发 {armed:false}，并把撤销原因显示出来', async () => {
    statusReply = { supported: true, armed: false, phase: 'canceled', secondsLeft: 0, reason: 'user', failedTasks: 0 };
    byId('queue-power-off-cancel').dispatch('click');
    await vi.advanceTimersByTimeAsync(0);
    expect(armCalls.at(-1)).toEqual({ armed: false });
    expect(byId('queue-power-off-status').textContent).toBe('已取消关机。');
    expect(notify).toHaveBeenCalled();
    expect(byId('queue-power-off').checked).toBe(false);
    expect(byId('queue-power-off').disabled).toBe(false);
  });

  it('有任务失败 / 新任务插队 → 各自的原因句，不是裸状态码', async () => {
    statusReply = {
      supported: true, armed: false, phase: 'canceled', secondsLeft: 0, reason: 'failed', failedTasks: 2,
    };
    control.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(byId('queue-power-off-status').textContent).toBe('有 2 个任务未成功，已取消关机。');

    statusReply = {
      supported: true, armed: false, phase: 'canceled', secondsLeft: 0, reason: 'new-task', failedTasks: 0,
    };
    control.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(byId('queue-power-off-status').textContent).toBe('有新任务加入队列，已取消关机。');
  });

  it('平台不支持 → 勾选框置灰并说明原因', async () => {
    statusReply = { supported: false, armed: false, phase: 'idle', secondsLeft: 0, reason: '', failedTasks: 0 };
    control.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(byId('queue-power-off').disabled).toBe(true);
    expect(byId('queue-power-off-status').textContent).toBe('当前系统不支持自动关机。');
  });

  it('没有 bridge（静态预览 / e2e）→ 一个元素都不建，冻结基线不受影响', () => {
    const fresh = uiNode('div');
    const factory = (globals.window as any).YTVDLTQueuePowerOff;
    const preview = factory({ doc: globals.document, t, call: () => null, notify, isLive: () => false });
    expect(preview.install()).toBe(false);
    expect(fresh.children).toHaveLength(0);
    expect(host.children).toHaveLength(4); // 现有实例没被影响
    preview.dispose();
  });
});
