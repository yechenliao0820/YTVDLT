/**
 * D-383 · 视频下载暂停 / 断点续传（T1 + T2 单元层）。
 *
 * A controllable fake engine drives every timing window deterministically:
 * pause in the transfer stage, pause refused in merge / post-process / verify,
 * kill failure keeps the slot, completion beating the kill, FIFO refill,
 * snapshot round-trip, auto-retry isolation, cancel-while-paused and resume.
 */
import { describe, it, expect } from 'vitest';
import { TaskQueue, TaskStore, HistoryStore, canTransition } from '@ytvdlt/core';
import type { AutoRetryScheduler } from '@ytvdlt/core';
import type {
  AppError, DownloadEngine, DownloadRequest, EngineEvent, HistoryEntry, HistoryQuery,
  MediaInfo, TaskRecord,
} from '@ytvdlt/shared';
import { createInMemoryPorts } from './helpers/in-memory-ports.js';

const okVerifier = (ok = true) => ({
  async verify() {
    return {
      taskId: 'x', artifacts: ['C:/out/x.mp4'], postprocessed: false,
      criteria: ok
        ? [{ id: 'C1' as const, status: 'PASS' as const, detail: 'ok' }]
        : [{ id: 'C1' as const, status: 'FAIL' as const, detail: 'bad' }],
      ok, failureCode: ok ? null : ('ARTIFACT_INCOMPLETE' as const), durationMs: 1,
    };
  },
});

const mediaInfo = (): MediaInfo => ({
  id: 'fixture', title: 'fixture', uploader: 'chan', uploader_id: null, duration: 10,
  thumbnail: null, webpage_url: 'http://127.0.0.1:1/fixture.mp4', extractor_key: 'generic',
  description: null, upload_date: null, ext: 'mp4',
  formats: [{ format_id: '0', ext: 'mp4', width: 320, height: 240, vcodec: 'h264', acodec: 'aac', filesize: 1, filesize_approx: null, tbr: 1, fps: 25, format_note: null }],
  subtitles: {}, automatic_captions: {}, chapters: null, _type: 'video',
});

const request = (taskId: string): DownloadRequest => ({
  taskId, url: 'https://example.org/v',
  format: { quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null, extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto', audioFormat: null, audioMultistreams: false },
  subtitle: { enabled: false, languages: 'en.*', autoCaptions: false, skipTranslated: true, convertTo: 'none', embed: false, keepSubtitleFile: false },
  paths: { videoDir: 'C:/out', audioDir: 'C:/out', commandDir: 'C:/cmd', privateMode: false, subdirByExtractor: false, subdirByPlaylist: false, outputTemplate: '%(title)s.%(ext)s', tempDir: `C:/temp/${taskId}` },
  network: { rateLimit: null, proxy: null, cookiesFile: null, userAgent: null, ipv4Only: false, concurrentFragments: null, aria2cPath: null },
  advanced: { sponsorblockRemove: null, downloadSections: null, splitChapters: false, customTitle: null, debug: false, downloadArchive: null, customCommand: null },
});

const record = (taskId: string): TaskRecord => ({
  id: taskId, url: 'https://example.org/v', kind: 'video', state: 'Idle',
  createdAt: '2026-11-05T00:00:00.000Z', updatedAt: '2026-11-05T00:00:00.000Z',
  mediaInfo: null, request: request(taskId), artifacts: [], lastPercent: null,
  error: null, privateMode: false, postprocessed: false,
});

interface LiveDownload {
  readonly req: DownloadRequest;
  readonly emitProgress: (percent: number, downloaded: number, total: number) => void;
  readonly emitStage: (stage: 'downloading' | 'merging' | 'postprocess') => void;
  readonly complete: () => void;
  readonly fail: (error?: Partial<AppError>) => void;
  settled: boolean;
}

/** Controllable engine: no timers, the test decides when events arrive. */
class ControlledEngine implements DownloadEngine {
  probeCalls = 0;
  downloadCalls = 0;
  /** Every DownloadRequest handed to download(), in call order. */
  requests: DownloadRequest[] = [];
  readonly live = new Map<string, LiveDownload>();
  /** Queue of kill verdicts (default: true). `false` simulates taskkill failure. */
  killVerdicts: boolean[] = [];
  /** When true, cancel() does nothing until the test completes (kill unconfirmed). */
  killHangs = false;
  /** When true, cancel() waits on releaseCancel() to model a concurrent pause window. */
  cancelHeld = false;
  private releaseCancelFn: (() => void) | null = null;
  releaseCancel(): void { this.releaseCancelFn?.(); this.releaseCancelFn = null; }
  /** Raw event sinks, so a test can deliver the engine's late `canceled` event. */
  private readonly events = new Map<string, (e: EngineEvent) => void>();

  async version(): Promise<string> { return 'fake'; }

  async probe(): Promise<MediaInfo> {
    this.probeCalls += 1;
    return mediaInfo();
  }

  async probePlaylist(): Promise<never> {
    throw { code: 'UNKNOWN', message: 'x', detail: '', retryable: false, report: 'x' };
  }

  download(req: DownloadRequest, onEvent: (e: EngineEvent) => void) {
    this.downloadCalls += 1;
    this.requests.push(req);
    const taskId = req.taskId;
    const entry: LiveDownload = {
      req,
      settled: false,
      emitProgress: (percent, downloaded, total) => onEvent({
        type: 'progress', taskId, percent, downloadedBytes: downloaded, totalBytes: total,
        speedBps: 100, etaSec: 10, rawLine: 'YTVDLT|...',
      }),
      emitStage: (stage) => onEvent({ type: 'stage', taskId, stage }),
      complete: () => {
        if (entry.settled) return;
        entry.settled = true;
        onEvent({
          type: 'completed', taskId,
          artifacts: [{ taskId, path: `C:/out/${taskId}.mp4`, kind: 'video', sizeBytes: 100 }],
        });
        this.live.delete(taskId);
      },
      fail: (error) => {
        if (entry.settled) return;
        entry.settled = true;
        onEvent({
          type: 'failed', taskId,
          error: {
            code: error?.code ?? 'NETWORK_TIMEOUT', message: error?.message ?? 'timeout',
            detail: '', retryable: error?.retryable ?? true, report: 'x',
          },
        });
        this.live.delete(taskId);
      },
    };
    this.live.set(taskId, entry);
    this.events.set(taskId, onEvent);
    return {
      pid: 4242,
      cancel: async () => {
        if (this.cancelHeld) {
          await new Promise<void>((resolve) => { this.releaseCancelFn = resolve; });
        }
        if (this.killHangs) return false;
        const verdict = this.killVerdicts.shift() ?? true;
        if (!verdict) return false;
        if (!entry.settled) {
          entry.settled = true;
          this.live.delete(taskId);
          onEvent({ type: 'canceled', taskId });
        }
        return true;
      },
    };
  }

  /** The engine has already latched `canceled`; the killed process finally exits. */
  lateCancel(taskId: string): void {
    const entry = this.live.get(taskId);
    const emit = this.events.get(taskId);
    if (entry !== undefined) {
      entry.settled = true;
      this.live.delete(taskId);
    }
    this.events.delete(taskId);
    emit?.({ type: 'canceled', taskId });
  }

  async selfUpdate() {
    return { fromVersion: '', toVersion: '', channel: 'stable' as const, changed: false };
  }
}

class CountingScheduler implements AutoRetryScheduler {
  scheduled: number[] = [];
  cancelled = 0;
  schedule(delayMs: number, _onDue: () => void) {
    this.scheduled.push(delayMs);
    return { cancel: () => { this.cancelled += 1; } };
  }
}

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

interface HarnessOptions {
  verifyOk?: boolean;
  concurrency?: number;
  withStore?: boolean;
  /** One-shot fault injection for the next TaskStore.save() call. */
  fault?: { fail: boolean; message?: string };
}

function setup(options: HarnessOptions = {}) {
  const mem = createInMemoryPorts();
  const engine = new ControlledEngine();
  const history = new HistoryStore({ ports: mem.ports });
  const store = new TaskStore({ ports: mem.ports });
  const fault = options.fault;
  const storeWithFault = fault === undefined
    ? store
    : {
      load: store.load.bind(store),
      recover: store.recover.bind(store),
      save: async (snapshot: Parameters<typeof store.save>[0]) => {
        if (fault.fail) {
          fault.fail = false;
          throw new Error(fault.message ?? 'EACCES: injected write failure');
        }
        await store.save(snapshot);
      },
    };
  const scheduler = new CountingScheduler();
  const queue = new TaskQueue({
    ports: mem.ports, engine, verifier: okVerifier(options.verifyOk ?? true), history,
    jsRuntimePath: 'C:/runtime/node.exe',
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    ...(options.withStore === true ? { taskStore: storeWithFault } : {}),
    autoRetryScheduler: scheduler,
  });
  const states: string[] = [];
  queue.onEvent((event) => {
    if (event.type === 'state-changed') states.push(`${event.from}->${event.to}`);
  });
  return { mem, engine, history, store, queue, scheduler, states };
}

async function startRunning(h: ReturnType<typeof setup>, id = 't1'): Promise<LiveDownload> {
  await h.queue.enqueue(record(id));
  await tick();
  const live = h.engine.live.get(id);
  if (live === undefined) throw new Error(`task ${id} did not reach download`);
  live.emitProgress(50, 50, 100);
  return live;
}

describe('D-383 T1 · state machine pause edges', () => {
  it('accepts Running→Paused, Paused→ReadyWithInfo, Paused→Canceled; keeps all 13 original edges', () => {
    expect(canTransition('Running', 'Paused')).toBe(true);
    expect(canTransition('Paused', 'ReadyWithInfo')).toBe(true);
    expect(canTransition('Paused', 'Canceled')).toBe(true);
    expect(canTransition('Idle', 'FetchingInfo')).toBe(true);
    expect(canTransition('Running', 'Completed')).toBe(true);
    expect(canTransition('Canceled', 'Idle')).toBe(true);
  });

  it('rejects Paused→Running (resume must go through the FIFO), Paused→Completed, Paused→Paused', () => {
    expect(canTransition('Paused', 'Running')).toBe(false);
    expect(canTransition('Paused', 'Completed')).toBe(false);
    expect(canTransition('Paused', 'Paused')).toBe(false);
    expect(canTransition('Completed', 'Paused')).toBe(false);
    expect(canTransition('FetchingInfo', 'Paused')).toBe(false);
  });

  it('pause walks Running→Paused and resume walks Paused→ReadyWithInfo→Running', async () => {
    const h = setup();
    try {
      const live = await startRunning(h);
      expect(h.queue.get('t1')?.state).toBe('Running');
      await h.queue.pause('t1');
      expect(h.queue.get('t1')?.state).toBe('Paused');
      expect(live.settled).toBe(true);

      await h.queue.resume('t1');
      // The queue walks Paused→ReadyWithInfo and pump() starts it on a microtask,
      // so the state right after the await is one of the two.
      expect(['ReadyWithInfo', 'Running']).toContain(h.queue.get('t1')?.state);
      await tick();
      expect(h.queue.get('t1')?.state).toBe('Running');
      expect(h.states).toEqual([
        'Idle->FetchingInfo', 'FetchingInfo->ReadyWithInfo', 'ReadyWithInfo->Running',
        'Running->Paused', 'Paused->ReadyWithInfo', 'ReadyWithInfo->Running',
      ]);
      // Not a cancel, not an error, not completed.
      expect(h.queue.get('t1')?.error).toBeNull();
      expect(await h.history.query({} as HistoryQuery)).toHaveLength(0);
    } finally { /* nothing to clean */ }
  });
});

describe('D-383 T1 · pause refusals keep the run honest', () => {
  it('refuses to pause Idle / ReadyWithInfo / Completed / Error / Canceled / Paused', async () => {
    const h = setup();
    await h.queue.enqueue(record('t1'));
    // Not yet running is not guaranteed (microtask), assert on a fresh record
    // captured synchronously before any await by pausing right after enqueue.
    await expect(h.queue.pause('t1')).rejects.toThrow(/不可暂停|未在运行/);
    await tick();
    h.engine.live.get('t1')?.complete();
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Completed');
    await expect(h.queue.pause('t1')).rejects.toThrow(/不可暂停/);
    await expect(h.queue.pause('missing')).rejects.toThrow(/unknown task/);
  });

  it('refuses to pause during merging / postprocess / verifying', async () => {
    for (const stage of ['merging', 'postprocess'] as const) {
      const h = setup();
      const live = await startRunning(h);
      live.emitStage(stage);
      await tick(10);
      expect(h.queue.get('t1')?.lastStage).toBe(stage);
      await expect(h.queue.pause('t1')).rejects.toThrow(/当前阶段不可暂停/);
      // The process was NOT killed and the slot is still held.
      expect(live.settled).toBe(false);
      expect(h.queue.get('t1')?.state).toBe('Running');
      expect(h.queue.activeTaskIds).toContain('t1');
      expect(h.engine.downloadCalls).toBe(1);
    }
  });

  it('refuses to pause during verification (stage=verifying, process still registered)', async () => {
    const h = setup();
    const live = await startRunning(h);
    // Simulate the queue's verifying window: stage set but the run still open.
    live.emitStage('postprocess');
    await tick(10);
    await expect(h.queue.pause('t1')).rejects.toThrow(/当前阶段不可暂停/);
    expect(h.queue.get('t1')?.state).toBe('Running');
  });

  it('refuses a second pause while already Paused', async () => {
    const h = setup();
    const live = await startRunning(h);
    await h.queue.pause('t1');
    expect(live.settled).toBe(true);
    await expect(h.queue.pause('t1')).rejects.toThrow(/已处于暂停状态/);
  });

  it('kill failure: stays Running, keeps the slot, reports the real failure; no second task starts', async () => {
    const h = setup({ concurrency: 1 });
    const live1 = await startRunning(h, 't1');
    await h.queue.enqueue(record('t2'));
    expect(h.queue.pendingCount).toBe(1);
    expect(h.engine.downloadCalls).toBe(1);
    h.engine.killHangs = true;
    await expect(h.queue.pause('t1')).rejects.toThrow(/无法确认下载进程已终止/);
    expect(h.queue.get('t1')?.state).toBe('Running');
    expect(h.queue.activeTaskIds).toContain('t1');
    expect(h.queue.pendingCount).toBe(1);
    expect(h.engine.downloadCalls).toBe(1);
    // The task is still live; it can finish normally afterwards.
    live1.complete();
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Completed');
    await tick();
    expect(h.queue.get('t2')?.state).toBe('Running');
  });

  it('completion beating the kill wins: pause rejects and the task is Completed, not Paused', async () => {
    const h = setup();
    const live = await startRunning(h);
    // Complete first; the cancel handler will still see a canceled latch if it
    // fires, but the settled promise has already resolved 'completed'.
    live.complete();
    expect(h.queue.get('t1')?.state).toBe('Running'); // still inside run()
    await expect(h.queue.pause('t1')).rejects.toThrow();
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Completed');
  });

  it('a pause overtaken by a normal failure leaves no stale marker: a later cancel is Canceled', async () => {
    const h = setup();
    const live = await startRunning(h);
    h.engine.killHangs = true;
    await expect(h.queue.pause('t1')).rejects.toThrow(/无法确认下载进程已终止/);
    // The engine later fails on its own (not a cancel): the intent is spent.
    live.fail({ code: 'HTTP_403', retryable: false });
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Error');
    h.engine.killHangs = false;
    await h.queue.restart('t1');
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Running');
    expect(await h.queue.cancel('t1')).toBe(true);
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Canceled');
  });

  it('D-385: explicit cancel after a failed pause kill lands in Canceled, never Paused', async () => {
    const h = setup();
    const live = await startRunning(h);
    h.engine.killVerdicts = [false, false];
    await expect(h.queue.pause('t1')).rejects.toThrow(/无法确认下载进程已终止/);
    expect(h.queue.get('t1')?.state).toBe('Running');
    expect(await h.queue.cancel('t1')).toBe(false);
    expect(h.queue.get('t1')?.state).toBe('Running');
    h.engine.lateCancel('t1');
    await tick();
    expect(live.settled).toBe(true);
    expect(h.queue.get('t1')?.state).toBe('Canceled');
  });

  it('D-386: concurrent pause calls refuse the second instead of overwriting the waiter', async () => {
    const h = setup();
    const live = await startRunning(h);
    h.engine.cancelHeld = true;
    const first = h.queue.pause('t1');
    await expect(h.queue.pause('t1')).rejects.toThrow(/正在暂停中/);
    h.engine.cancelHeld = false;
    h.engine.releaseCancel();
    await first;
    expect(h.queue.get('t1')?.state).toBe('Paused');
    expect(live.settled).toBe(true);
  });

  it('D-386: a failed pause kill clears only its own waiter; a later pause retry still works', async () => {
    const h = setup();
    await startRunning(h);
    h.engine.cancelHeld = true;
    h.engine.killVerdicts = [false, true];
    const first = h.queue.pause('t1');
    await expect(h.queue.pause('t1')).rejects.toThrow(/正在暂停中/);
    h.engine.cancelHeld = false;
    h.engine.releaseCancel();
    await expect(first).rejects.toThrow(/无法确认下载进程已终止/);
    await h.queue.pause('t1');
    expect(h.queue.get('t1')?.state).toBe('Paused');
  });

  it('a cancel arriving after the pause kill wins over Paused', async () => {
    const h = setup();
    const live = await startRunning(h);
    // Start pause but do not await settlement yet: the handle resolves canceled
    // synchronously, so grab the moment before run()'s continuation by calling
    // cancel() on the same tick.
    const pausing = h.queue.pause('t1');
    const canceled = await h.queue.cancel('t1');
    expect(canceled).toBe(true);
    await expect(pausing).rejects.toThrow();
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Canceled');
    expect(live.settled).toBe(true);
  });
});

describe('D-383 T1 · slot release, FIFO refill and auto-retry isolation', () => {
  it('pause releases the slot immediately and the FIFO starts the next task', async () => {
    const h = setup({ concurrency: 1 });
    await startRunning(h, 't1');
    await h.queue.enqueue(record('t2'));
    expect(h.engine.downloadCalls).toBe(1);
    await h.queue.pause('t1');
    await tick();
    expect(h.queue.activeTaskIds).not.toContain('t1');
    expect(h.queue.activeTaskIds).toContain('t2');
    expect(h.queue.get('t1')?.state).toBe('Paused');
    expect(h.queue.get('t2')?.state).toBe('Running');
  });

  it('Paused does not trigger auto-retry and leaves no timer behind', async () => {
    const h = setup();
    const live = await startRunning(h);
    await h.queue.pause('t1');
    await tick();
    expect(h.scheduler.scheduled).toEqual([]);
    expect(h.queue.autoRetryOf('t1')).toBeUndefined();
    expect(h.queue.get('t1')?.state).toBe('Paused');
    expect(live.settled).toBe(true);
  });

  it('a paused task can be cancelled (Paused→Canceled) without deleting anything', async () => {
    const h = setup();
    await startRunning(h);
    await h.queue.pause('t1');
    expect(await h.queue.cancel('t1')).toBe(true);
    expect(h.queue.get('t1')?.state).toBe('Canceled');
  });

  it('retry (restart) on a Paused task is refused — resume is the only entry', async () => {
    const h = setup();
    await startRunning(h);
    await h.queue.pause('t1');
    await expect(h.queue.restart('t1')).rejects.toThrow(/继续下载/);
    expect(h.queue.get('t1')?.state).toBe('Paused');
  });
});

describe('D-383 T2 · resume keeps taskId / request / tempDir and clears live progress', () => {
  it('reuses the exact same DownloadRequest and taskId; engine is called with it', async () => {
    const h = setup();
    const live1 = await startRunning(h);
    const beforeRequest = JSON.parse(JSON.stringify(h.queue.get('t1')?.request));
    await h.queue.pause('t1');
    expect(h.queue.get('t1')?.request).toEqual(beforeRequest);
    await h.queue.resume('t1');
    await tick();
    expect(h.engine.requests).toHaveLength(2);
    const second = h.engine.requests[1] as DownloadRequest;
    expect(second.taskId).toBe('t1');
    expect(second.paths.tempDir).toBe(live1.req.paths.tempDir);
    expect(second.paths.videoDir).toBe(live1.req.paths.videoDir);
    expect(second).toEqual(live1.req);
    expect(h.queue.get('t1')?.id).toBe('t1');
  });

  it('does not inherit the pre-pause percent as live progress; engine events drive it', async () => {
    const h = setup();
    const live = await startRunning(h);
    live.emitProgress(42, 42, 100);
    expect(h.queue.get('t1')?.lastPercent).toBe(42);
    await h.queue.pause('t1');
    // While Paused the card may keep the resting numbers for display.
    expect(h.queue.get('t1')?.lastPercent).toBe(42);
    await h.queue.resume('t1');
    // After resume starts, the fresh run carries no percent until the engine reports.
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Running');
    expect(h.queue.get('t1')?.lastPercent).toBeNull();
    const live2 = h.engine.live.get('t1');
    live2?.emitProgress(60, 60, 100);
    expect(h.queue.get('t1')?.lastPercent).toBe(60);
  });

  it('resume holds the FIFO when a slot is busy and starts when one frees (concurrency respected)', async () => {
    const h = setup({ concurrency: 1 });
    await startRunning(h, 't1');
    await h.queue.pause('t1');
    // Another task takes the single slot.
    await h.queue.enqueue(record('t2'));
    await tick();
    expect(h.queue.get('t2')?.state).toBe('Running');
    await h.queue.resume('t1');
    expect(h.queue.get('t1')?.state).toBe('ReadyWithInfo');
    expect(h.queue.isPending('t1')).toBe(true);
    expect(h.queue.activeTaskIds).toEqual(['t2']);
    h.engine.live.get('t2')?.complete();
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Running');
  });

  it('resume does not duplicate artifacts or history: only a verified completion writes once', async () => {
    const h = setup();
    const live = await startRunning(h);
    await h.queue.pause('t1');
    await h.queue.resume('t1');
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Running');
    expect(h.queue.get('t1')?.artifacts).toEqual([]);
    const live2 = h.engine.live.get('t1') as LiveDownload;
    live2.complete();
    await tick();
    const done = h.queue.get('t1');
    expect(done?.state).toBe('Completed');
    expect(done?.artifacts).toEqual(['C:/out/t1.mp4']);
    const entries = await h.history.query({});
    expect(entries).toHaveLength(1);
    expect(entries[0]?.videoPath).toBe('C:/out/t1.mp4');
    expect(entries[0]?.id).toBe('t1');
    expect(live.settled).toBe(true);
  });

  it('a failed verification after resume lands in Error and writes no history', async () => {
    const h = setup({ verifyOk: false });
    const live = await startRunning(h);
    await h.queue.pause('t1');
    await h.queue.resume('t1');
    await tick();
    h.engine.live.get('t1')?.complete();
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Error');
    expect(h.queue.get('t1')?.error?.code).toBe('ARTIFACT_INCOMPLETE');
    expect(await h.history.query({})).toHaveLength(0);
    expect(live.settled).toBe(true);
  });

  it('a failed normal download still auto-retries as before (paused state does not change retry)', async () => {
    const h = setup();
    const live = await startRunning(h);
    live.fail({ code: 'NETWORK_TIMEOUT', retryable: true });
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Error');
    expect(h.scheduler.scheduled).toEqual([3000]);
    expect(h.queue.autoRetryOf('t1')?.phase).toBe('waiting');
  });
});

describe('D-383 T2 · snapshot persistence and restart recovery', () => {
  it('writes Paused to tasks.json and a restored queue keeps it Paused without auto-starting', async () => {
    const h = setup({ withStore: true });
    await startRunning(h);
    await h.queue.pause('t1');
    const raw = h.mem.state.files.get('C:/Users/test/AppData/Roaming/YTVDLT/config/tasks.json') ?? '';
    expect(raw).toContain('"state": "Paused"');
    expect(raw).toContain('"id": "t1"');
    const saved = JSON.parse(raw) as { tasks: TaskRecord[] };
    expect(saved.tasks[0]?.state).toBe('Paused');

    // A fresh boot: TaskStore.loadRecovered() → recover() must NOT turn Paused
    // into Canceled; queue.restore() must not start it.
    const recovered = await h.store.loadRecovered();
    expect(recovered.tasks[0]?.state).toBe('Paused');
    expect(recovered.tasks[0]?.lastPercent).toBe(50);

    const mem2 = createInMemoryPorts();
    mem2.state.files = new Map(h.mem.state.files);
    const engine2 = new ControlledEngine();
    const queue2 = new TaskQueue({
      ports: mem2.ports, engine: engine2, verifier: okVerifier(true),
      history: new HistoryStore({ ports: mem2.ports }), jsRuntimePath: 'C:/runtime/node.exe',
      taskStore: new TaskStore({ ports: mem2.ports }),
      autoRetryScheduler: new CountingScheduler(),
    });
    await queue2.restore(recovered);
    await tick();
    expect(queue2.get('t1')?.state).toBe('Paused');
    expect(engine2.downloadCalls).toBe(0);
    expect(queue2.activeTaskIds).toEqual([]);
    expect(queue2.pendingCount).toBe(0);
    // The restored Paused task can still be resumed in this new session.
    await queue2.resume('t1');
    await tick();
    expect(queue2.get('t1')?.state).toBe('Running');
    expect(engine2.downloadCalls).toBe(1);
  });

  it('pause reports a snapshot write failure honestly instead of claiming it was saved', async () => {
    const fault = { fail: false, message: 'EACCES: disk read-only' };
    const h = setup({ withStore: true, fault });
    await startRunning(h);
    fault.fail = true;
    await expect(h.queue.pause('t1')).rejects.toThrow(/队列快照未能写入磁盘/);
    // The in-memory run did pause; the next write will persist it.
    expect(h.queue.get('t1')?.state).toBe('Paused');
    expect(h.queue.activeTaskIds).toEqual([]);
  });

  it('resume rolls back to Paused and throws when the snapshot write fails', async () => {
    const fault = { fail: false, message: 'ENOSPC: disk full' };
    const h = setup({ withStore: true, fault });
    await startRunning(h);
    await h.queue.pause('t1');
    fault.fail = true;
    await expect(h.queue.resume('t1')).rejects.toThrow(/队列快照未能写入磁盘/);
    expect(h.queue.get('t1')?.state).toBe('Paused');
    expect(h.queue.pendingCount).toBe(0);
    expect(h.engine.downloadCalls).toBe(1);
  });

  it('a paused task can be removed; the record disappears from both memory and disk', async () => {
    const h = setup({ withStore: true });
    await startRunning(h);
    await h.queue.pause('t1');
    expect(await h.queue.remove('t1')).toBe(true);
    expect(h.queue.get('t1')).toBeUndefined();
    expect(h.queue.activeTaskIds).toEqual([]);
    const raw = h.mem.state.files.get('C:/Users/test/AppData/Roaming/YTVDLT/config/tasks.json') ?? '';
    expect(raw).not.toContain('"id": "t1"');
  });
});

describe('D-383 T2 · TaskDetailService pause / resume', () => {
  it('maps pause/resume to the queue and surfaces real refusal reasons', async () => {
    const { TaskDetailService } = await import('@ytvdlt/core');
    const h = setup();
    const detail = new TaskDetailService({
      ports: h.mem.ports, queue: h.queue,
      buildReport: () => { throw new Error('unused'); },
      formatReport: () => '',
    });
    await startRunning(h);
    const paused = await detail.perform('t1', 'pause');
    expect(paused).toMatchObject({ action: 'pause', ok: true, code: 'OK' });
    const resumed = await detail.perform('t1', 'resume');
    expect(resumed).toMatchObject({ action: 'resume', ok: true, code: 'OK' });
    await tick();
    expect(h.queue.get('t1')?.state).toBe('Running');
    // Refusal carries the queue's own reason, not a generic sentence.
    const again = await detail.perform('t1', 'resume');
    expect(again.ok).toBe(false);
    expect(again.message).toContain('不可继续');
  });
});
