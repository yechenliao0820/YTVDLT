import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * P2 (D-297): the app-update panel moved verbatim from settings.js into
 * `panels/app-update-panel.js` — the slices below follow the code; every
 * assertion is unchanged. The slice runs OUTSIDE the panel factory, so the
 * context still supplies the collaborators the factory header would bind
 * (doc / t / setHidden / invokeBridge), exactly as before the split.
 */
const source = readFileSync('packages/ui/src/pages/settings/panels/app-update-panel.js', 'utf8');

function harness(phase: string, ok = true) {
  const nodes = new Map<string, any>();
  const node = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, {
      textContent: '', disabled: false, attributes: { 'data-update-state': phase },
      setAttribute(key: string, value: string) { this.attributes[key] = value; },
      getAttribute(key: string) { return this.attributes[key]; },
      removeAttribute() {},
      addEventListener(_event: string, callback: () => void) { this.click = callback; },
    });
    return nodes.get(id);
  };
  const calls: string[] = [];
  let complete: (value: unknown) => void = () => {};
  const state = { phase, currentVersion: '0.2.5', latest: { pageUrl: 'https://github.com/example' } };
  const context: any = {
    doc: { getElementById: node },
    t: (key: string) => key,
    setHidden() {}, offlineText: () => 'offline',
    invokeBridge(_channel: string, payload: { action?: string }) {
      if (!payload.action) return Promise.resolve(state);
      calls.push(payload.action);
      return new Promise((resolve) => { complete = resolve; });
    },
  };
  const section = source.slice(source.indexOf('    var manualFeedbackTimer = null;'), source.indexOf('    /* --- wiring (P2 D-297)'));
  const wire = source.slice(source.indexOf('      var appCheck ='), source.indexOf('      var appPage ='));
  runInNewContext(section + '\n' + wire + '\nthis.paint = paintApp;', context);
  context.paint(state);
  return { calls, button: node('settings-app-update'), status: node('settings-app-state'),
    state,
    paint: () => context.paint(state),
    finish: async () => {
      complete({ ok, state, message: ok ? 'launched' : 'launch failed' });
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

describe('settings application update action', () => {
  it.each([['idle', 'check', 'settings.app.check'], ['available', 'download', 'update.download'], ['ready', 'install', 'update.install']])(
    '%s dispatches %s with matching label', async (phase, action, label) => {
      const app = harness(phase);
      expect(app.button.textContent).toBe(label);
      app.button.click();
      app.button.click();
      app.paint();
      expect(app.calls).toEqual([action]);
      expect(app.button.disabled).toBe(true);
      await app.finish();
      expect(app.button.disabled).toBe(action === 'install');
    },
  );
  it('shows install failure and permits retry without downloading again', async () => {
    const app = harness('ready', false);
    app.button.click();
    await app.finish();
    expect(app.status.textContent).toBe('launch failed');
    expect(app.button.disabled).toBe(false);
    app.paint();
    expect(app.status.textContent).toBe('launch failed');
    app.button.click();
    expect(app.calls).toEqual(['install', 'install']);
  });
});

/**
 * D-320: the settings card had no way out of a running download.
 *
 * `download` answers only when the transfer ends, so the panel kept `appBusy`
 * true for its whole duration; the button was force-disabled and the click
 * handler had no cancel branch. Only the update DIALOG could cancel — the
 * Settings page forced users to quit the app.
 */
describe('settings application update cancel', () => {
  it('turns the same button into a cancel affordance while downloading', () => {
    const app = harness('downloading');
    expect(app.button.textContent).toBe('update.cancelDownload');
    expect(app.button.disabled).toBe(false);
    app.button.click();
    expect(app.calls).toEqual(['cancel-download']);
  });

  it('dispatches cancel even though the download action is still pending (appBusy)', async () => {
    const app = harness('available');
    app.button.click();
    expect(app.calls).toEqual(['download']);
    expect(app.button.disabled).toBe(true);

    app.state.phase = 'downloading';
    app.paint();
    expect(app.button.textContent).toBe('update.cancelDownload');
    app.button.click();
    expect(app.calls).toEqual(['download', 'cancel-download']);
  });

  it('returns to the download affordance after cancelling, so it can be retried later', async () => {
    const app = harness('available');
    app.button.click();
    app.state.phase = 'downloading';
    app.paint();
    app.button.click();
    app.state.phase = 'available';
    await app.finish();
    expect(app.button.textContent).toBe('update.download');
    expect(app.button.disabled).toBe(false);
  });
});

/**
 * D-141: the settings card froze for the whole download.
 *
 * `download` answers only when the transfer is over, so `data-update-state`
 * stays `available` while bytes are moving. The refresh timer gated on that
 * attribute alone, therefore it never read the status and the card never showed
 * a byte of progress — a jump straight from "available" to "install now".
 */
describe('settings application update refresh gate', () => {
  function gate(phase: string, appBusy: boolean): number {
    const block = {
      attributes: { 'data-update-state': phase },
      getAttribute(key: string) { return this.attributes[key] ?? null; },
    };
    let ticks: (() => void)[] = [];
    let reads = 0;
    const context: any = {
      appBusy,
      doc: {
        visibilityState: 'visible',
        getElementById: (id: string) => (id === 'settings-app-block' ? block : null),
      },
      readAppState: () => { reads += 1; },
      setInterval: (fn: () => void) => { ticks.push(fn); return 0; },
    };
    const anchor = source.indexOf('// The queue dialog polls the same state');
    const start = source.indexOf('setInterval(function () {', anchor);
    const end = source.indexOf('}, 1500);', start) + '}, 1500);'.length;
    expect(anchor).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(anchor);
    expect(end).toBeGreaterThan(start);
    runInNewContext(source.slice(start, end), context);
    ticks.forEach((tick) => tick());
    return reads;
  }

  it('keeps polling while the download action is still pending', () => {
    // Phase is `available` — the main process has not answered `download` yet.
    expect(gate('available', true)).toBe(1);
  });

  it('keeps polling while the main process reports downloading / checking', () => {
    expect(gate('downloading', false)).toBe(1);
    expect(gate('checking', false)).toBe(1);
  });

  it('stays quiet when nothing is in flight', () => {
    expect(gate('available', false)).toBe(0);
    expect(gate('idle', false)).toBe(0);
    expect(gate('ready', false)).toBe(0);
  });
});

/** D-376: manual "检查更新" must always give visible, localized feedback. */
describe('settings manual check feedback', () => {
  function checkHarness(response: unknown) {
    const nodes = new Map<string, any>();
    const make = (id: string) => ({
      id, textContent: '', attributes: {} as Record<string, string>, style: {},
      setAttribute(key: string, value: string) { this.attributes[key] = value; },
      getAttribute(key: string) { return this.attributes[key] ?? null; },
      removeAttribute() {},
      addEventListener(_event: string, callback: () => void) { this.click = callback; },
    });
    const node = (id: string) => {
      if (!nodes.has(id)) nodes.set(id, make(id));
      return nodes.get(id);
    };
    const parent = {
      insertBefore(child: any) { child.parentNode = parent; nodes.set(child.id, child); },
    };
    node('settings-app-state').parentNode = parent;
    node('settings-app-block');
    const context: any = {
      doc: {
        getElementById: (id: string) => (id === 'settings-app-feedback' ? (nodes.get(id) ?? null) : node(id)),
        createElement: (tag: string) => ({ ...make(''), tagName: tag }),
      },
      t: (key: string, vars?: Record<string, string>) => (
        key === 'settings.app.available' ? `available:${vars?.version ?? ''}` : key
      ),
      setHidden() {},
      invokeBridge: () => Promise.resolve(response),
      setTimeout: () => 0,
      clearTimeout: () => {},
    };
    const section = source.slice(source.indexOf('    var manualFeedbackTimer = null;'), source.indexOf('    /* --- wiring (P2 D-297)'));
    const wire = source.slice(source.indexOf('      var appCheck ='), source.indexOf('      var appPage ='));
    runInNewContext(section + '\n' + wire, context);
    node('settings-app-update').click();
    return { feedback: () => nodes.get('settings-app-feedback') };
  }

  it('shows a localized up-to-date message even when the main process phase is idle', async () => {
    const app = checkHarness({
      ok: true, action: 'check', message: '已是最新版本（0.3.7）',
      state: { phase: 'idle', currentVersion: '0.3.7' },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(app.feedback()?.textContent).toBe('settings.app.uptodate');
    expect(app.feedback()?.getAttribute('hidden')).toBe('false');
    expect(app.feedback()?.getAttribute('data-tone')).toBe('info');
  });

  it('shows the discovered version or the real failure reason', async () => {
    const found = checkHarness({
      ok: true, action: 'check', message: '发现新版本 0.3.8',
      state: { phase: 'available', latest: { version: '0.3.8' } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(found.feedback()?.textContent).toBe('available:0.3.8');

    const failed = checkHarness({
      ok: false, action: 'check', message: '检查更新失败：ECONNRESET',
      state: { phase: 'error' },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(failed.feedback()?.textContent).toBe('检查更新失败：ECONNRESET');
    expect(failed.feedback()?.getAttribute('data-tone')).toBe('error');
  });
});
