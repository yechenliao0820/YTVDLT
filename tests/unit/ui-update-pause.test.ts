/**
 * D-383 · update UI semantics for pause / resume (dialog + settings panel).
 */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const DIALOG = readFileSync('packages/ui/src/updates/update-dialog.js', 'utf8');
const PANEL = readFileSync('packages/ui/src/pages/settings/panels/app-update-panel.js', 'utf8');

function dialogHarness() {
  const nodes = new Map<string, any>();
  function element() {
    const node: any = {
      style: {}, attributes: {}, children: [], textContent: '', disabled: false,
      appendChild(child: any) { this.children.push(child); },
      setAttribute(key: string, value: string) { this.attributes[key] = value; },
      getAttribute(key: string) { return this.attributes[key]; },
      addEventListener(_event: string, handler: () => void) { this.click = handler; },
    };
    Object.defineProperty(node, 'id', { set(value: string) { nodes.set(value, node); } });
    return node;
  }
  const calls: Array<{ action: string }> = [];
  const pending = new Map<string, (value: unknown) => void>();
  const base = {
    phase: 'available', latest: { version: '1.0.0', notes: '' }, currentVersion: '0.9.0',
    canAutoInstall: true, downloadedBytes: 0, totalBytes: 4096, skippedVersion: '', releaseNotes: [],
  };
  const window: any = {
    document: { createElement: element, body: element(), readyState: 'loading', addEventListener() {} },
    ytvdltBridge: {
      invoke(_channel: string, payload: { action: string }) {
        calls.push({ action: payload.action });
        return new Promise((resolve) => { pending.set(payload.action, resolve); });
      },
    },
    YTVDLT: { i18n: { t: (key: string) => key } },
  };
  runInNewContext(DIALOG, { window });
  return { nodes, calls, pending, base, api: window.YTVDLTUpdateDialog };
}

describe('D-383 · update dialog pause / resume', () => {
  it('downloading shows a pause button that dispatches pause-download', () => {
    const h = dialogHarness();
    h.api.__apply({ ...h.base, phase: 'available' });
    h.api.__apply({ ...h.base, phase: 'downloading', downloadedBytes: 1024, totalBytes: 4096 });
    const pause = h.nodes.get('ytvdlt-update-pause');
    expect(pause.style.display).toBe('');
    pause.click();
    expect(h.calls.map((c) => c.action)).toEqual(['pause-download']);
  });

  it('paused keeps the progress bar, shows resume on primary and cancel as secondary', () => {
    const h = dialogHarness();
    h.api.__apply({ ...h.base, phase: 'paused', downloadedBytes: 1024, totalBytes: 4096 });
    expect(h.nodes.get('ytvdlt-update-primary').textContent).toBe('update.resumeDownload');
    expect(h.nodes.get('ytvdlt-update-primary').disabled).toBe(false);
    expect(h.nodes.get('ytvdlt-update-bar').style.width).toBe('25.0%');
    expect(h.nodes.get('ytvdlt-update-progress-text').textContent).toBe('update.paused · 25.0%');
    expect(h.nodes.get('ytvdlt-update-pause').style.display).toBe('none');
    const cancel = h.nodes.get('ytvdlt-update-cancel');
    expect(cancel.style.display).toBe('');

    h.nodes.get('ytvdlt-update-primary').click();
    expect(h.calls[0]?.action).toBe('resume-download');
    cancel.click();
    expect(h.calls[1]?.action).toBe('cancel-download');
  });

  it('a paused phase reopens a hidden dialog (resume entry is discoverable)', () => {
    const h = dialogHarness();
    h.api.__apply({ ...h.base, phase: 'paused', downloadedBytes: 512, totalBytes: 4096 });
    expect(h.nodes.get('ytvdlt-update').getAttribute('hidden')).toBe('false');
  });

  it('D-385: pause-download failure shows the main-process message without closing', async () => {
    const h = dialogHarness();
    h.api.__apply({ ...h.base, phase: 'available' });
    h.api.__apply({ ...h.base, phase: 'downloading', downloadedBytes: 1024, totalBytes: 4096 });
    h.nodes.get('ytvdlt-update-pause').click();
    h.pending.get('pause-download')?.({
      ok: false, action: 'pause-download', message: '当前下载方式不支持暂停',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.nodes.get('ytvdlt-update').getAttribute('hidden')).toBe('false');
    expect(h.nodes.get('ytvdlt-update-hint').textContent).toBe('当前下载方式不支持暂停');
  });
});

function panelHarness(phase: string, downloadedBytes = 2048) {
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
  const state = {
    phase, currentVersion: '0.2.5', downloadedBytes, totalBytes: 4096,
    latest: { pageUrl: 'https://github.com/example' },
  };
  const context: any = {
    doc: { getElementById: node },
    t: (key: string) => key,
    setHidden() {},
    invokeBridge(_channel: string, payload: { action?: string }) {
      if (!payload.action) return Promise.resolve(state);
      calls.push(payload.action);
      return Promise.resolve({ ok: true, action: payload.action, message: '', state });
    },
  };
  const section = PANEL.slice(PANEL.indexOf('    var manualFeedbackTimer = null;'), PANEL.indexOf('    /* --- wiring (P2 D-297)'));
  const wire = PANEL.slice(PANEL.indexOf('      var appCheck ='), PANEL.indexOf('      var appPage ='));
  runInNewContext(section + '\n' + wire + '\nthis.paint = paintApp;', context);
  context.paint(state);
  return { calls, button: node('settings-app-update'), pauseButton: node('settings-app-pause'), status: node('settings-app-state') };
}

describe('D-383 · settings app-update panel pause / resume', () => {
  it('downloading: primary still cancels, the secondary button pauses', () => {
    const app = panelHarness('downloading');
    expect(app.button.textContent).toBe('update.cancelDownload');
    expect(app.pauseButton.textContent).toBe('update.pauseDownload');
    expect(app.pauseButton.getAttribute('hidden')).toBe('false');
    app.button.click();
    expect(app.calls).toEqual(['cancel-download']);
    app.pauseButton.click();
    expect(app.calls).toEqual(['cancel-download', 'pause-download']);
  });

  it('paused: primary resumes, the secondary button cancels, saved bytes are shown', () => {
    const app = panelHarness('paused', 2048);
    expect(app.button.textContent).toBe('update.resumeDownload');
    expect(app.button.disabled).toBe(false);
    expect(app.pauseButton.textContent).toBe('update.cancelDownload');
    expect(app.status.textContent).toBe('update.paused');
    app.button.click();
    expect(app.calls).toEqual(['resume-download']);
    app.pauseButton.click();
    expect(app.calls).toEqual(['resume-download', 'cancel-download']);
  });

  it('idle / ready hide the secondary button', () => {
    expect(panelHarness('idle').pauseButton.getAttribute('hidden')).toBe('true');
    expect(panelHarness('ready').pauseButton.getAttribute('hidden')).toBe('true');
  });
});
