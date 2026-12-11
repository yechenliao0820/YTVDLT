/**
 * A2 (D-343) · TaskQueue × 认证租约 —— P0 验收的核心。
 *
 * 断言重点：
 *   - 同一任务的 probe 与 download 用**同一份**工作文件；
 *   - 完成 / 失败 / 取消都会释放租约，不留凭据文件；
 *   - 租约路径只进**运行时副本**，`record.request` 与 `tasks.json` 都不含它；
 *   - 绑定失效是明确错误，不换账号、不静默匿名；
 *   - 没有 authLease 依赖时行为与 A2 之前逐字相同（回归）。
 */
import { describe, expect, it } from 'vitest';
import {
  TaskQueue, TaskStore, HistoryStore, type AuthLeaseAcquire,
} from '@ytvdlt/core';
import type {
  DownloadEngine, DownloadRequest, EngineEvent, MediaInfo, ProbeOptions, TaskRecord,
} from '@ytvdlt/shared';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';

const PROFILE = '11111111-2222-3333-4444-555555555555';
const LEASE_PATH = 'C:/data/auth-work/lease-1/cookies.txt';

const mediaInfo = (): MediaInfo => ({
  id: 'fixture', title: 'fixture', uploader: null, uploader_id: null, duration: 10,
  thumbnail: null, webpage_url: 'https://example.com/v', extractor_key: 'generic',
  description: null, upload_date: null, ext: 'mp4',
  formats: [{
    format_id: '0', ext: 'mp4', width: 320, height: 240, vcodec: 'h264', acodec: 'aac',
    filesize: 1, filesize_approx: null, tbr: 1, fps: 25, format_note: null,
  }],
  subtitles: {}, automatic_captions: {}, chapters: null, _type: 'video',
});

const request = (taskId: string, cookiesFile: string | null = null): DownloadRequest => ({
  taskId, url: 'https://example.com/v',
  format: {
    quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null,
    extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto', audioFormat: null,
    audioMultistreams: false,
  },
  subtitle: {
    enabled: false, languages: 'en.*', autoCaptions: false, skipTranslated: true,
    convertTo: 'none', embed: false, keepSubtitleFile: false,
  },
  paths: {
    videoDir: 'C:/out', audioDir: 'C:/out', commandDir: 'C:/cmd', privateMode: false,
    subdirByExtractor: false, subdirByPlaylist: false, outputTemplate: '%(title)s.%(ext)s',
    tempDir: 'C:/temp',
  },
  network: {
    rateLimit: null, proxy: null, cookiesFile, userAgent: null, ipv4Only: false,
    concurrentFragments: null, aria2cPath: null,
  },
  advanced: {
    sponsorblockRemove: null, downloadSections: null, splitChapters: false, customTitle: null,
    debug: false, downloadArchive: null, customCommand: null,
  },
});

const record = (taskId: string, bound: boolean, cookiesFile: string | null = null): TaskRecord => ({
  id: taskId, url: 'https://example.com/v', kind: 'video', state: 'Idle',
  createdAt: '2026-12-11T00:00:00.000Z', updatedAt: '2026-12-11T00:00:00.000Z',
  mediaInfo: null, request: request(taskId, cookiesFile), artifacts: [], lastPercent: null,
  error: null, privateMode: false, postprocessed: false,
  ...(bound ? { auth: { profileId: PROFILE, providerId: 'manual:example.com', boundAt: '2026-12-11T00:00:00.000Z' } } : {}),
});

interface EngineLog {
  probeOpts: ProbeOptions[];
  downloadRequests: DownloadRequest[];
}

function engine(log: EngineLog, behaviour: 'completed' | 'failed' = 'completed'): DownloadEngine {
  return {
    async version() { return 'fake'; },
    async probe(_url: string, opts: ProbeOptions) {
      log.probeOpts.push(opts);
      return mediaInfo();
    },
    async probePlaylist() {
      throw { code: 'UNKNOWN', message: 'x', detail: '', retryable: false, report: 'x' };
    },
    download(req: DownloadRequest, onEvent: (e: EngineEvent) => void) {
      log.downloadRequests.push(req);
      queueMicrotask(() => {
        if (behaviour === 'failed') {
          onEvent({
            type: 'failed', taskId: req.taskId,
            error: { code: 'UNKNOWN', message: 'boom', detail: '', retryable: true, report: 'x' },
          });
          return;
        }
        onEvent({
          type: 'completed', taskId: req.taskId,
          artifacts: [{ taskId: req.taskId, path: `${req.paths.videoDir}/${req.taskId}.mp4`, kind: 'video', sizeBytes: 1 }],
        });
      });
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

interface LeaseLog {
  acquired: string[];
  released: string[];
  answer: AuthLeaseAcquire;
}

function authLease(log: LeaseLog) {
  return {
    async acquire(input: { scopeId: string }): Promise<AuthLeaseAcquire> {
      log.acquired.push(input.scopeId);
      return log.answer;
    },
    async release(scopeId: string): Promise<void> {
      log.released.push(scopeId);
    },
  };
}

function build(options: {
  bound?: boolean;
  cookiesFile?: string | null;
  behaviour?: 'completed' | 'failed';
  withLease?: boolean;
  answer?: AuthLeaseAcquire;
  snapshotPath?: string;
} = {}) {
  const { ports, state } = createInMemoryPorts();
  const log: EngineLog = { probeOpts: [], downloadRequests: [] };
  const leaseLog: LeaseLog = {
    acquired: [], released: [],
    answer: options.answer ?? { ok: true, cookiesFile: LEASE_PATH },
  };
  const store = new TaskStore({ ports, ...(options.snapshotPath === undefined ? {} : { filePath: options.snapshotPath }) });
  const queue = new TaskQueue({
    ports,
    engine: engine(log, options.behaviour ?? 'completed'),
    verifier,
    history: new HistoryStore({ ports }),
    taskStore: store,
    jsRuntimePath: 'C:/node.exe',
    concurrency: 1,
    persistIntervalMs: 0,
    ...(options.withLease === false ? {} : { authLease: authLease(leaseLog) }),
  });
  return { queue, log, leaseLog, state, ports, store };
}

const waitFor = async (predicate: () => boolean, timeoutMs = 2000): Promise<void> => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timeout');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
};

describe('TaskQueue × auth lease · 同一份工作文件', () => {
  it('probe and download read the SAME cookie working copy', async () => {
    const { queue, log } = build({ bound: true });
    await queue.enqueue(record('t1', true));
    await waitFor(() => queue.get('t1')?.state === 'Completed');
    expect(log.probeOpts).toHaveLength(1);
    expect(log.probeOpts[0]?.cookiesFile).toBe(LEASE_PATH);
    expect(log.downloadRequests).toHaveLength(1);
    expect(log.downloadRequests[0]?.network.cookiesFile).toBe(LEASE_PATH);
  });

  it('keeps the lease path out of record.request (runtime copy only)', async () => {
    const { queue } = build({ bound: true });
    await queue.enqueue(record('t1', true));
    await waitFor(() => queue.get('t1')?.state === 'Completed');
    expect(queue.get('t1')?.request?.network.cookiesFile).toBeNull();
  });

  it('passes the profile binding down, never re-resolving', async () => {
    const { queue, leaseLog } = build({ bound: true });
    await queue.enqueue(record('t1', true));
    await waitFor(() => queue.get('t1')?.state === 'Completed');
    expect(leaseLog.acquired).toEqual(['t1']);
  });
});

describe('TaskQueue × auth lease · 清理', () => {
  it('releases the lease after a successful run', async () => {
    const { queue, leaseLog } = build({ bound: true });
    await queue.enqueue(record('t1', true));
    await waitFor(() => queue.get('t1')?.state === 'Completed');
    expect(leaseLog.released).toEqual(['t1']);
  });

  it('releases the lease after a failed run', async () => {
    const { queue, leaseLog } = build({ bound: true, behaviour: 'failed' });
    await queue.enqueue(record('t1', true));
    await waitFor(() => queue.get('t1')?.state === 'Error');
    expect(leaseLog.released).toEqual(['t1']);
  });

  it('releases the lease after a cancelled run', async () => {
    const { queue, leaseLog } = build({ bound: true, behaviour: 'failed' });
    await queue.enqueue(record('t1', true));
    await waitFor(() => queue.get('t1')?.state !== 'Idle' && queue.get('t1')?.state !== 'FetchingInfo');
    await queue.cancel('t1');
    await waitFor(() => leaseLog.released.length === 1);
    expect(leaseLog.released).toEqual(['t1']);
  });
});

describe('TaskQueue × auth lease · 明确错误，不换账号', () => {
  it('fails the task with the credential code and spawns nothing', async () => {
    const { queue, log, leaseLog } = build({
      bound: true, answer: { ok: false, code: 'AUTH_PROFILE_MISSING' },
    });
    await queue.enqueue(record('t1', true));
    await waitFor(() => queue.get('t1')?.state === 'Error');
    expect(queue.get('t1')?.error?.code).toBe('AUTH_PROFILE_MISSING');
    expect(log.probeOpts).toHaveLength(0);
    expect(log.downloadRequests).toHaveLength(0);
    // Released anyway — the refusal path must not leak a scope.
    expect(leaseLog.released).toEqual(['t1']);
  });

  it('carries no path and no cookie into the error', async () => {
    const { queue } = build({ bound: true, answer: { ok: false, code: 'AUTH_CREDENTIAL_UNAVAILABLE' } });
    await queue.enqueue(record('t1', true));
    await waitFor(() => queue.get('t1')?.state === 'Error');
    const error = queue.get('t1')?.error;
    expect(error?.detail).toBe('');
    expect(error?.report).not.toContain('auth-work');
  });

  it('runs anonymously when the port answers "no cookies"', async () => {
    const { queue, log } = build({ bound: false, answer: { ok: true, cookiesFile: null } });
    await queue.enqueue(record('t1', false));
    await waitFor(() => queue.get('t1')?.state === 'Completed');
    expect(log.probeOpts[0]?.cookiesFile).toBeUndefined();
    expect(log.downloadRequests[0]?.network.cookiesFile).toBeNull();
  });
});

describe('TaskQueue × auth lease · 回归', () => {
  it('without the port the request keeps its own legacy cookie file', async () => {
    const { queue, log } = build({ withLease: false, cookiesFile: 'C:/legacy.txt' });
    await queue.enqueue(record('t1', false, 'C:/legacy.txt'));
    await waitFor(() => queue.get('t1')?.state === 'Completed');
    expect(log.probeOpts[0]?.cookiesFile).toBeUndefined();
    expect(log.downloadRequests[0]?.network.cookiesFile).toBe('C:/legacy.txt');
  });
});

describe('TaskQueue × auth lease · 快照与恢复', () => {
  it('never writes the lease path (or the legacy path) into tasks.json', async () => {
    const { queue, state } = build({
      bound: true, cookiesFile: 'C:/legacy.txt', snapshotPath: 'C:/cfg/tasks.json',
    });
    await queue.enqueue(record('t1', true, 'C:/legacy.txt'));
    await waitFor(() => queue.get('t1')?.state === 'Completed');
    const snapshot = state.files.get('C:/cfg/tasks.json') ?? '';
    expect(snapshot).not.toContain('auth-work');
    expect(snapshot).not.toContain(LEASE_PATH);
    expect(snapshot).not.toContain('C:/legacy.txt');
    // The stable, non-sensitive binding IS kept.
    expect(snapshot).toContain(PROFILE);
  });

  it('restores a bound record and re-acquires at run time', async () => {
    const { queue, leaseLog } = build({ bound: true });
    await queue.restore({
      schemaVersion: 1,
      savedAt: '2026-12-11T00:00:00.000Z',
      tasks: [{
        ...record('restored', true),
        state: 'Canceled',
        // The persisted projection blanks the cookie file.
        request: { ...request('restored', null) },
      }],
    });
    expect(queue.get('restored')?.auth?.profileId).toBe(PROFILE);
    await queue.restart('restored');
    await waitFor(() => queue.get('restored')?.state === 'Completed');
    expect(leaseLog.acquired).toContain('restored');
  });

  it('an OLD snapshot without `auth` stays readable and runs anonymously', async () => {
    const { queue } = build({ bound: false, answer: { ok: true, cookiesFile: null } });
    const legacy = record('old', false);
    delete (legacy as { auth?: unknown }).auth;
    await queue.restore({ schemaVersion: 1, savedAt: 'x', tasks: [{ ...legacy, state: 'Canceled' }] });
    expect(queue.get('old')?.auth).toBeUndefined();
    await queue.restart('old');
    await waitFor(() => queue.get('old')?.state === 'Completed');
  });
});
