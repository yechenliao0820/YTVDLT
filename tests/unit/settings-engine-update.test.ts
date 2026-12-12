/**
 * D-321 · 设置页引擎更新视图（`panels/engine-update-view.js`）。
 *
 * 钉死用户可见的三件事：
 *   1. 检查完成看得见「发现新版本 x」，主按钮变成可点的「立即更新」；
 *   2. 下载中主按钮变成「取消下载」且**保持可点**（下载调用仍 pending）；
 *   3. 取消后回到可下载状态；失败态显示主进程给的原因。
 *
 * 用 D-187 的 import 装载架加载模块（而不是 vm）：v8 覆盖率只统计 import
 * 过的文件，vm 里跑等于新文件 0% —— 覆盖率棘轮会直接把 CI 判红。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  installUiGlobals, loadUiModule, type UiGlobals, type UiNode,
} from './helpers/ui-harness.js';

let globals: UiGlobals;
let factory: ((ctx: unknown) => Record<string, unknown>) | null = null;

beforeAll(async () => {
  globals = installUiGlobals();
  await loadUiModule('pages/settings/panels/engine-update-view.js', globals);
  const panels = globals.window.YTVDLTSettingsPanels as Record<string, unknown>;
  const candidate = panels?.engineUpdateView;
  factory = typeof candidate === 'function' ? candidate as (ctx: unknown) => Record<string, unknown> : null;
});

afterAll(() => {
  globals?.restore();
});

interface Harness {
  view: any;
  calls: Array<{ channel: string; payload: unknown }>;
  button: UiNode;
  check: UiNode;
  status: UiNode;
  latest: UiNode;
  current: UiNode;
  install(): void;
  resolveLast(value: unknown): void;
  resolveAll(value: unknown): void;
  flush(): Promise<void>;
}

function harness(): Harness {
  const node = (id: string): UiNode => globals.document.getElementById(id) as UiNode;
  const calls: Array<{ channel: string; payload: unknown }> = [];
  const pending: Array<(value: unknown) => void> = [];

  const view = factory?.({
    doc: globals.document,
    t: (key: string) => key,
    call: (channel: string, payload: unknown) => {
      calls.push({ channel, payload });
      return new Promise((resolve) => { pending.push(resolve); });
    },
  }) as any;

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };

  return {
    view,
    calls,
    button: node('settings-engine-update'),
    check: node('settings-engine-check'),
    status: node('settings-components'),
    latest: node('settings-engine-latest'),
    current: node('settings-engine-current'),
    install: () => view.install(),
    resolveLast(value: unknown) { pending.pop()?.(value); },
    resolveAll(value: unknown) { while (pending.length > 0) pending.pop()?.(value); },
    flush,
  };
}

function engineState(patch: Record<string, unknown> = {}) {
  return {
    phase: 'idle', installedVersion: '2026.10.26', latestVersion: null,
    updateAvailable: false, downloadedBytes: 0, totalBytes: null,
    message: '', checkedAt: null, canCancel: false,
    ...patch,
  };
}

describe('D-321 · engine update view · painting', () => {
  it('is registered by the module', () => {
    expect(typeof factory).toBe('function');
  });

  it('an available update enables the primary button and names the version', () => {
    const app = harness();
    app.view.paint(engineState({
      phase: 'available', latestVersion: '2026.11.23', updateAvailable: true,
    }));
    expect(app.current.textContent).toBe('settings.engine.installed');
    expect(app.latest.textContent).toBe('settings.engine.latest');
    expect(app.button.textContent).toBe('settings.engine.update');
    expect(app.button.disabled).toBe(false);
    expect(app.status.getAttribute('data-component-state')).toBe('available');
  });

  it('downloading turns the same button into an enabled cancel affordance', () => {
    const app = harness();
    app.view.paint(engineState({
      phase: 'downloading', latestVersion: '2026.11.23', updateAvailable: true,
      downloadedBytes: 1048576, totalBytes: 23627865, canCancel: true,
    }));
    expect(app.button.textContent).toBe('update.cancelDownload');
    expect(app.button.disabled).toBe(false);
    expect(app.status.getAttribute('data-component-state')).toBe('running');
  });

  it('the installing phase is not cancellable', () => {
    const app = harness();
    app.view.paint(engineState({ phase: 'installing', latestVersion: '2026.11.23', updateAvailable: true }));
    expect(app.button.textContent).toBe('settings.engine.updating');
    expect(app.button.disabled).toBe(true);
  });

  it('D-333 · 便携版（supported:false）两个按钮都关掉，并给出本语言的原因', () => {
    const app = harness();
    app.view.paint(engineState({
      supported: false, updateAvailable: true, latestVersion: '2026.11.23',
      message: '便携版从临时目录运行，应用内更新引擎的结果无法保留到下次启动',
    }));
    expect(app.button.disabled).toBe(true);
    expect(app.check.disabled).toBe(true);
    expect(app.status.getAttribute('data-component-state')).toBe('no-source');
    // 原因走字典键，而不是把主进程的中文原句贴到英文界面。
    expect(app.status.textContent).toBe('settings.engine.portableUnsupported');
  });

  it('an error phase shows the main-process message verbatim', () => {
    const app = harness();
    app.view.paint(engineState({
      phase: 'error', message: '校验失败：下载内容与 SHA2-256SUMS 不一致（现有引擎未改动）',
    }));
    expect(app.button.disabled).toBe(true);
    expect(app.status.textContent).toContain('校验失败');
  });
});

describe('D-321 · engine update view · actions', () => {
  it('clicking the button while available starts a download', () => {
    const app = harness();
    app.install();
    app.view.paint(engineState({ phase: 'available', latestVersion: '2026.11.23', updateAvailable: true }));
    app.button.click();
    expect(app.calls.filter((c) => c.channel.endsWith('component:download'))).toHaveLength(1);
  });

  it('clicking it while downloading dispatches the cancel channel', () => {
    const app = harness();
    app.install();
    app.view.paint(engineState({
      phase: 'downloading', latestVersion: '2026.11.23', updateAvailable: true, canCancel: true,
    }));
    app.button.click();
    expect(app.calls.map((c) => c.channel)).toContain('ytvdlt:component:cancel');
  });

  it('a cancelled download returns to the download affordance', async () => {
    const app = harness();
    app.install();
    app.view.paint(engineState({
      phase: 'downloading', latestVersion: '2026.11.23', updateAvailable: true, canCancel: true,
    }));
    app.button.click();
    app.resolveLast({
      ok: true, action: 'cancel-download', message: '已取消下载，可以重新下载',
      state: engineState({ phase: 'available', latestVersion: '2026.11.23', updateAvailable: true }),
    });
    await app.flush();
    expect(app.button.textContent).toBe('settings.engine.update');
    expect(app.button.disabled).toBe(false);
  });

  it('a finished update shows the new version and stops offering one', async () => {
    const app = harness();
    app.install();
    app.view.paint(engineState({ phase: 'available', latestVersion: '2026.11.23', updateAvailable: true }));
    app.button.click();
    app.resolveLast({
      ok: true, action: 'download', message: '已更新到 2026.11.23',
      state: engineState({
        phase: 'done', installedVersion: '2026.11.23', latestVersion: '2026.11.23',
        updateAvailable: false, message: '已更新到 2026.11.23',
      }),
    });
    await app.flush();
    expect(app.button.textContent).toBe('settings.engine.uptodate');
    expect(app.button.disabled).toBe(true);
    expect(app.latest.textContent).toBe('settings.engine.latest');
  });

  it('install() refreshes from COMPONENT_STATUS and repaints from its `engine` field', async () => {
    const app = harness();
    app.install();
    app.resolveAll({
      components: [], source: null, updating: false,
      engine: engineState({ phase: 'available', latestVersion: '2026.11.23', updateAvailable: true }),
    });
    await app.flush();
    expect(app.calls[0]?.channel).toBe('ytvdlt:component:status');
    expect(app.button.textContent).toBe('settings.engine.update');
    expect(app.button.disabled).toBe(false);
  });

  it('the check button uses the shared check channel', () => {
    const app = harness();
    app.install();
    app.check.click();
    expect(app.calls.map((c) => c.channel)).toContain('ytvdlt:component:check');
  });

  it('D-344 · a status WITHOUT `engine` falls back to the component list instead of 读取中', async () => {
    const app = harness();
    app.install();
    // Exactly what a build that loses the engine surface answered: versions are
    // there, but no `engine` phase. The old code painted nothing and the panel
    // stayed on the initial 「组件版本读取中…」 for the rest of the session.
    app.resolveAll({
      components: [{ id: 'yt-dlp', label: 'yt-dlp', installed: true, version: '2026.11.06' }],
    });
    await app.flush();
    expect(app.status.getAttribute('data-component-state')).toBe('idle');
    expect(app.status.textContent).toBe('settings.component.idle');
    expect(app.current.textContent).toBe('settings.engine.installed');
  });
});
