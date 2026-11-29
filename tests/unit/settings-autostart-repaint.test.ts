import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * D-166 follow-up: the main process now reports the HKCU Run truth on the
 * SETTINGS_GET snapshot (`autostart`), but the settings page only repainted
 * theme / paths / the two update switches from it — the checkbox stayed at its
 * `__YTVDLT_SETTINGS__` fallback, which the packaged app never injects. This
 * drives the SAME source slices the page runs and asserts the checkbox follows
 * the snapshot. Live-only by construction: without a bridge the callback never
 * runs, so the frozen static baselines are untouched.
 *
 * P2 (D-297): the snapshot repaint split with its panels — settings.js keeps
 * paintTheme + the autostart checkbox and fans the snapshot out to the panels
 * via `ctx.notify`; each panel owns its `repaint…OnSnapshot` handler. The
 * harness below therefore runs FOUR slices against ONE shared context (the
 * same handlers, registered in the page's install order), so every assertion
 * from the pre-split file is preserved verbatim.
 */
// Handbook pit 33 / D-158: windows-latest checks sources out with CRLF
// (.gitattributes pins *.mjs only), and the multi-line endMarker below spans
// lines — a `\n` marker never matches a `\r\n` file, so the slice collapses
// and every case in this file would fail on CI only. Normalize at the input
// boundary; the assertions themselves are untouched.
const settingsSource = readFileSync('packages/ui/src/pages/settings/settings.js', 'utf8').replace(/\r\n/g, '\n');
const panelSource = (name: string): string =>
  readFileSync(`packages/ui/src/pages/settings/panels/${name}`, 'utf8').replace(/\r\n/g, '\n');

function harness(snapshot: unknown, initial: { autostart: boolean; appAuto: boolean; engineAuto: boolean }) {
  const autostart = { checked: initial.autostart };
  const appAuto = { checked: initial.appAuto };
  const engineAuto = { checked: initial.engineAuto };
  // D-286: the snapshot callback now also repaints the installer-cleanup
  // switch. This harness runs SLICES of settings.js and the panels, so every
  // local a slice touches has to exist in the context — a missing one aborts
  // the callback and silently keeps the defaults (exactly what happened
  // before the D-286 line).
  const cleanupAuto = { checked: true };
  const paintedPaths: unknown[] = [];
  let themePaints = 0;
  const nodes: Record<string, { checked: boolean }> = {
    'settings-app-auto': appAuto,
    'settings-update-cleanup': cleanupAuto,
    'settings-engine-auto': engineAuto,
  };
  const snapshotHandlers: Array<(value: unknown) => void> = [];
  const context: Record<string, unknown> = {
    invokeBridge: () => (snapshot === undefined ? null : Promise.resolve(snapshot)),
    paintTheme: () => { themePaints += 1; },
    paintPaths: (value: unknown) => { paintedPaths.push(value); },
    autostart,
    snapshotHandlers,
    doc: { getElementById: (id: string) => nodes[id] ?? null },
  };
  // settings.js: the page-level callback — paintTheme + autostart + fan-out.
  const start = settingsSource.indexOf('var pendingSettings = invokeBridge');
  const endMarker = '}).catch(function () { /* keep the defaults */ });\n    }';
  const end = settingsSource.indexOf(endMarker, start) + endMarker.length;
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  runInNewContext(settingsSource.slice(start, end), context);
  // The three panels: their `repaint…OnSnapshot` handlers, sliced out of the
  // factory (each is self-contained: it re-reads its own nodes from `doc`).
  const handlerEndMarker = '    /* --- wiring (P2 D-297)';
  for (const [name, panel] of [
    ['paths-panel.js', panelSource('paths-panel.js')],
    ['engine-panel.js', panelSource('engine-panel.js')],
    ['app-update-panel.js', panelSource('app-update-panel.js')],
  ] as const) {
    const handlerStart = panel.indexOf('function repaint');
    const handlerEnd = panel.indexOf(handlerEndMarker, handlerStart);
    expect(handlerStart, `${name} must define its snapshot handler`).toBeGreaterThan(-1);
    expect(handlerEnd, `${name} handler slice end marker`).toBeGreaterThan(handlerStart);
    runInNewContext(panel.slice(handlerStart, handlerEnd), context);
  }
  // P2 install order: paths → engine → appUpdate (cache/template register none).
  snapshotHandlers.push(
    context.repaintPathsOnSnapshot as (value: unknown) => void,
    context.repaintEngineSwitchOnSnapshot as (value: unknown) => void,
    context.repaintUpdateSwitchesOnSnapshot as (value: unknown) => void,
  );
  return { autostart, appAuto, engineAuto, cleanupAuto, paintedPaths, themePaints: () => themePaints };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

describe('settings autostart · the snapshot repaints the checkbox (D-166 follow-up)', () => {
  it('consumes the registry-backed snapshot value (stale false -> true)', async () => {
    const app = harness(
      { autostart: true, autoCheckAppUpdate: true, autoCheckEngineUpdate: false, theme: 'dark', videoDir: 'C:/v' },
      { autostart: false, appAuto: false, engineAuto: true },
    );
    await flush();
    expect(app.autostart.checked).toBe(true);
    // The pre-existing snapshot repaints keep working.
    expect(app.appAuto.checked).toBe(true);
    expect(app.engineAuto.checked).toBe(false);
    expect(app.paintedPaths).toHaveLength(1);
    expect(app.themePaints()).toBe(1);
  });

  it('corrects a stale checked box to false', async () => {
    const app = harness(
      { autostart: false, autoCheckAppUpdate: false, autoCheckEngineUpdate: false },
      { autostart: true, appAuto: true, engineAuto: true },
    );
    await flush();
    expect(app.autostart.checked).toBe(false);
  });

  it('stays untouched when no bridge answers (static preview is live-only)', async () => {
    const app = harness(undefined, { autostart: false, appAuto: false, engineAuto: false });
    await flush();
    expect(app.autostart.checked).toBe(false);
    expect(app.appAuto.checked).toBe(false);
    expect(app.paintedPaths).toHaveLength(0);
    expect(app.themePaints()).toBe(0);
  });

  it('stays untouched when the snapshot carries no autostart key', async () => {
    const app = harness(
      { autoCheckAppUpdate: true, autoCheckEngineUpdate: true },
      { autostart: true, appAuto: false, engineAuto: false },
    );
    await flush();
    expect(app.autostart.checked).toBe(true);
    expect(app.appAuto.checked).toBe(true);
  });

  // D-286: the installer-cleanup switch follows the same snapshot rule.
  it('D-286: repaints the installer-cleanup switch from the snapshot', async () => {
    const app = harness(
      { autostart: false, autoCleanUpdateInstaller: false },
      { autostart: false, appAuto: true, engineAuto: true },
    );
    await flush();
    expect(app.cleanupAuto.checked).toBe(false);
  });

  it('D-286: keeps the default (ON) when the snapshot has no cleanup key', async () => {
    const app = harness(
      { autostart: false },
      { autostart: false, appAuto: true, engineAuto: true },
    );
    await flush();
    expect(app.cleanupAuto.checked).toBe(true);
  });
});
