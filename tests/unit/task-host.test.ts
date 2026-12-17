/**
 * M4-3 · TaskHost boot wiring (config concurrency + snapshot restore).
 *
 * Verifies the production seam without Electron: injected ports, a real
 * ConfigStore and a real TaskStore over the in-memory filesystem.
 */
import { describe, it, expect } from 'vitest';
import { createDefaultConfig } from '@ytvdlt/core';
import type { DownloadEngine, DownloadRequest, EngineEvent, TaskRecord } from '@ytvdlt/shared';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';
import { createTaskHost } from '../../apps/desktop/src/main/task-host.js';

const mediaInfo = () => ({
  id: 'fixture', title: 'fixture', uploader: null, uploader_id: null, duration: 10,
  thumbnail: null, webpage_url: 'https://example.org/v', extractor_key: 'generic',
  description: null, upload_date: null, ext: 'mp4', formats: [], subtitles: {},
  automatic_captions: {}, chapters: null, _type: 'video' as const,
});

const request = (taskId: string): DownloadRequest => ({
  taskId, url: 'https://example.org/v',
  format: { quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null, extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto', audioFormat: null, audioMultistreams: false },
  subtitle: { enabled: false, languages: 'en.*', autoCaptions: false, skipTranslated: true, convertTo: 'none', embed: false, keepSubtitleFile: false },
  paths: { videoDir: 'C:/out', audioDir: 'C:/out', commandDir: 'C:/cmd', privateMode: false, subdirByExtractor: false, subdirByPlaylist: false, outputTemplate: '%(title)s.%(ext)s', tempDir: 'C:/temp' },
  network: { rateLimit: null, proxy: null, cookiesFile: null, userAgent: null, ipv4Only: false, concurrentFragments: null, aria2cPath: null },
  advanced: { sponsorblockRemove: null, downloadSections: null, splitChapters: false, customTitle: null, debug: false, downloadArchive: null, customCommand: null },
});

const record = (id: string, state: TaskRecord['state'], percent: number | null = null): TaskRecord => ({
  id, url: 'https://example.org/v', kind: 'video', state,
  createdAt: '2026-11-05T00:00:00.000Z', updatedAt: '2026-11-05T00:00:00.000Z',
  mediaInfo: null, request: request(id), artifacts: [], lastPercent: percent,
  error: null, privateMode: false, postprocessed: false,
});

function engine(counter: { downloads: number }): DownloadEngine {
  return {
    async version() { return 'fake'; },
    async probe() { return mediaInfo(); },
    async probePlaylist() { throw new Error('not used'); },
    download(req: DownloadRequest, onEvent: (e: EngineEvent) => void) {
      counter.downloads += 1;
      queueMicrotask(() => onEvent({
        type: 'completed', taskId: req.taskId,
        artifacts: [{ taskId: req.taskId, path: `C:/out/${req.taskId}.mp4`, kind: 'video', sizeBytes: 1 }],
      }));
      return { pid: 1, cancel: async () => true };
    },
    async selfUpdate() {
      return { fromVersion: '', toVersion: '', channel: 'stable', changed: false };
    },
  };
}

const verifier = {
  async verify() {
    return {
      taskId: 'x', artifacts: [], postprocessed: false,
      criteria: [{ id: 'C1' as const, status: 'PASS' as const, detail: 'ok' }],
      ok: true, failureCode: null, durationMs: 1,
    };
  },
};

const configWith = (concurrency: unknown): string => {
  const doc = createDefaultConfig('2026-11-05T00:00:00.000Z');
  doc.domains.general = { ...doc.domains.general, concurrency };
  return `${JSON.stringify(doc, null, 2)}\n`;
};

const CONFIG_PATH = 'C:/Users/test/AppData/Roaming/YTVDLT/config/config.json';
const SNAPSHOT_PATH = 'C:/Users/test/AppData/Roaming/YTVDLT/config/tasks.json';

const setup = (files: Array<[string, string]> = []) => {
  const mem = createInMemoryPorts();
  for (const [path, text] of files) mem.state.files.set(path, text);
  const counter = { downloads: 0 };
  return { mem, counter };
};

describe('M4-3 · TaskHost boot', () => {
  it('uses the default concurrency 3 on a clean install and performs no downloads', async () => {
    const { mem, counter } = setup();
    const host = await createTaskHost({
      ports: mem.ports, engine: engine(counter), verifier,
      jsRuntimePath: 'C:/runtime/node.exe',
    });
    expect(host.concurrency).toBe(3);
    expect(host.queue.concurrency).toBe(3);
    expect(host.restore).toEqual({
      restored: 0, interrupted: 0, skipped: 0, empty: true,
      load: { status: 'missing', skippedRecords: 0, backupPath: null, writeBlocked: false, error: null },
    });
    expect(counter.downloads).toBe(0);
  });

  it('honours general.concurrency from the config file', async () => {
    const { mem, counter } = setup([[CONFIG_PATH, configWith(5)]]);
    const host = await createTaskHost({
      ports: mem.ports, engine: engine(counter), verifier,
      jsRuntimePath: 'C:/runtime/node.exe',
    });
    expect(host.concurrency).toBe(5);
  });

  it('clamps an out-of-range configured value', async () => {
    for (const [stored, expected] of [[0, 1], [99, 8], ['4', 4]] as Array<[unknown, number]>) {
      const { mem, counter } = setup([[CONFIG_PATH, configWith(stored)]]);
      const host = await createTaskHost({
        ports: mem.ports, engine: engine(counter), verifier,
        jsRuntimePath: 'C:/runtime/node.exe',
      });
      expect(host.concurrency).toBe(expected);
    }
  });

  it('an explicit option overrides the config file', async () => {
    const { mem, counter } = setup([[CONFIG_PATH, configWith(5)]]);
    const host = await createTaskHost({
      ports: mem.ports, engine: engine(counter), verifier,
      jsRuntimePath: 'C:/runtime/node.exe', concurrency: 2,
    });
    expect(host.concurrency).toBe(2);
  });

  it('restores a previous snapshot without starting it', async () => {
    const { mem, counter } = setup([[
      SNAPSHOT_PATH,
      JSON.stringify({ schemaVersion: 1, savedAt: '2026-11-05T00:00:00.000Z', tasks: [record('t1', 'Running', 42)] }),
    ]]);
    const host = await createTaskHost({
      ports: mem.ports, engine: engine(counter), verifier,
      jsRuntimePath: 'C:/runtime/node.exe',
    });
    expect(host.restore).toMatchObject({ restored: 1, interrupted: 1 });
    expect(host.queue.get('t1')?.state).toBe('Canceled');
    expect(host.queue.get('t1')?.lastPercent).toBe(42);
    expect(counter.downloads).toBe(0);
  });
});

const NEW_WORK = 'C:/Users/test/AppData/Roaming/YTVDLT/work';

const configWithDomains = (proxy: string, tempDir: string): string => {
  const doc = createDefaultConfig('2026-11-05T00:00:00.000Z');
  doc.domains.network = { ...doc.domains.network, proxy };
  doc.domains.paths = { ...doc.domains.paths, tempDir };
  return `${JSON.stringify(doc, null, 2)}\n`;
};

const restoreWith = async (
  req: DownloadRequest,
  options: { config?: string; expandPath?: (raw: string) => string } = {},
) => {
  const snapshot = JSON.stringify({
    schemaVersion: 1, savedAt: '2026-11-05T00:00:00.000Z',
    tasks: [{ ...record('t1', 'Canceled'), request: req }],
  });
  const files: Array<[string, string]> = [[SNAPSHOT_PATH, snapshot]];
  if (options.config !== undefined) files.push([CONFIG_PATH, options.config]);
  const { mem, counter } = setup(files);
  const host = await createTaskHost({
    ports: mem.ports, engine: engine(counter), verifier, jsRuntimePath: 'C:/runtime/node.exe',
    internalWorkDir: NEW_WORK,
    ...(options.expandPath === undefined ? {} : { expandPath: options.expandPath }),
  });
  return host.queue.get('t1');
};

describe('D-358 · restored request repair after a data-directory move', () => {
  it('rebases a legacy install-dir work path onto the current data directory', async () => {
    const base = request('t1');
    const stale = { ...base, paths: { ...base.paths, tempDir: 'C:/Program Files/YTVDLT/work/t1' } };
    const restored = await restoreWith(stale);
    expect(restored?.request?.paths.tempDir).toBe(`${NEW_WORK}/t1`);
    expect(restored?.request?.paths.videoDir).toBe('C:/out');
    expect(restored?.request?.paths.outputTemplate).toBe('%(title)s.%(ext)s');
  });

  it('keeps a current work path and non-work temp paths unchanged', async () => {
    const base = request('t1');
    const current = await restoreWith({ ...base, paths: { ...base.paths, tempDir: `${NEW_WORK}/t1` } });
    expect(current?.request?.paths.tempDir).toBe(`${NEW_WORK}/t1`);
    const fallback = await restoreWith({
      ...base, paths: { ...base.paths, tempDir: 'D:/out/.ytvdlt-incomplete/t1' },
    });
    expect(fallback?.request?.paths.tempDir).toBe('D:/out/.ytvdlt-incomplete/t1');
    const custom = await restoreWith({ ...base, paths: { ...base.paths, tempDir: 'D:/MyTemp/t1' } });
    expect(custom?.request?.paths.tempDir).toBe('D:/MyTemp/t1');
  });

  it('does not rebase a user-configured temp folder that happens to be named work', async () => {
    const base = request('t1');
    const restored = await restoreWith(
      { ...base, paths: { ...base.paths, tempDir: 'D:/work/t1' } },
      {
        config: configWithDomains('', 'D:/work'),
        expandPath: (raw) => raw.replace('%USERVIDEOS%', 'C:/Users/test/Videos'),
      },
    );
    expect(restored?.request?.paths.tempDir).toBe('D:/work/t1');
  });

  it('rebases a private-mode work path onto the expanded private root', async () => {
    const base = request('t1');
    const restored = await restoreWith(
      { ...base, paths: { ...base.paths, privateMode: true, tempDir: 'C:/OldInstall/work/t1' } },
      {
        expandPath: (raw) => raw.replace('%LOCALAPPDATA%', 'C:/Users/test/AppData/Local')
          .replace('%USERVIDEOS%', 'C:/Users/test/Videos'),
      },
    );
    expect(restored?.request?.paths.tempDir).toBe('C:/Users/test/AppData/Local/YTVDLT/private/work/t1');
  });

  it('still re-injects the current proxy from live config (D-236 preserved)', async () => {
    const base = request('t1');
    const restored = await restoreWith(
      { ...base, paths: { ...base.paths, tempDir: 'C:/OldInstall/work/t1' } },
      { config: configWithDomains('http://127.0.0.1:7890', '') },
    );
    expect(restored?.request?.network.proxy).toBe('http://127.0.0.1:7890');
    expect(restored?.request?.paths.tempDir).toBe(`${NEW_WORK}/t1`);
  });
});
