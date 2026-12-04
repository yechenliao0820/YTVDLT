/**
 * D-321 · 设置页引擎更新视图（`panels/engine-update-view.js`）。
 *
 * 钉死用户可见的三件事：
 *   1. 检查完成看得见「发现新版本 x」，主按钮变成可点的「立即更新」；
 *   2. 下载中主按钮变成「取消下载」且**保持可点**（下载调用仍 pending）；
 *   3. 取消后回到可下载状态；失败态显示主进程给的原因。
 *
 * 视图模块按真实加载方式跑：整段脚本放进 vm，向假的全局注册工厂，再由测试
 * 用假 doc / t / invokeBridge 实例化 —— 与设置页里的加载路径一致。
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const source = readFileSync('packages/ui/src/pages/settings/panels/engine-update-view.js', 'utf8');

interface FakeNode {
  textContent: string;
  disabled: boolean;
  attributes: Record<string, string>;
  setAttribute(key: string, value: string): void;
  getAttribute(key: string): string | null;
  removeAttribute(): void;
  addEventListener(_event: string, callback: () => void): void;
  click?(): void;
}

function harness() {
  const nodes = new Map<string, FakeNode>();
  const node = (id: string): FakeNode => {
    if (!nodes.has(id)) {
      nodes.set(id, {
        textContent: '', disabled: false, attributes: {},
        setAttribute(key: string, value: string) { this.attributes[key] = value; },
        getAttribute(key: string) { return this.attributes[key] ?? null; },
        removeAttribute() {},
        addEventListener(_event: string, callback: () => void) { this.click = callback; },
      });
    }
    return nodes.get(id) as FakeNode;
  };

  const calls: Array<{ channel: string; payload: unknown }> = [];
  const pending: Array<(value: unknown) => void> = [];

  const sandbox: Record<string, any> = {
    setInterval: () => 1,
    clearInterval: () => undefined,
    YTVDLTSettingsPanels: {},
  };
  runInNewContext(source, sandbox);
  const factory = sandbox.YTVDLTSettingsPanels.engineUpdateView;

  const view = factory({
    doc: { visibilityState: 'visible', getElementById: node },
    t: (key: string) => key,
    call: (channel: string, payload: unknown) => {
      calls.push({ channel, payload });
      return new Promise((resolve) => { pending.push(resolve); });
    },
  });

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };

  return {
    view,
    calls,
    button: node('settings-engine-update'),
    check: node('settings-engine-check'),
    status: node('settings-components'),
    current: node('settings-engine-current'),
    latest: node('settings-engine-latest'),
    install: () => view.install(),
    resolveLast(value: unknown) { pending.pop()?.(value); },
    resolveAll(value: unknown) {
      while (pending.length > 0) pending.pop()?.(value);
    },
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
    app.button.click?.();
    expect(app.calls.filter((c) => c.channel.endsWith('component:download'))).toHaveLength(1);
  });

  it('clicking it while downloading dispatches the cancel channel', () => {
    const app = harness();
    app.install();
    app.view.paint(engineState({
      phase: 'downloading', latestVersion: '2026.11.23', updateAvailable: true, canCancel: true,
    }));
    app.button.click?.();
    expect(app.calls.map((c) => c.channel)).toContain('ytvdlt:component:cancel');
  });

  it('a cancelled download returns to the download affordance', async () => {
    const app = harness();
    app.install();
    app.view.paint(engineState({
      phase: 'downloading', latestVersion: '2026.11.23', updateAvailable: true, canCancel: true,
    }));
    app.button.click?.();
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
    app.button.click?.();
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
    app.check.click?.();
    expect(app.calls.map((c) => c.channel)).toContain('ytvdlt:component:check');
  });
});
