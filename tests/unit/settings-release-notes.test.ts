import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { installUiGlobals, loadUiModule } from './helpers/ui-harness.js';

/**
 * D-287 · “本版更新内容”: the notes bundled with the running build.
 *
 * Two independent surfaces are pinned here:
 *   1. `release-notes.js` — the data module (version lookup + both languages);
 *   2. the settings-page block that renders it — a repeated click must toggle
 *      the panel, never consume the notes once and lose them.
 */
const moduleSource = readFileSync('packages/ui/src/pages/settings/release-notes.js', 'utf8');
const pageSource = readFileSync('packages/ui/src/pages/settings/settings.js', 'utf8');

function loadBook(): any {
  const sandbox: Record<string, unknown> = {};
  runInNewContext(moduleSource, sandbox);
  return sandbox['YTVDLTReleaseNotes'];
}

function makeNode(id: string, hidden = 'true') {
  return {
    id,
    textContent: '',
    attributes: { hidden } as Record<string, string>,
    listeners: {} as Record<string, () => void>,
    setAttribute(key: string, value: string) { this.attributes[key] = value; },
    getAttribute(key: string) { return this.attributes[key]; },
    addEventListener(event: string, callback: () => void) { this.listeners[event] = callback; },
  };
}

function harness(options: {
  entry: { version: string; date: string; zh: string; en: string } | null;
  locale?: 'zh-CN' | 'en';
  label?: string;
}) {
  const nodes = new Map<string, ReturnType<typeof makeNode>>([
    ['settings-app-whatsnew', makeNode('settings-app-whatsnew')],
    ['settings-release-notes', makeNode('settings-release-notes')],
    ['settings-release-notes-head', makeNode('settings-release-notes-head')],
    ['settings-release-notes-body', makeNode('settings-release-notes-body')],
  ]);
  const doc = { getElementById: (id: string) => nodes.get(id) ?? null };
  const context: Record<string, unknown> = {
    doc,
    t: (key: string) => key,
    THEME_STATE: { locale: options.locale ?? 'zh-CN' },
    global: {
      document: doc,
      YTVDLTAppVersion: { label: () => options.label ?? 'v0.3.3' },
      YTVDLTReleaseNotes: { forVersion: () => options.entry },
    },
  };
  const start = pageSource.indexOf('    // D-287: "本版更新内容"');
  const end = pageSource.indexOf('    // The persisted values are the truth', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  runInNewContext(pageSource.slice(start, end), context);
  return {
    node: (id: string) => nodes.get(id)!,
    click: () => nodes.get('settings-app-whatsnew')!.listeners['click']?.(),
  };
}

const ENTRY = {
  version: '0.3.3',
  date: '2026-11-26',
  zh: '中文说明正文',
  en: 'English notes body',
};

describe('D-287 · bundled release notes data', () => {
  it('resolves the shipped version with or without a leading v', () => {
    const book = loadBook();
    expect(book).toBeDefined();
    expect(book.forVersion('0.3.3')).toBeTruthy();
    expect(book.forVersion('v0.3.3')).toBe(book.forVersion('0.3.3'));
    expect(book.forVersion('0.3.2')).toBeNull();
    expect(book.forVersion('')).toBeNull();
    expect(book.versions()).toContain('0.3.3');
  });

  it('carries both languages and a date for every entry', () => {
    for (const version of loadBook().versions() as string[]) {
      const entry = loadBook().forVersion(version);
      expect(entry.zh.length).toBeGreaterThan(80);
      expect(entry.en.length).toBeGreaterThan(80);
      expect(entry.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

describe('D-287 · settings page renders the notes repeatedly', () => {
  it('opens with the head/body for the running version, then closes on a second click', () => {
    const h = harness({ entry: ENTRY });
    h.click();
    expect(h.node('settings-release-notes').getAttribute('hidden')).toBe('false');
    expect(h.node('settings-app-whatsnew').getAttribute('aria-expanded')).toBe('true');
    expect(h.node('settings-release-notes-head').textContent).toBe('0.3.3 · 2026-11-26');
    expect(h.node('settings-release-notes-body').textContent).toBe(ENTRY.zh);

    // Closing hides the panel but never clears the text: reopening is the point.
    h.click();
    expect(h.node('settings-release-notes').getAttribute('hidden')).toBe('true');
    expect(h.node('settings-app-whatsnew').getAttribute('aria-expanded')).toBe('false');
    h.click();
    expect(h.node('settings-release-notes').getAttribute('hidden')).toBe('false');
    expect(h.node('settings-release-notes-body').textContent).toBe(ENTRY.zh);
  });

  it('follows the active language', () => {
    const h = harness({ entry: ENTRY, locale: 'en' });
    h.click();
    expect(h.node('settings-release-notes-body').textContent).toBe(ENTRY.en);
  });

  it('stays honest when this build carries no notes for the version', () => {
    const h = harness({ entry: null, label: 'v9.9.9' });
    h.click();
    expect(h.node('settings-release-notes').getAttribute('hidden')).toBe('false');
    expect(h.node('settings-release-notes-body').textContent).toBe('settings.app.notesEmpty');
  });
});

/**
 * D-337 · 同一个数据模块的 **import 装载路线**。
 *
 * 上面的用例用 `runInNewContext` 跑源码，v8 覆盖率提供器一个字节都看不到
 * （D-187）：这个文件在覆盖率报告里是 0%，每发一版追加的说明都在把 `packages/ui`
 * 的组覆盖率往下拉。这里用共享装载架真实 `import()` 一遍，让它真正被统计。
 */
describe('D-337 · release-notes.js 走 import 装载路线', () => {
  it('forVersion / versions 可用，每个版本都带日期与双语正文', async () => {
    const globals = installUiGlobals();
    try {
      await loadUiModule('pages/settings/release-notes.js', globals);
      const book = (globalThis as unknown as {
        YTVDLTReleaseNotes?: {
          forVersion(version: string): { version: string; date: string; zh: string; en: string } | null;
          versions(): string[];
        };
      }).YTVDLTReleaseNotes;
      expect(typeof book?.forVersion).toBe('function');

      const versions = book!.versions();
      expect(versions.length).toBeGreaterThan(0);
      expect(new Set(versions).size).toBe(versions.length);
      for (const version of versions) {
        const entry = book!.forVersion(version);
        expect(entry).not.toBeNull();
        expect(entry!.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(entry!.zh.length).toBeGreaterThan(0);
        expect(entry!.en.length).toBeGreaterThan(0);
      }
      // 新版在前：版本号单调递减。
      const numeric = versions.map((version) => version.split('.').map(Number));
      for (let i = 1; i < numeric.length; i += 1) {
        const [major, minor, patch] = numeric[i - 1];
        const [nextMajor, nextMinor, nextPatch] = numeric[i];
        expect(major * 10000 + minor * 100 + patch)
          .toBeGreaterThan(nextMajor * 10000 + nextMinor * 100 + nextPatch);
      }
    } finally {
      globals.restore();
    }
  });

  it('随包说明必须覆盖当前版本号（D-287：不补就打包，设置页只会显示「此版本没有附带更新说明」）', async () => {
    const globals = installUiGlobals();
    try {
      await loadUiModule('pages/settings/release-notes.js', globals);
      const book = (globalThis as unknown as {
        YTVDLTReleaseNotes?: { forVersion(version: string): unknown };
      }).YTVDLTReleaseNotes;
      const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
      expect(book!.forVersion(version)).not.toBeNull();
    } finally {
      globals.restore();
    }
  });
});
