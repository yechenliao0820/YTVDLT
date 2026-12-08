/**
 * D-327 · download-control panel (A-D327).
 *
 * The panel is the only place a user can change the four values, so the tests
 * drive it the way the page does: install → paint from GET → edit → save →
 * paint from the SET reply. Three behaviours are non-negotiable and covered
 * here:
 *   - a build without a preload bridge shows ONE sentence, never dead controls;
 *   - the aria2c case disables the fragment select instead of silently
 *     ignoring it;
 *   - a rejected save surfaces the main-process reason and leaves the button
 *     usable again (no stuck "保存中…").
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { installUiGlobals, loadUiModule, type UiGlobals, type UiNode } from './helpers/ui-harness.js';

interface Panel { install(): boolean }

const GET = 'ytvdlt:downloadControl:get';
const SET = 'ytvdlt:downloadControl:set';

let globals: UiGlobals;
let factory: ((ctx: Record<string, unknown>) => Panel) | null = null;
let replies: Record<string, (payload: any) => unknown> = {};
let calls: Array<{ channel: string; payload: any }> = [];
let t: (key: string, params?: Record<string, unknown>) => string;

/** The DTO the fake main process answers unless a test overrides it. */
function dto(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    maxRateKBps: 0,
    concurrency: 3,
    concurrentFragments: 8,
    ipv4Only: false,
    aria2cConfigured: false,
    limits: { maxRate: [0, 1000000], concurrency: [1, 8], fragments: [1, 8] },
    ...overrides,
  };
}

function flush(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve()).then(() => Promise.resolve());
}

/** Depth-first id lookup — the panel creates its DOM imperatively. */
function find(root: UiNode | null, id: string): UiNode | null {
  if (root === null) return null;
  if ((root as any).id === id) return root;
  for (const child of root.children) {
    const hit = find(child, id);
    if (hit !== null) return hit;
  }
  return null;
}

function install(): UiNode | null {
  const panel = factory!({
    doc: globals.document,
    t,
    call: (channel: string, payload: unknown) => {
      calls.push({ channel, payload });
      const reply = replies[channel];
      return reply === undefined ? null : reply(payload);
    },
    notify: () => undefined,
  });
  expect(panel.install()).toBe(true);
  return find(globals.nodes.get('settings-scroll') ?? null, 'section-download');
}

beforeAll(async () => {
  globals = installUiGlobals({
    bridge: { invoke: () => Promise.resolve({}) },
    extraWindow: {},
  });
  await loadUiModule('i18n/messages.js', globals);
  const i18n = (globals.window as any).YTVDLT_I18N;
  t = (key, params) => {
    let text = String(i18n.MESSAGES['zh-CN'][key] ?? '');
    for (const [name, value] of Object.entries(params ?? {})) {
      text = text.split(`{${name}}`).join(String(value));
    }
    return text;
  };
  await loadUiModule('pages/settings/panels/download-panel.js', globals);
  factory = (globals.window as any).YTVDLTSettingsPanels.download;
});

describe('D-327 · install and paint', () => {
  it('builds the four rows and paints the GET snapshot', async () => {
    calls = [];
    replies = {
      [GET]: () => Promise.resolve({
        maxRateKBps: 750, concurrency: 5, concurrentFragments: 4, ipv4Only: true,
        aria2cConfigured: false,
        limits: { maxRate: [0, 1000000], concurrency: [1, 8], fragments: [1, 8] },
      }),
    };
    const section = install()!;
    await flush();
    expect(calls).toEqual([{ channel: GET, payload: {} }]);
    expect((section.children[0] as UiNode).textContent).toBe('下载控制');
    expect(find(section, 'settings-download-rate')?.value).toBe('750');
    expect(find(section, 'settings-download-concurrency')?.value).toBe('5');
    expect(find(section, 'settings-download-fragments')?.value).toBe('4');
    expect(find(section, 'settings-download-ipv4')?.checked).toBe(true);
    expect(find(section, 'settings-download-fragments')?.disabled).toBe(false);
    expect(find(section, 'settings-download-save')?.disabled).toBe(false);
    expect(find(section, 'settings-download-note')?.textContent).toBe('');
  });

  it('disables the fragment select when aria2c is configured, and says why', async () => {
    replies = {
      [GET]: () => Promise.resolve({
        maxRateKBps: 0, concurrency: 3, concurrentFragments: 8, ipv4Only: false,
        aria2cConfigured: true,
        limits: { maxRate: [0, 1000000], concurrency: [1, 8], fragments: [1, 8] },
      }),
    };
    const section = install()!;
    await flush();
    expect(find(section, 'settings-download-fragments')?.disabled).toBe(true);
    expect(find(section, 'settings-download-fragments-note')?.textContent)
      .toBe('已配置 aria2c，此项被忽略。');
  });

  it('without a preload bridge the section is one sentence, no controls', async () => {
    replies = {}; // ctx.call answers null → static build path
    const section = install()!;
    await flush();
    expect(find(section, 'settings-download-rate')).toBeNull();
    expect(find(section, 'settings-download-save')).toBeNull();
    expect((section.children[1] as UiNode).textContent).toBe('当前构建不可用。');
  });
});

describe('D-327 · save', () => {
  it('sends all four values and paints the clamped reply without a second GET', async () => {
    calls = [];
    replies = {
      [GET]: () => Promise.resolve({
        maxRateKBps: 0, concurrency: 3, concurrentFragments: 8, ipv4Only: false,
        aria2cConfigured: false,
        limits: { maxRate: [0, 1000000], concurrency: [1, 8], fragments: [1, 8] },
      }),
      [SET]: () => Promise.resolve({
        ok: true,
        concurrencyApplied: true,
        applied: {
          maxRateKBps: 500, concurrency: 5, concurrentFragments: 4, ipv4Only: true,
          aria2cConfigured: false,
          limits: { maxRate: [0, 1000000], concurrency: [1, 8], fragments: [1, 8] },
        },
      }),
    };
    const section = install()!;
    await flush();
    (find(section, 'settings-download-rate') as UiNode).value = '500';
    (find(section, 'settings-download-concurrency') as UiNode).value = '5';
    (find(section, 'settings-download-fragments') as UiNode).value = '4';
    (find(section, 'settings-download-ipv4') as UiNode).checked = true;
    (find(section, 'settings-download-save') as UiNode).click();
    await flush();

    expect(calls.filter((call) => call.channel === SET)).toEqual([{
      channel: SET,
      payload: { maxRate: 500, concurrency: 5, concurrentFragments: 4, ipv4Only: true },
    }]);
    expect(calls.filter((call) => call.channel === GET)).toHaveLength(1);
    const save = find(section, 'settings-download-save') as UiNode;
    expect(save.disabled).toBe(false);
    expect(save.textContent).toBe('保存');
    expect(find(section, 'settings-download-note')?.textContent).toBe('已保存。');
    expect((find(section, 'settings-download-concurrency') as UiNode).value).toBe('5');
  });

  it('a build without a queue says the change applies after a restart', async () => {
    replies = {
      [GET]: () => Promise.resolve(dto()),
      [SET]: () => Promise.resolve({
        ok: true,
        concurrencyApplied: false,
        applied: dto({ concurrency: 4 }),
      }),
    };
    const section = install()!;
    await flush();
    (find(section, 'settings-download-concurrency') as UiNode).value = '4';
    (find(section, 'settings-download-save') as UiNode).click();
    await flush();
    expect(find(section, 'settings-download-note')?.textContent)
      .toBe('已保存；同时下载数将在重启后生效。');
  });

  it('keeps save disabled until the snapshot has actually been painted', async () => {
    let release: (value: unknown) => void = () => {};
    replies = { [GET]: () => new Promise((resolve) => { release = resolve; }) };
    const section = install()!;
    const save = find(section, 'settings-download-save') as UiNode;
    expect(save.disabled).toBe(true);
    release(dto());
    await flush();
    expect(save.disabled).toBe(false);
  });

  it('refuses an out-of-range rate locally, before any IPC call', async () => {
    calls = [];
    replies = { [GET]: () => Promise.resolve(dto()) };
    const section = install()!;
    await flush();
    (find(section, 'settings-download-rate') as UiNode).value = '1000001';
    (find(section, 'settings-download-save') as UiNode).click();
    await flush();
    expect(calls.filter((call) => call.channel === SET)).toHaveLength(0);
    expect(find(section, 'settings-download-note')?.textContent)
      .toBe('请输入 0–1,000,000 之间的整数（KB/s）。');
  });

  it('surfaces the main-process reason and re-enables the button', async () => {
    replies = {
      [GET]: () => Promise.resolve(dto()),
      [SET]: () => Promise.reject(new Error(
        "Error invoking remote method 'ytvdlt:downloadControl:set': "
        + 'Error: 下载控制：concurrentFragments 超出范围（1–8）',
      )),
    };
    const section = install()!;
    await flush();
    (find(section, 'settings-download-save') as UiNode).click();
    await flush();
    const note = find(section, 'settings-download-note') as UiNode;
    expect(note.textContent).toBe('保存失败：下载控制：concurrentFragments 超出范围（1–8）');
    expect(note.getAttribute('data-download-state')).toBe('error');
    const save = find(section, 'settings-download-save') as UiNode;
    expect(save.disabled).toBe(false);
    expect(save.textContent).toBe('保存');
  });
});
