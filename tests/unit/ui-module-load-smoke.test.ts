/**
 * D-187 · every `packages/ui` source module must boot under the import-based
 * harness. This is both a smoke guard (a stray top-level `document` access
 * regression would break the coverage harness for that module) and the
 * coverage baseline loader: the real `import()` here is what lets the v8
 * coverage provider see UI sources at all — the legacy `runInNewContext`
 * tests execute in VM sandboxes the provider never reports.
 *
 * All modules load ONCE in `beforeAll`, in page script order, against a single
 * shared fake window: the ESM module registry caches each file after its first
 * import, so a fresh `beforeEach` window would leave later modules stranded
 * without the `YTVDLT*` collaborators an earlier import attached to the
 * previous window. The fake timers keep boot intervals/paint loops inert.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installUiGlobals, loadUiModule, type UiGlobals } from './helpers/ui-harness.js';

// P3 (D-298): source-level contract guard for the card renderer.
const UI_SRC = fileURLToPath(new URL('../../packages/ui/src', import.meta.url));

const MODULES: string[] = [
  // Page script order matters: the shared `YTVDLT` namespace (shell, dialog
  // state, i18n) must exist before the modules that read it at boot.
  'i18n/messages.js',
  'i18n/i18n.js',
  'theme/theme.js',
  'shell/app-version.js',
  'shell/app-nav.js',
  'ipc-bridge.js',
  'shortcuts/shortcuts.js',
  'app-shell.js',
  'fixtures/probe-fixture.js',
  'dialogs/dialog-state.js',
  'dialogs/format-selector.js',
  'dialogs/subtitle-selector.js',
  'dialogs/playlist-selector.js',
  'pages/queue/queue-model.js',
  // P6 (D-314): the progress-copy formatters load between the model and the
  // card renderer — same order as index.html. Independent top-level
  // `YTVDLTQueueFormat` factory global.
  'pages/queue/queue-format.js',
  // P3 (D-298): the card renderer loads between the model and the page —
  // same order as index.html. It attaches the `YTVDLTQueueFeatures` surface
  // (card factory + exported actionsFor) BEFORE queue.js boots.
  'pages/queue/queue-card.js',
  // P4A (D-299): the Star-prompt controller loads between the card renderer
  // and the page — same order as index.html. It attaches its OWN top-level
  // `YTVDLTQueueStarPrompt` factory global (deliberately not a shared
  // namespace entry: the per-module boot assertion below reads top-level
  // keys, and a shared surface would let a broken module pass unseen).
  'pages/queue/queue-star-prompt.js',
  // P4B (D-300): the task-action controller loads between the star-prompt
  // controller and the page — same order as index.html, same independent
  // top-level `YTVDLTQueueTaskActions` factory global.
  'pages/queue/queue-task-actions.js',
  // P5 (D-301): the submission/pre-check controller loads between the
  // task-action controller and the page — same order as index.html, same
  // independent top-level `YTVDLTQueueDownload` factory global.
  'pages/queue/queue-download.js',
  // P6 (D-314): the live-only component loaders (with all their mount state)
  // load immediately before the page — same order as index.html. Independent
  // top-level `YTVDLTQueueModuleLoader` factory global.
  'pages/queue/queue-module-loader.js',
  // D-324: the live-only power-off control loads immediately before the page —
  // same order as index.html. Independent top-level `YTVDLTQueuePowerOff`
  // factory global; it creates no DOM and no timer at load time.
  'pages/queue/queue-power-off.js',
  'pages/queue/queue.js',
  'pages/queue/playlist-batch.js',
  // P2 (D-297): the settings page loads its five panels BEFORE settings.js —
  // same order as index.html. The panels share ONE YTVDLT* surface
  // (`YTVDLTSettingsPanels`, created by the first-loaded panel), so the
  // per-module assertion below checks the registry entry for them.
  'pages/settings/panels/app-update-panel.js',
  'pages/settings/panels/cache-panel.js',
  'pages/settings/panels/template-panel.js',
  'pages/settings/panels/paths-panel.js',
  'pages/settings/panels/engine-panel.js',
  // D-327: the download-control panel loads after the engine panel and before
  // the page — same order as index.html; same shared registry.
  'pages/settings/panels/download-panel.js',
  // D-342: the auth panel (账号与认证) loads after the download panel and before
  // the page — same order as index.html; same shared registry. Live-only, so it
  // creates no DOM at load time.
  // D-346: the in-app sign-in view loads immediately BEFORE the auth panel,
  // which reads its factory off the shared registry when it installs.
  'pages/settings/panels/auth-login-view.js',
  'pages/settings/panels/auth-panel.js',
  'pages/settings/settings.js',
  'pages/task-detail/task-detail.js',
  'pages/task-log/task-log.js',
  'subtitles/subtitle-picker.js',
  // Task 3: live-only format picker (loaded on demand in live mode).
  'formats/format-picker-dom.js',
  'formats/format-picker.js',
  'playlists/playlist-import.js',
  'updates/update-dialog.js',
  'txt-import/txt-import.js',
  'sites/supported-sites.js',
  'about/about.js',
];

interface BootResult { ok: boolean; keys: string[]; error?: string }
const results = new Map<string, BootResult>();
let globals: UiGlobals | null = null;

/**
 * P2 (D-297): the five settings panels share the single `YTVDLTSettingsPanels`
 * surface (created by the first-loaded panel per page script order), so panels
 * 2–5 attach no NEW top-level window key. Their surface is the registry entry.
 */
const SETTINGS_PANEL_MODULES: Record<string, string> = {
  'pages/settings/panels/app-update-panel.js': 'appUpdate',
  'pages/settings/panels/cache-panel.js': 'cache',
  'pages/settings/panels/template-panel.js': 'template',
  'pages/settings/panels/paths-panel.js': 'paths',
  'pages/settings/panels/engine-panel.js': 'engine',
  // D-327: the sixth panel registers the same way (entry, not a new window key).
  'pages/settings/panels/download-panel.js': 'download',
  // D-342: the seventh panel (auth profiles).
  'pages/settings/panels/auth-panel.js': 'auth',
  // D-346: the auth panel's sign-in view (registry entry, never installed by
  // settings.js — the panel owns it).
  'pages/settings/panels/auth-login-view.js': 'authLoginView',
};

beforeAll(async () => {
  vi.useFakeTimers();
  // P4A (D-299): the Star-prompt controller arms its own timer through the
  // window it is created with — bind the host timers (fake-timer patched) so
  // the contract guard below can drive and release it deterministically.
  globals = installUiGlobals({
    bridge: null,
    extraWindow: {
      setTimeout: (...args: unknown[]) => (globalThis as any).setTimeout(...args),
      clearTimeout: (handle: unknown) => (globalThis as any).clearTimeout(handle),
    },
  });
  for (const path of MODULES) {
    try {
      await loadUiModule(path, globals);
      results.set(path, { ok: true, keys: Object.keys(globals.attached) });
    } catch (error) {
      results.set(path, { ok: false, keys: [], error: String(error) });
    }
  }
});

afterAll(() => {
  globals?.restore();
  globals = null;
  vi.useRealTimers();
});

describe('D-187 · UI modules boot under the import harness', () => {
  for (const path of MODULES) {
    it(`boots ${path} and exposes its YTVDLT surface`, () => {
      const result = results.get(path);
      // Every UI script is an IIFE attaching at least one YTVDLT* surface to
      // the window it receives; an empty surface means the module silently
      // took a "no window" branch, which would starve the coverage harness.
      expect(result?.ok, result?.error).toBe(true);
      const panelKey = SETTINGS_PANEL_MODULES[path];
      if (panelKey !== undefined) {
        const registry = (globals?.window as any)?.YTVDLTSettingsPanels ?? {};
        expect(typeof registry[panelKey], `${path} must register its factory`).toBe('function');
      } else {
        expect(result?.keys.length ?? 0, `${path} attached nothing to the fake window`).toBeGreaterThan(0);
      }
    });
  }
});

describe('P3 (D-298) · queue-card.js contract guards', () => {
  it('exposes the card factory and the exported actionsFor before queue.js boots', () => {
    const features = (globals?.window as any)?.YTVDLTQueueFeatures ?? {};
    expect(typeof features.card, 'createQueueCard factory must be registered').toBe('function');
    expect(typeof features.actionsFor, 'exported button matrix for openContextMenu').toBe('function');
  });

  it('never reads the page state: no model.selected / live.active in its source', () => {
    const source = readFileSync(join(UI_SRC, 'pages', 'queue', 'queue-card.js'), 'utf8');
    expect(source, 'selection must go through ctx.isSelected/onSelect')
      .not.toContain('model.selected');
    expect(source, 'the live flag must be injected (actionsFor arg / ctx.isLive)')
      .not.toContain('live.active');
    expect(source).toContain('YTVDLTQueueFeatures');
  });
});

describe('P4A (D-299) · queue-star-prompt.js contract guards', () => {
  it('exposes the independent top-level factory before queue.js boots', () => {
    const factory = (globals?.window as any)?.YTVDLTQueueStarPrompt;
    expect(typeof factory, 'createStarPrompt factory must be registered on its own top-level global')
      .toBe('function');
  });

  it('returns the full controller contract: schedule/maybeCheck/show/close/state/dispose', async () => {
    const factory = (globals?.window as any)?.YTVDLTQueueStarPrompt;
    // The factory is side-effect free: creating an instance with stubs only
    // closes over the ctx and returns the method set (no DOM, no timer).
    const controller = factory({
      doc: {},
      t: (key: string) => key,
      call: () => Promise.resolve({}),
      isLive: () => false,
      getTasks: () => null,
    });
    for (const method of ['schedule', 'maybeCheck', 'show', 'close', 'state', 'dispose'] as const) {
      expect(typeof controller[method], `controller.${method} must be a function`).toBe('function');
    }
    expect(controller.state()).toEqual({ shown: false, checked: false, dialogOpen: false, scheduled: false });
    // dispose() on a fresh instance is a no-op-safe release (no timer, no dialog).
    expect(() => controller.dispose()).not.toThrow();
    expect(controller.state()).toEqual({ shown: false, checked: false, dialogOpen: false, scheduled: false });

    // dispose() (D-299, 业主任务书规则 2) must release the controller's own
    // timer: after scheduling (live + idle queue) a disposed controller never
    // fires the CHECK, and a shown dialog is closed, not left on <body>.
    const ipcCalls: unknown[] = [];
    const stubNode = () => ({
      style: {}, setAttribute() {}, appendChild() {}, addEventListener() {},
      textContent: '', id: '', type: '',
    });
    const hosted = factory({
      doc: { createElement: () => stubNode(), body: { appendChild() {} } },
      t: (key: string) => key,
      call: () => { ipcCalls.push(1); return Promise.resolve({}); },
      isLive: () => true,
      getTasks: () => [],
    });
    hosted.schedule();
    expect(hosted.state()).toEqual({ shown: false, checked: false, dialogOpen: false, scheduled: true });
    hosted.dispose();
    expect(hosted.state()).toEqual({ shown: false, checked: false, dialogOpen: false, scheduled: false });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ipcCalls, 'a disposed controller must never fire the CHECK').toHaveLength(0);

    hosted.show();
    expect(hosted.state()).toEqual({ shown: true, checked: false, dialogOpen: true, scheduled: false });
    hosted.dispose();
    expect(hosted.state()).toEqual({ shown: true, checked: false, dialogOpen: false, scheduled: false });
  });

  it('never reads the page state: no model.selected / live.active in its source', () => {
    const source = readFileSync(join(UI_SRC, 'pages', 'queue', 'queue-star-prompt.js'), 'utf8');
    expect(source, 'the live flag must come from ctx.isLive (never a page-state read)')
      .not.toContain('live.active');
    expect(source, 'the star prompt reasons about the RAW live list via ctx.getTasks')
      .not.toContain('model.selected');
    expect(source).toContain('YTVDLTQueueStarPrompt');
  });
});

describe('P4B (D-300) · queue-task-actions.js contract guards', () => {
  it('exposes the independent top-level factory before queue.js boots', () => {
    const factory = (globals?.window as any)?.YTVDLTQueueTaskActions;
    expect(typeof factory, 'createTaskActions factory must be registered on its own top-level global')
      .toBe('function');
  });

  it('returns the full controller contract: install/openContextMenu/closeContextMenu/requestDelete/performRemoval/clearHistory/state/dispose', () => {
    const factory = (globals?.window as any)?.YTVDLTQueueTaskActions;
    const noop = () => undefined;
    // The factory is side-effect free: creating an instance with stubs only
    // closes over the ctx and returns the method set (no DOM, no listeners).
    const controller = factory({
      doc: {},
      t: (key: string) => key,
      call: () => Promise.resolve({}),
      notify: noop,
      refresh: noop,
      isLive: () => false,
      emit: noop,
      getTasks: () => [],
      getSelectedIds: () => [],
      forgetSelection: noop,
      onAction: noop,
    });
    for (const method of [
      'install', 'openContextMenu', 'closeContextMenu', 'requestDelete',
      'performRemoval', 'clearHistory', 'state', 'dispose',
    ] as const) {
      expect(typeof controller[method], `controller.${method} must be a function`).toBe('function');
    }
    expect(controller.state()).toEqual({ contextTask: null, pending: { mode: 'delete', ids: [] } });
    // dispose() without a prior install() removes nothing and must not throw.
    expect(() => controller.dispose()).not.toThrow();
  });

  it('never reads the page state: no model.selected / live.active / privateModePending in its source', () => {
    const source = readFileSync(join(UI_SRC, 'pages', 'queue', 'queue-task-actions.js'), 'utf8');
    expect(source, 'selection must go through ctx.getSelectedIds/forgetSelection')
      .not.toContain('model.selected');
    expect(source, 'the live flag must come from ctx.isLive').not.toContain('live.active');
    expect(source, 'the enqueue gate is page state (D-239) and stays in queue.js')
      .not.toContain('privateModePending');
    expect(source).toContain('YTVDLTQueueTaskActions');
  });
});

describe('P5 (D-301) · queue-download.js contract guards', () => {
  it('exposes the independent top-level factory before queue.js boots', () => {
    const factory = (globals?.window as any)?.YTVDLTQueueDownload;
    expect(typeof factory, 'createQueueDownload factory must be registered on its own top-level global')
      .toBe('function');
  });

  it('returns the full controller contract: downloadPayload/enqueueSingleDownload/startRealDownload/state/dispose', () => {
    const factory = (globals?.window as any)?.YTVDLTQueueDownload;
    const noop = () => undefined;
    // The factory is side-effect free: creating an instance with stubs only
    // closes over the ctx and returns the method set (no DOM, no listeners).
    const controller = factory({
      doc: {},
      t: (key: string) => key,
      call: () => Promise.resolve({}),
      notify: noop,
      refresh: noop,
      isLive: () => false,
      getChoice: () => ({ kind: 'video', videoQuality: 'best', audioQuality: 'best', audioFormat: 'auto' }),
      getSubtitlePicker: () => null,
      getPlaylistImport: () => null,
    });
    for (const method of [
      'downloadPayload', 'enqueueSingleDownload', 'startRealDownload', 'state', 'dispose',
    ] as const) {
      expect(typeof controller[method], `controller.${method} must be a function`).toBe('function');
    }
    // state() is the snapshot of the moved page state (enqueueing flag + the
    // two transient overlays + the per-submission pre-check scope).
    expect(controller.state()).toEqual({
      enqueueing: false, cancelled: false, operationId: '',
      cancelBarOpen: false, confirmOpen: false,
    });
    // dispose() without any open overlay is a no-op-safe release.
    expect(() => controller.dispose()).not.toThrow();
    // downloadPayload builds the payload through ctx.getChoice() — the shape
    // is byte-identical to the pre-split D-83 contract (no subtitle ticket
    // when the picker accessor returns null).
    expect(controller.downloadPayload('https://example.com/watch?v=1')).toEqual({
      url: 'https://example.com/watch?v=1', kind: 'video', quality: 'best',
    });
  });

  it('never reads the page state: no live.active / privateModePending / component handles in its source', () => {
    const source = readFileSync(join(UI_SRC, 'pages', 'queue', 'queue-download.js'), 'utf8');
    expect(source, 'the live flag must come from ctx.isLive (no bridge read inside the module)')
      .not.toContain('live.active');
    expect(source, 'the D-239 enqueue gate lives inside the page gated call')
      .not.toContain('privateModePending');
    expect(source, 'the subtitle picker is page-owned — ctx.getSubtitlePicker only')
      .not.toContain('subtitlePicker');
    expect(source, 'the playlist selector is page-owned — ctx.getPlaylistImport only')
      .not.toContain('playlistImport');
    expect(source).toContain('YTVDLTQueueDownload');
  });
});
