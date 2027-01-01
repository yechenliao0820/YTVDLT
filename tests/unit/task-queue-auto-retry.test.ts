/**
 * D-381 · Smart Automatic Retry — TaskQueue wiring, timers, scheduling, logs.
 *
 * Deterministic on purpose: a manual scheduler and a manual clock are injected,
 * so no test sleeps or waits on wall-clock time. Every assertion names the
 * state a human can observe (queue state, DTO view, snapshot, log lines).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  TaskQueue, HistoryStore, type AutoRetryScheduler, type AutoRetryTimerHandle, type TaskQueueDeps,
} from '@ytvdlt/core';
import { toTaskDetail, toTaskListItem } from '../../apps/desktop/src/main/m5-contracts.js';
import { cancelRunningTasksForShutdown } from '../../apps/desktop/src/main/shutdown-cancel.js';
import { createPowerOffService } from '../../apps/desktop/src/main/power-off-service.js';
import type {
  AppError, DownloadEngine, DownloadRequest, EngineEvent, ErrorCode, MediaInfo, TaskRecord, TaskSnapshot,
} from '@ytvdlt/shared';
import { createInMemoryPorts, type InMemoryPorts } from './helpers/in-memory-ports.js';

const mediaInfo = (seed = 'fixture'): MediaInfo => ({
  id: seed, title: `title-${seed}`, uploader: 'chan', uploader_id: null, duration: 10,
  thumbnail: null, webpage_url: `https://example.org/${seed}`, extractor_key: 'generic',
  description: null, upload_date: null, ext: 'mp4',
  formats: [{ format_id: '0', ext: 'mp4', width: 320, height: 240, vcodec: 'h264', acodec: 'aac', filesize: 1, filesize_approx: null, tbr: 1, fps: 25, format_note: null }],
  subtitles: {}, automatic_captions: {}, chapters: null, _type: 'video',
});

const request = (taskId: string): DownloadRequest => ({
  taskId, url: `https://example.org/${taskId}`,
  format: { quality: 'best', videoCodecPref: 'auto', formatId: null, sortingFields: null, extractAudio: false, audioQuality: 'best', audioCodecPref: 'auto', audioFormat: null, audioMultistreams: false },
  subtitle: { enabled: false, languages: 'en.*', autoCaptions: false, skipTranslated: true, convertTo: 'none', embed: false, keepSubtitleFile: false },
  paths: { videoDir: 'C:/out', audioDir: 'C:/out', commandDir: 'C:/cmd', privateMode: false, subdirByExtractor: false, subdirByPlaylist: false, outputTemplate: '%(title)s.%(ext)s', tempDir: 'C:/temp' },
  network: { rateLimit: null, proxy: null, cookiesFile: null, userAgent: null, ipv4Only: false, concurrentFragments: null, aria2cPath: null },
  advanced: { sponsorblockRemove: null, downloadSections: null, splitChapters: false, customTitle: null, debug: false, downloadArchive: null, customCommand: null },
});

const record = (taskId: string, overrides: Partial<TaskRecord> = {}): TaskRecord => ({
  id: taskId, url: `https://example.org/${taskId}`, kind: 'video', state: 'Idle',
  createdAt: '2026-12-31T00:00:00.000Z', updatedAt: '2026-12-31T00:00:00.000Z',
  mediaInfo: null, request: request(taskId), artifacts: [], lastPercent: null,
  error: null, privateMode: false, postprocessed: false,
  ...overrides,
});

const appError = (code: ErrorCode, retryable = true): AppError => ({
  code, message: `message ${code}`, detail: '', retryable, report: `${code}: report`,
});

// ---------------------------------------------------------------------------
// Deterministic seams
// ---------------------------------------------------------------------------

interface ScheduledEntry {
  delayMs: number;
  at: number;
  onDue: () => void;
  cancelled: boolean;
}

class ManualScheduler implements AutoRetryScheduler {
  now = 2_000_000;
  onTick: ((now: number) => void) | null = null;
  readonly scheduled: ScheduledEntry[] = [];

  schedule(delayMs: number, onDue: () => void): AutoRetryTimerHandle {
    const entry: ScheduledEntry = { delayMs, at: this.now + delayMs, onDue, cancelled: false };
    this.scheduled.push(entry);
    return { cancel: () => { entry.cancelled = true; } };
  }

  /** Advance the clock; fire every due, non-cancelled timer in time order. */
  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let next: ScheduledEntry | null = null;
      for (const entry of this.scheduled) {
        if (entry.cancelled || entry.at > target) continue;
        if (next === null || entry.at < next.at) next = entry;
      }
      if (next === null) break;
      next.cancelled = true;
      this.now = next.at;
      this.onTick?.(this.now);
      next.onDue();
    }
    this.now = target;
    this.onTick?.(this.now);
  }

  liveTimers(): number {
    return this.scheduled.filter((entry) => !entry.cancelled).length;
  }
}

type ScriptStep = 'completed' | 'hold' | { fail: AppError };

interface Observation {
  taskId: string;
  record: TaskRecord | undefined;
  request: DownloadRequest;
}

class ScriptedEngine implements DownloadEngine {
  readonly probeCalls = new Map<string, number>();
  readonly downloadCalls = new Map<string, number>();
  readonly probeErrors = new Map<string, AppError>();
  readonly scripts = new Map<string, ScriptStep[]>();
  readonly requests: DownloadRequest[] = [];
  readonly observations: Observation[] = [];
  readonly active = new Set<string>();
  observe: ((taskId: string) => TaskRecord | undefined) | null = null;
  private readonly held = new Map<string, Array<() => void>>();

  async version(): Promise<string> { return 'fake'; }

  async probe(url: string): Promise<MediaInfo> {
    this.probeCalls.set(url, (this.probeCalls.get(url) ?? 0) + 1);
    const failure = this.probeErrors.get(url);
    if (failure !== undefined) throw failure;
    return mediaInfo(url.split('/').pop() ?? 'fixture');
  }

  async probePlaylist(): Promise<never> {
    throw { code: 'UNKNOWN', message: 'not used', detail: '', retryable: false, report: 'x' } as AppError;
  }

  download(req: DownloadRequest, onEvent: (e: EngineEvent) => void) {
    const id = req.taskId;
    this.downloadCalls.set(id, (this.downloadCalls.get(id) ?? 0) + 1);
    this.requests.push(req);
    this.active.add(id);
    this.observations.push({ taskId: id, record: this.observe?.(id), request: req });
    const queue = this.scripts.get(id);
    const step: ScriptStep = queue !== undefined && queue.length > 0 ? queue.shift() as ScriptStep : 'completed';
    let settled = false;
    const finish = (emit: () => void): void => {
      if (settled) return;
      settled = true;
      this.active.delete(id);
      emit();
    };
    const complete = (): void => finish(() => onEvent({
      type: 'completed', taskId: id,
      artifacts: [{ taskId: id, path: `C:/out/${id}.mp4`, kind: 'video', sizeBytes: 10 }],
    }));
    const fail = (error: AppError): void => finish(() => onEvent({ type: 'failed', taskId: id, error }));
    const handle = {
      pid: 4242,
      cancel: async (): Promise<boolean> => {
        finish(() => onEvent({ type: 'canceled', taskId: id }));
        return true;
      },
    };
    queueMicrotask(() => {
      if (settled) return;
      onEvent({
        type: 'progress', taskId: id, percent: 50, downloadedBytes: 5,
        totalBytes: 10, speedBps: 1, etaSec: 1, rawLine: 'YTVDLT|...',
      });
      if (step === 'completed') complete();
      else if (step === 'hold') {
        const list = this.held.get(id) ?? [];
        list.push(complete);
        this.held.set(id, list);
      } else fail(step.fail);
    });
    return handle;
  }

  release(taskId: string): void {
    const list = this.held.get(taskId);
    const next = list?.shift();
    if (next !== undefined) next();
  }

  async selfUpdate() {
    return { fromVersion: '', toVersion: '', channel: 'stable', changed: false };
  }
}

class FakeTaskStore {
  readonly saves: TaskSnapshot[] = [];
  failSave = false;

  async load(): Promise<TaskSnapshot> {
    return { schemaVersion: 1, savedAt: '', tasks: [] };
  }

  async save(snapshot: TaskSnapshot): Promise<void> {
    if (this.failSave) throw new Error('EACCES: snapshot disk unavailable');
    this.saves.push({
      schemaVersion: 1, savedAt: snapshot.savedAt,
      tasks: snapshot.tasks.map((task) => ({ ...task, artifacts: [...task.artifacts] })),
    });
  }

  recover(raw: TaskSnapshot): TaskSnapshot { return raw; }
}

const okVerifier = () => ({
  async verify() {
    return {
      taskId: 'x', artifacts: ['C:/out/t1.mp4'], postprocessed: false,
      criteria: [{ id: 'C1' as const, status: 'PASS' as const, detail: 'ok' }],
      ok: true, failureCode: null, durationMs: 1,
    };
  },
});

/** Drain pending microtasks / immediate callbacks — NOT a time-based sleep. */
const flush = async (rounds = 4): Promise<void> => {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

interface SetupOptions {
  concurrency?: number;
  withStore?: boolean;
  authLease?: TaskQueueDeps['authLease'];
}

function setup(options: SetupOptions = {}) {
  const mem: InMemoryPorts = createInMemoryPorts();
  const scheduler = new ManualScheduler();
  mem.state.nowEpochMs = scheduler.now;
  scheduler.onTick = (now: number) => { mem.state.nowEpochMs = now; };
  const engine = new ScriptedEngine();
  const store = options.withStore === false ? null : new FakeTaskStore();
  const history = new HistoryStore({ ports: mem.ports });
  const queue = new TaskQueue({
    ports: mem.ports,
    engine,
    verifier: okVerifier(),
    history,
    jsRuntimePath: 'C:/runtime/node.exe',
    concurrency: options.concurrency ?? 3,
    persistIntervalMs: 0,
    autoRetryScheduler: scheduler,
    ...(store === null ? {} : { taskStore: store }),
    ...(options.authLease === undefined ? {} : { authLease: options.authLease }),
  });
  engine.observe = (taskId: string) => queue.get(taskId);
  return { mem, scheduler, engine, store, history, queue };
}

const logsOf = (mem: InMemoryPorts): Array<Record<string, any>> =>
  mem.state.logLines.map((line) => JSON.parse(line) as Record<string, any>);

// ---------------------------------------------------------------------------
// Classification at the queue boundary
// ---------------------------------------------------------------------------

describe('D-381 · only reviewed transient errors auto-retry', () => {
  it('NETWORK_TIMEOUT arms a 3 s plan while keeping the real Error state', async () => {
    const { queue, engine, scheduler, mem } = setup();
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'completed']);
    await queue.enqueue(record('t1'));
    await flush();

    expect(queue.get('t1')?.state).toBe('Error');
    expect(queue.get('t1')?.error?.code).toBe('NETWORK_TIMEOUT');
    expect(queue.autoRetryOf('t1')).toEqual({
      phase: 'waiting', attempt: 1, maxAttempts: 3, remainingMs: 3000,
    });
    expect(scheduler.scheduled.map((entry) => entry.delayMs)).toEqual([3000]);
    expect(scheduler.liveTimers()).toBe(1);
    // Waiting occupies NO concurrency slot and adds NO FIFO entry.
    expect(queue.activeTaskIds).toEqual([]);
    expect(queue.pendingCount).toBe(0);
    expect(queue.isPending('t1')).toBe(false);

    const scheduled = logsOf(mem).find((line) => line['event'] === 'auto-retry.scheduled');
    expect(scheduled).toMatchObject({
      scope: 'task-queue', level: 'INFO',
      payload: { taskId: 't1', errorCode: 'NETWORK_TIMEOUT', attempt: 1, maxAttempts: 3, delayMs: 3000 },
    });
  });

  it.each(['NETWORK_TIMEOUT', 'DNS_FAILURE', 'SITE_UNAVAILABLE', 'EJS_FAILED', 'HTTP_429'] as ErrorCode[])(
    'allowlisted %s schedules exactly one timer',
    async (code) => {
      const { queue, engine, scheduler } = setup();
      engine.scripts.set('t1', [{ fail: appError(code) }]);
      await queue.enqueue(record('t1'));
      await flush();
      expect(queue.autoRetryOf('t1')?.phase).toBe('waiting');
      expect(scheduler.liveTimers()).toBe(1);
      expect(scheduler.scheduled[0]?.delayMs).toBe(code === 'HTTP_429' ? 15000 : 3000);
    },
  );

  it('retryable:false vetoes an allowlisted code', async () => {
    const { queue, engine, scheduler } = setup();
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT', false) }]);
    await queue.enqueue(record('t1'));
    await flush();
    expect(queue.get('t1')?.state).toBe('Error');
    expect(queue.autoRetryOf('t1')).toBeUndefined();
    expect(scheduler.scheduled).toEqual([]);
  });

  it.each(['UNKNOWN', 'ARTIFACT_INCOMPLETE'] as ErrorCode[])(
    'retryable %s still does NOT auto-retry',
    async (code) => {
      const { queue, engine, scheduler } = setup();
      engine.scripts.set('t1', [{ fail: appError(code, true) }]);
      await queue.enqueue(record('t1'));
      await flush();
      expect(queue.get('t1')?.state).toBe('Error');
      expect(queue.autoRetryOf('t1')).toBeUndefined();
      expect(scheduler.scheduled).toEqual([]);
    },
  );

  it.each([
    'HTTP_403', 'AUTH_REQUIRED', 'AUTH_PROFILE_MISSING', 'AUTH_CREDENTIAL_UNAVAILABLE',
    'AUTH_COOKIE_FILE_UNAVAILABLE', 'MEMBERSHIP_REQUIRED', 'CONTENT_UNAVAILABLE', 'NO_FORMATS',
    'FORMAT_UNAVAILABLE', 'UNSUPPORTED_SITE', 'INVALID_URL', 'DISK_FULL', 'PERMISSION_DENIED',
    'ENGINE_MISSING', 'JS_RUNTIME_MISSING', 'FFMPEG_MISSING', 'CUSTOM_COMMAND_REJECTED',
  ] as ErrorCode[])('forbidden code %s never auto-retries (even when flagged retryable)', async (code) => {
    const { queue, engine, scheduler } = setup();
    engine.scripts.set('t1', [{ fail: appError(code, true) }]);
    await queue.enqueue(record('t1'));
    await flush();
    expect(queue.get('t1')?.state).toBe('Error');
    expect(queue.autoRetryOf('t1')).toBeUndefined();
    expect(scheduler.scheduled).toEqual([]);
  });

  it('a probe failure follows the same policy (NETWORK_TIMEOUT arms; HTTP_403 does not)', async () => {
    const good = setup();
    good.engine.probeErrors.set('https://example.org/p1', appError('NETWORK_TIMEOUT'));
    await good.queue.enqueue(record('p1'));
    await flush();
    expect(good.queue.autoRetryOf('p1')?.phase).toBe('waiting');
    expect(good.engine.downloadCalls.get('p1')).toBeUndefined();

    const bad = setup();
    bad.engine.probeErrors.set('https://example.org/p2', appError('HTTP_403', false));
    await bad.queue.enqueue(record('p2'));
    await flush();
    expect(bad.queue.autoRetryOf('p2')).toBeUndefined();
    expect(bad.scheduler.scheduled).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Delays + attempt budget
// ---------------------------------------------------------------------------

describe('D-381 · delay schedule and budget', () => {
  it('normal failure waits 3 s → 9 s → 27 s, then the 4th run is final', async () => {
    const { queue, engine, scheduler, mem } = setup();
    const fail = { fail: appError('NETWORK_TIMEOUT') } as const;
    engine.scripts.set('t1', [fail, fail, fail, fail]);
    await queue.enqueue(record('t1'));
    await flush();
    expect(queue.autoRetryOf('t1')).toMatchObject({ phase: 'waiting', attempt: 1, remainingMs: 3000 });

    scheduler.advance(2999);
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(1);
    expect(queue.autoRetryOf('t1')).toMatchObject({ phase: 'waiting', attempt: 1, remainingMs: 1 });

    scheduler.advance(1);
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(2);
    expect(queue.autoRetryOf('t1')).toMatchObject({ phase: 'waiting', attempt: 2, remainingMs: 9000 });

    scheduler.advance(8999);
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(2);
    scheduler.advance(1);
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(3);
    expect(queue.autoRetryOf('t1')).toMatchObject({ phase: 'waiting', attempt: 3, remainingMs: 27000 });

    scheduler.advance(27000);
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(4); // 1 initial + 3 auto retries
    expect(queue.get('t1')?.state).toBe('Error');
    expect(queue.get('t1')?.error?.code).toBe('NETWORK_TIMEOUT');
    expect(queue.autoRetryOf('t1')).toEqual({ phase: 'exhausted', attempt: 3, maxAttempts: 3 });
    expect(scheduler.liveTimers()).toBe(0);
    expect(scheduler.scheduled.map((entry) => entry.delayMs)).toEqual([3000, 9000, 27000]);

    // No fifth attempt, ever.
    scheduler.advance(600000);
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(4);

    const logs = logsOf(mem);
    expect(logs.filter((line) => line['event'] === 'auto-retry.scheduled')).toHaveLength(3);
    const exhausted = logs.find((line) => line['event'] === 'auto-retry.exhausted');
    expect(exhausted).toMatchObject({
      level: 'WARNING',
      payload: {
        taskId: 't1', errorCode: 'NETWORK_TIMEOUT', attempt: 3, maxAttempts: 3,
        delayMs: 27000, finalErrorCode: 'NETWORK_TIMEOUT',
      },
    });
  });

  it('HTTP_429 waits 15 s → 45 s → 120 s', async () => {
    const { queue, engine, scheduler } = setup();
    const fail = { fail: appError('HTTP_429') } as const;
    engine.scripts.set('t1', [fail, fail, fail, fail]);
    await queue.enqueue(record('t1'));
    await flush();
    expect(queue.autoRetryOf('t1')).toMatchObject({ phase: 'waiting', attempt: 1, remainingMs: 15000 });

    for (const [delay, expectedCalls] of [[15000, 2], [45000, 3], [120000, 4]] as const) {
      scheduler.advance(delay - 1);
      await flush();
      expect(engine.downloadCalls.get('t1')).toBe(expectedCalls - 1);
      scheduler.advance(1);
      await flush();
      expect(engine.downloadCalls.get('t1')).toBe(expectedCalls);
    }
    expect(scheduler.scheduled.map((entry) => entry.delayMs)).toEqual([15000, 45000, 120000]);
    expect(queue.autoRetryOf('t1')).toEqual({ phase: 'exhausted', attempt: 3, maxAttempts: 3 });
  });

  it('after the budget is exhausted the manual retry path still works (and resets the cycle)', async () => {
    const { queue, engine, scheduler } = setup();
    const fail = { fail: appError('NETWORK_TIMEOUT') } as const;
    engine.scripts.set('t1', [fail, fail, fail, fail]);
    await queue.enqueue(record('t1'));
    await flush();
    scheduler.advance(3000); await flush();
    scheduler.advance(9000); await flush();
    scheduler.advance(27000); await flush();
    expect(queue.autoRetryOf('t1')).toEqual({ phase: 'exhausted', attempt: 3, maxAttempts: 3 });

    engine.scripts.set('t1', ['completed']);
    await queue.restart('t1');
    await flush();
    expect(queue.get('t1')?.state).toBe('Completed');
    expect(queue.autoRetryOf('t1')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Scheduling: slots, FIFO, multiple tasks
// ---------------------------------------------------------------------------

describe('D-381 · waiting frees the slot; requeue joins the FIFO tail', () => {
  it('while t1 waits 9 s, t2 and t3 still run on the freed slots', async () => {
    const { queue, engine, scheduler } = setup({ concurrency: 1 });
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'completed']);
    await queue.enqueue(record('t1'));
    await flush();
    expect(queue.autoRetryOf('t1')?.phase).toBe('waiting');
    expect(queue.activeTaskIds).toEqual([]);

    engine.scripts.set('t2', ['completed']);
    engine.scripts.set('t3', ['completed']);
    await queue.enqueue(record('t2'));
    await queue.enqueue(record('t3'));
    await flush();
    expect(queue.get('t2')?.state).toBe('Completed');
    expect(queue.get('t3')?.state).toBe('Completed');
    expect(engine.downloadCalls.get('t1')).toBe(1);
    // The retry did not need a slot to wait: t1 still sits on its 3 s timer.
    expect(queue.get('t1')?.state).toBe('Error');
    expect(queue.activeTaskIds).toEqual([]);

    scheduler.advance(3000);
    await flush();
    expect(queue.get('t1')?.state).toBe('Completed');
    expect(engine.downloadCalls.get('t1')).toBe(2);
    expect(engine.downloadCalls.get('t2')).toBe(1);
    expect(engine.downloadCalls.get('t3')).toBe(1);
  });

  it('a due auto retry enters the FIFO tail — it never jumps ahead of parked tasks', async () => {
    const { queue, engine, scheduler } = setup({ concurrency: 1 });
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'completed']);
    engine.scripts.set('t2', ['hold']);
    engine.scripts.set('t3', ['hold']);
    await queue.enqueue(record('t1'));
    await flush();
    expect(queue.autoRetryOf('t1')?.phase).toBe('waiting');

    await queue.enqueue(record('t2'));
    await queue.enqueue(record('t3'));
    await flush();
    expect(engine.active.has('t2')).toBe(true);
    expect(queue.isPending('t3')).toBe(true);

    // Timer due while t2 still owns the only slot: t1 is re-queued at the TAIL.
    scheduler.advance(3000);
    await flush();
    expect(queue.isPending('t1')).toBe(true);
    expect(queue.isPending('t3')).toBe(true);
    expect(queue.pendingCount).toBe(2);
    expect(engine.downloadCalls.get('t1')).toBe(1);

    engine.release('t2');
    await flush();
    expect(queue.get('t2')?.state).toBe('Completed');
    // t3 was already waiting → starts BEFORE the freshly re-queued t1.
    expect(queue.isPending('t1')).toBe(true);
    expect(queue.isPending('t3')).toBe(false);
    expect(engine.active.has('t3')).toBe(true);
    expect(engine.downloadCalls.get('t1')).toBe(1);

    engine.release('t3');
    await flush();
    expect(queue.get('t3')?.state).toBe('Completed');
    await flush();
    expect(queue.get('t1')?.state).toBe('Completed');
    expect(engine.downloadCalls.get('t1')).toBe(2);
  });

  it('two waiting tasks keep independent plans and attempt counters', async () => {
    const { queue, engine, scheduler } = setup({ concurrency: 2 });
    const fail = { fail: appError('NETWORK_TIMEOUT') } as const;
    engine.scripts.set('t1', [fail, fail, 'completed']);
    engine.scripts.set('t2', [fail, 'completed']);
    await queue.enqueue(record('t1'));
    await queue.enqueue(record('t2'));
    await flush();

    expect(queue.autoRetryOf('t1')).toMatchObject({ phase: 'waiting', attempt: 1, maxAttempts: 3 });
    expect(queue.autoRetryOf('t2')).toMatchObject({ phase: 'waiting', attempt: 1, maxAttempts: 3 });
    expect(scheduler.liveTimers()).toBe(2);

    scheduler.advance(3000);
    await flush();
    // Both first retries fired; t2 now completes, t1 fails again → 9 s plan.
    expect(queue.get('t2')?.state).toBe('Completed');
    expect(queue.autoRetryOf('t2')).toBeUndefined();
    expect(queue.autoRetryOf('t1')).toMatchObject({ phase: 'waiting', attempt: 2, remainingMs: 9000 });
    expect(scheduler.liveTimers()).toBe(1);

    scheduler.advance(8999);
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(2);
    scheduler.advance(1);
    await flush();
    expect(queue.get('t1')?.state).toBe('Completed');
    expect(engine.downloadCalls.get('t1')).toBe(3);
    expect(engine.downloadCalls.get('t2')).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Timer lifecycle: one per task, stale callbacks, manual retry, delete, restore
// ---------------------------------------------------------------------------

describe('D-381 · timer lifecycle', () => {
  it('a task never holds two timers; a second failure replaces nothing silently', async () => {
    const { queue, engine, scheduler } = setup();
    engine.scripts.set('t1', [
      { fail: appError('NETWORK_TIMEOUT') }, { fail: appError('NETWORK_TIMEOUT') },
    ]);
    await queue.enqueue(record('t1'));
    await flush();
    expect(scheduler.scheduled).toHaveLength(1);
    expect(scheduler.liveTimers()).toBe(1);

    // While waiting, repeated list/get/projection calls must not arm anything.
    queue.autoRetryOf('t1');
    queue.list();
    await flush();
    expect(scheduler.scheduled).toHaveLength(1);
  });

  it('manual retry cancels the pending timer immediately and starts a fresh auto-retry cycle', async () => {
    const { queue, engine, scheduler } = setup();
    engine.scripts.set('t1', [
      { fail: appError('NETWORK_TIMEOUT') },
      { fail: appError('NETWORK_TIMEOUT') },
      'completed',
    ]);
    await queue.enqueue(record('t1'));
    await flush();
    expect(queue.autoRetryOf('t1')).toMatchObject({ phase: 'waiting', attempt: 1 });
    expect(scheduler.liveTimers()).toBe(1);

    scheduler.advance(1000);
    await queue.restart('t1'); // user-initiated retry
    expect(scheduler.liveTimers()).toBe(0); // old timer is GONE before anything runs
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(2);
    // Counter reset by the manual retry: next failure is attempt 1 again, not 2.
    expect(queue.autoRetryOf('t1')).toMatchObject({ phase: 'waiting', attempt: 1, remainingMs: 3000 });
    expect(scheduler.scheduled).toHaveLength(2);
    expect(scheduler.scheduled[0]?.cancelled).toBe(true);
    expect(scheduler.liveTimers()).toBe(1);

    scheduler.advance(3000);
    await flush();
    expect(queue.get('t1')?.state).toBe('Completed');
    expect(engine.downloadCalls.get('t1')).toBe(3);
  });

  it('a late stale callback can never start a task already re-operated or deleted', async () => {
    const { queue, engine, scheduler } = setup();
    engine.scripts.set('t1', [
      { fail: appError('NETWORK_TIMEOUT') }, 'completed', { fail: appError('NETWORK_TIMEOUT') },
    ]);
    await queue.enqueue(record('t1'));
    await flush();
    const stale = scheduler.scheduled[0];
    expect(stale).toBeDefined();

    await queue.restart('t1'); // cancels the stale plan; completes
    await flush();
    expect(queue.get('t1')?.state).toBe('Completed');
    expect(engine.downloadCalls.get('t1')).toBe(2);

    const before = engine.downloadCalls.get('t1');
    stale!.onDue(); // simulate a callback that was already queued before cancel
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(before);
    expect(queue.get('t1')?.state).toBe('Completed');
    expect(queue.autoRetryOf('t1')).toBeUndefined();
  });

  it('deleting a waiting task clears its timer and counter; no callback resurrects it', async () => {
    const { queue, engine, scheduler } = setup();
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }]);
    await queue.enqueue(record('t1'));
    await flush();
    const stale = scheduler.scheduled[0];
    expect(queue.autoRetryOf('t1')?.phase).toBe('waiting');

    await expect(queue.remove('t1')).resolves.toBe(true);
    expect(queue.get('t1')).toBeUndefined();
    expect(queue.autoRetryOf('t1')).toBeUndefined();
    expect(scheduler.liveTimers()).toBe(0);

    stale!.onDue();
    await flush();
    expect(queue.get('t1')).toBeUndefined();
    expect(engine.downloadCalls.get('t1')).toBe(1);
  });

  it('a task that fails again resets nothing about the error code check: changed error → stale plan ignored', async () => {
    const { queue, engine, scheduler } = setup();
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }]);
    await queue.enqueue(record('t1'));
    await flush();
    const plan = scheduler.scheduled[0];
    // Simulate a record whose error code no longer matches the plan (e.g. a
    // late settle from another path): the due callback must refuse to start it.
    (queue.get('t1') as TaskRecord); // read-only copy, state untouched
    const live = queue as unknown as { records: Map<string, TaskRecord> };
    const internal = live.records.get('t1');
    expect(internal).toBeDefined();
    internal!.error = appError('DNS_FAILURE');
    plan!.onDue();
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(1);
    expect(queue.get('t1')?.state).toBe('Error');
  });

  it('success clears the old auto-retry state (no plan, no consumed counter)', async () => {
    const { queue, engine, scheduler } = setup();
    const fail = { fail: appError('NETWORK_TIMEOUT') } as const;
    engine.scripts.set('t1', [fail, fail, 'completed']);
    await queue.enqueue(record('t1'));
    await flush();
    scheduler.advance(3000);
    await flush();
    expect(queue.autoRetryOf('t1')).toMatchObject({ phase: 'waiting', attempt: 2 });
    scheduler.advance(9000);
    await flush();

    expect(queue.get('t1')?.state).toBe('Completed');
    expect(queue.autoRetryOf('t1')).toBeUndefined();
    expect(scheduler.liveTimers()).toBe(0);
    const internal = queue as unknown as {
      autoRetryPlans: Map<string, unknown>; autoRetryUsed: Map<string, number>;
    };
    expect(internal.autoRetryPlans.has('t1')).toBe(false);
    expect(internal.autoRetryUsed.has('t1')).toBe(false);
  });

  it('restore() never starts an old auto-retry plan and the snapshot carries no timer state', async () => {
    const first = setup();
    first.engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }]);
    await first.queue.enqueue(record('t1'));
    await flush();
    expect(first.queue.autoRetryOf('t1')?.phase).toBe('waiting');
    const saved = first.store!.saves[first.store!.saves.length - 1];
    expect(saved).toBeDefined();
    const persisted = saved!.tasks[0] as unknown as Record<string, unknown>;
    expect(persisted).toBeDefined();
    // No runtime plan / timer / remaining field can ever reach tasks.json.
    const serialised = JSON.stringify(saved);
    for (const leaked of ['autoRetry', 'auto-retry', 'remainingMs', 'dueAtMs', 'attempt', 'timer']) {
      expect(serialised).not.toContain(leaked);
    }
    expect(Object.keys(persisted)).not.toContain('autoRetry');

    // Simulate a restart: same snapshot, brand-new queue/scheduler.
    const second = setup();
    const restored = await second.queue.restore(saved!);
    expect(restored).toBe(1);
    expect(second.queue.get('t1')?.state).toBe('Error');
    expect(second.queue.get('t1')?.error?.code).toBe('NETWORK_TIMEOUT');
    expect(second.queue.autoRetryOf('t1')).toBeUndefined(); // no countdown lie
    expect(second.scheduler.scheduled).toEqual([]);
    expect(second.engine.downloadCalls.get('t1')).toBeUndefined();

    // It stays manually retryable.
    await second.queue.restart('t1');
    await flush();
    expect(second.queue.get('t1')?.state).toBe('Completed');
  });

  it('snapshot persistence failure during requeue never reports success and keeps the real error', async () => {
    const { queue, engine, scheduler, store, mem } = setup();
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }]);
    await queue.enqueue(record('t1'));
    await flush();
    expect(queue.autoRetryOf('t1')).toMatchObject({ phase: 'waiting', attempt: 1 });

    store!.failSave = true;
    scheduler.advance(3000);
    await flush();

    expect(queue.get('t1')?.state).toBe('Error');
    expect(queue.get('t1')?.error?.code).toBe('NETWORK_TIMEOUT');
    expect(engine.downloadCalls.get('t1')).toBe(1); // never started
    expect(scheduler.liveTimers()).toBe(0);
    expect(queue.autoRetryOf('t1')).toBeUndefined(); // no stale countdown / lie
    const logs = logsOf(mem);
    expect(logs.some((line) => line['event'] === 'auto-retry.succeeded')).toBe(false);
    expect(logs.find((line) => line['event'] === 'auto-retry.requeue.failed')).toMatchObject({
      level: 'WARNING',
      payload: { taskId: 't1', errorCode: 'NETWORK_TIMEOUT', attempt: 1, maxAttempts: 3, delayMs: 3000 },
    });

    store!.failSave = false;
    await queue.restart('t1');
    await flush();
    expect(queue.get('t1')?.state).toBe('Completed');
  });
});

// ---------------------------------------------------------------------------
// Data compatibility: fields, media reuse, .part resume, auth binding
// ---------------------------------------------------------------------------

describe('D-381 · the retry reuses restart() semantics exactly', () => {
  it('resets progress / stage / streams / error like restart(), keeps mediaInfo and request', async () => {
    const { queue, engine, scheduler } = setup();
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'hold']);
    await queue.enqueue(record('t1'));
    await flush();
    const afterFail = queue.get('t1')!;
    expect(afterFail.state).toBe('Error');
    expect(afterFail.mediaInfo).not.toBeNull();
    expect(afterFail.lastPercent).toBe(50);

    scheduler.advance(3000);
    await flush();
    // Second download started; the observation captured the record AT start.
    const second = engine.observations[1]!;
    expect(second).toBeDefined();
    expect(second.record?.state).toBe('Running');
    expect(second.record?.error).toBeNull();
    expect(second.record?.lastPercent).toBeNull(); // D-107 reset before the new run reported anything
    expect(second.record?.artifacts).toEqual([]);
    expect(second.record?.subtitleFiles).toEqual([]);
    // MediaInfo is reused (no second probe) and the request is untouched.
    expect(engine.probeCalls.get('https://example.org/t1')).toBe(1);
    expect(second.record?.mediaInfo).toEqual(afterFail.mediaInfo);
    expect(second.request.paths).toEqual(afterFail.request?.paths);
    expect(second.request.format).toEqual(afterFail.request?.format);
    expect(second.request.subtitle).toEqual(afterFail.request?.subtitle);
    expect(second.request.paths.tempDir).toBe('C:/temp'); // .part resume dir preserved

    engine.release('t1');
    await flush();
    expect(queue.get('t1')?.state).toBe('Completed');
  });

  it('emits auto-retry.succeeded with the original error code and delay', async () => {
    const { queue, engine, scheduler, mem } = setup();
    engine.scripts.set('t1', [{ fail: appError('DNS_FAILURE') }, 'completed']);
    await queue.enqueue(record('t1'));
    await flush();
    scheduler.advance(3000);
    await flush();
    const success = logsOf(mem).find((line) => line['event'] === 'auto-retry.succeeded');
    expect(success).toMatchObject({
      level: 'INFO',
      payload: { taskId: 't1', errorCode: 'DNS_FAILURE', attempt: 1, maxAttempts: 3, delayMs: 3000 },
    });
  });

  it('keeps the original auth binding and re-acquires a lease for the same profile on retry', async () => {
    const acquired: Array<{ scopeId: string; url: string; profileId: string | null; providerId: string | null }> = [];
    const released: string[] = [];
    const authLease: NonNullable<TaskQueueDeps['authLease']> = {
      async acquire(input) {
        acquired.push({ ...input });
        return { ok: true, cookiesFile: `C:/secure/leases/${input.scopeId}/cookies.txt` } as const;
      },
      async release(scopeId) { released.push(scopeId); },
    };
    const { queue, engine, scheduler } = setup({ authLease });
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'completed']);
    const bound = record('t1', {
      auth: { profileId: 'profile-42', providerId: 'provider-a', boundAt: '2026-12-31T00:00:00.000Z' },
    });
    await queue.enqueue(bound);
    await flush();
    expect(acquired).toHaveLength(1);
    expect(released).toEqual(['t1']);
    expect(queue.get('t1')?.auth).toEqual(bound.auth);

    scheduler.advance(3000);
    await flush();
    expect(queue.get('t1')?.state).toBe('Completed');
    expect(acquired).toHaveLength(2);
    expect(acquired[1]).toEqual({
      scopeId: 't1', url: 'https://example.org/t1', profileId: 'profile-42', providerId: 'provider-a',
    });
    expect(queue.get('t1')?.auth).toEqual(bound.auth);
    expect(released).toEqual(['t1', 't1']);
  });

  it('the runtime DTO extension is minimal and omitted when no plan exists', async () => {
    const { queue, engine, scheduler } = setup();
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'completed']);
    await queue.enqueue(record('t1'));
    await flush();

    const waiting = toTaskListItem(queue.get('t1')!, null, undefined, false, queue.autoRetryOf('t1'));
    expect(waiting.autoRetry).toEqual({ phase: 'waiting', attempt: 1, maxAttempts: 3, remainingMs: 3000 });
    const detail = toTaskDetail(queue.get('t1')!, false, queue.autoRetryOf('t1'));
    expect(detail.autoRetry).toEqual(waiting.autoRetry);
    expect(waiting).toMatchObject({ state: 'Error', errorCode: 'NETWORK_TIMEOUT', failureKind: 'network' });

    // Without runtime auto-retry state the DTO shape is byte-identical to before.
    const plain = toTaskListItem(record('t2'), null, undefined, false, undefined);
    expect(Object.keys(plain)).not.toContain('autoRetry');
    const plainDetail = toTaskDetail(record('t2'), false, undefined);
    expect(Object.keys(plainDetail)).not.toContain('autoRetry');

    scheduler.advance(3000);
    await flush();
    expect(toTaskListItem(queue.get('t1')!, null, undefined, false, queue.autoRetryOf('t1')).autoRetry).toBeUndefined();
  });

  it('logs never carry URLs, cookies or credentials', async () => {
    const { queue, engine, scheduler, mem } = setup();
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'completed']);
    await queue.enqueue(record('t1', {
      url: 'https://example.org/t1?token=SECRET-TOKEN-123',
      request: { ...request('t1'), url: 'https://example.org/t1?token=SECRET-TOKEN-123' },
    }));
    await flush();
    scheduler.advance(3000);
    await flush();
    const serialised = mem.state.logLines.join('\n');
    expect(serialised).toContain('auto-retry.scheduled');
    expect(serialised).toContain('auto-retry.succeeded');
    expect(serialised).not.toContain('SECRET-TOKEN-123');
    expect(serialised).not.toContain('cookies');
    expect(serialised).not.toContain('https://example.org');
  });
});

// ---------------------------------------------------------------------------
// D-382 (audit P1-1 / P3-1 / P4-1 / P4-2) — shutdown, lifecycle events, markers
// ---------------------------------------------------------------------------

describe('D-382 · disposeAutoRetry and quit-time safety (audit P1-1)', () => {
  it('disposeAutoRetry cancels every armed timer and clears runtime state; a late advance starts nothing', async () => {
    const { queue, engine, scheduler } = setup();
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'completed']);
    engine.scripts.set('t2', [{ fail: appError('HTTP_429') }, 'completed']);
    await queue.enqueue(record('t1'));
    await queue.enqueue(record('t2'));
    await flush();
    expect(queue.autoRetryOf('t1')?.phase).toBe('waiting');
    expect(queue.autoRetryOf('t2')?.phase).toBe('waiting');
    expect(scheduler.liveTimers()).toBe(2);

    queue.disposeAutoRetry();
    expect(scheduler.liveTimers()).toBe(0);
    expect(queue.autoRetryOf('t1')).toBeUndefined();
    expect(queue.autoRetryOf('t2')).toBeUndefined();
    const internal = queue as unknown as {
      autoRetryPlans: Map<string, unknown>; autoRetryUsed: Map<string, number>;
      autoRetryRuns: Map<string, unknown>; autoRetryExhausted: Set<string>;
    };
    expect(internal.autoRetryPlans.size).toBe(0);
    expect(internal.autoRetryUsed.size).toBe(0);
    expect(internal.autoRetryRuns.size).toBe(0);
    expect(internal.autoRetryExhausted.size).toBe(0);

    scheduler.advance(600000);
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(1);
    expect(engine.downloadCalls.get('t2')).toBe(1);
    expect(queue.get('t1')?.state).toBe('Error');
    expect(queue.get('t2')?.state).toBe('Error');

    // A callback that was already queued before cancel still cannot start anything.
    scheduler.scheduled[0]?.onDue();
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(1);
  });

  it('quit sequence (dispose + pauseIntake + cancel) never spawns a fresh run for a waiting task', async () => {
    const { queue, engine, scheduler } = setup({ concurrency: 1 });
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'completed']);
    engine.scripts.set('t2', ['hold']);
    engine.scripts.set('t3', ['completed']);
    await queue.enqueue(record('t1'));
    await flush();
    expect(queue.autoRetryOf('t1')?.phase).toBe('waiting');
    await queue.enqueue(record('t2'));
    await flush();
    expect(engine.active.has('t2')).toBe(true);
    await queue.enqueue(record('t3'));
    await flush();
    expect(queue.isPending('t3')).toBe(true);

    // The quit pipeline's D-382 prefix: disarm auto retries and stop intake
    // BEFORE cancelling in-flight downloads.
    queue.disposeAutoRetry();
    queue.pauseIntake();
    const report = await cancelRunningTasksForShutdown(queue);
    // D-247/D-255: the running download and the parked queued task are both
    // cancelled (the queued one is dropped from the FIFO, never started).
    expect(report.tasks.map((task) => `${task.taskId}=${task.outcome}`))
      .toEqual(['t2=confirmed', 't3=confirmed']);
    expect(queue.get('t2')?.state).toBe('Canceled');

    // The 3 s plan would have fired here; nothing starts a fresh run.
    scheduler.advance(3000);
    await flush();
    expect(engine.downloadCalls.get('t1')).toBe(1);
    expect(queue.get('t1')?.state).toBe('Error');
    expect(queue.get('t3')).toBeUndefined();
    expect(engine.downloadCalls.get('t3')).toBeUndefined();
  });

  it('the production quit pipeline disarms auto retry and pauses intake before cancelling', () => {
    const source = readFileSync(
      new URL('../../apps/desktop/src/main/startup/shutdown.ts', import.meta.url), 'utf8',
    );
    const dispose = source.indexOf('queue.disposeAutoRetry();');
    const pause = source.indexOf('queue.pauseIntake();');
    const cancel = source.indexOf('cancelRunningTasksForShutdown(queue)');
    expect(dispose).toBeGreaterThan(-1);
    expect(pause).toBeGreaterThan(-1);
    expect(cancel).toBeGreaterThan(-1);
    expect(dispose).toBeLessThan(cancel);
    expect(pause).toBeLessThan(cancel);
  });
});

describe('D-382 · lifecycle events, cancel cleanup and exhausted marker (audit P3-1 / P4-1 / P4-2)', () => {
  it('emits waiting → requeueing for a retryable failure, and stopped for a plain non-eligible failure', async () => {
    const { queue, engine, scheduler } = setup();
    const events: string[] = [];
    queue.onEvent((event) => {
      if (event.type === 'auto-retry') {
        events.push(`${event.phase}:${event.taskId}:${event.errorCode ?? 'none'}`);
      }
    });
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'completed']);
    engine.scripts.set('t2', [{ fail: appError('HTTP_403', false) }]);
    await queue.enqueue(record('t1'));
    await flush();
    expect(events).toEqual(['waiting:t1:NETWORK_TIMEOUT']);

    scheduler.advance(3000);
    await flush();
    expect(queue.get('t1')?.state).toBe('Completed');
    expect(events).toEqual(['waiting:t1:NETWORK_TIMEOUT', 'requeueing:t1:NETWORK_TIMEOUT']);

    await queue.enqueue(record('t2'));
    await flush();
    expect(events.at(-1)).toBe('stopped:t2:HTTP_403');
    expect(queue.autoRetryOf('t2')).toBeUndefined();
  });

  it('a canceled auto-retry run clears its consumed counter (audit P4-1)', async () => {
    const { queue, engine, scheduler } = setup();
    engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'hold']);
    await queue.enqueue(record('t1'));
    await flush();
    scheduler.advance(3000);
    await flush();
    expect(engine.active.has('t1')).toBe(true); // second run is executing
    expect(queue.get('t1')?.state).toBe('Running');

    await expect(queue.cancel('t1')).resolves.toBe(true);
    await flush();
    expect(queue.get('t1')?.state).toBe('Canceled');
    const internal = queue as unknown as {
      autoRetryUsed: Map<string, number>; autoRetryExhausted: Set<string>;
      autoRetryRuns: Map<string, unknown>; autoRetryPlans: Map<string, unknown>;
    };
    expect(internal.autoRetryUsed.has('t1')).toBe(false);
    expect(internal.autoRetryExhausted.has('t1')).toBe(false);
    expect(internal.autoRetryRuns.size).toBe(0);
    expect(internal.autoRetryPlans.size).toBe(0);
    expect(queue.autoRetryOf('t1')).toBeUndefined();
  });

  it('a 4th failure with a non-retryable code is STOPPED, never shown as "retries exhausted" (audit P4-2)', async () => {
    const { queue, engine, scheduler, mem } = setup();
    const transient = { fail: appError('NETWORK_TIMEOUT') } as const;
    const blocked = { fail: appError('HTTP_403', false) } as const;
    engine.scripts.set('t1', [transient, transient, transient, blocked]);
    await queue.enqueue(record('t1'));
    await flush();
    scheduler.advance(3000); await flush();
    scheduler.advance(9000); await flush();
    scheduler.advance(27000); await flush();

    expect(engine.downloadCalls.get('t1')).toBe(4);
    expect(queue.get('t1')?.state).toBe('Error');
    expect(queue.get('t1')?.error?.code).toBe('HTTP_403');
    // Budget is numerically spent, but the cycle ended because the final error
    // is not auto-retryable — no misleading "exhausted" badge.
    expect(queue.autoRetryOf('t1')).toBeUndefined();
    const logs = logsOf(mem);
    expect(logs.some((line) => line['event'] === 'auto-retry.exhausted')).toBe(false);
    expect(logs.find((line) => line['event'] === 'auto-retry.stopped')).toMatchObject({
      payload: { taskId: 't1', finalErrorCode: 'HTTP_403', reason: 'not-retryable' },
    });

    // Control: the same budget ending on a retryable failure IS exhausted.
    const control = setup();
    control.engine.scripts.set('t2', [transient, transient, transient, transient]);
    await control.queue.enqueue(record('t2'));
    await flush();
    control.scheduler.advance(3000); await flush();
    control.scheduler.advance(9000); await flush();
    control.scheduler.advance(27000); await flush();
    expect(control.queue.autoRetryOf('t2')).toEqual({ phase: 'exhausted', attempt: 3, maxAttempts: 3 });
  });

  it('real TaskQueue × PowerOffService: waiting/retry success starts the countdown, exhaustion cancels as failed', async () => {
    const spawnRecorder = () => {
      const calls: Array<{ args: readonly string[] }> = [];
      return {
        calls,
        spawn: (command: string, args: readonly string[]) => {
          calls.push({ args: [...args] });
          return {
            once(event: string, listener: (value: never) => void) {
              if (event === 'exit') (listener as unknown as (code: number) => void)(0);
            },
            unref: () => undefined,
          };
        },
      };
    };

    // Success path: a retryable failure must NOT cancel the armed shutdown;
    // only the successful retry's Completed event lets the countdown begin.
    const first = setup();
    const firstSpawn = spawnRecorder();
    const firstPower = createPowerOffService({
      supported: true, queue: first.queue, spawn: firstSpawn.spawn,
      now: () => first.scheduler.now, schedule: () => () => undefined,
    });
    first.engine.scripts.set('t1', [{ fail: appError('NETWORK_TIMEOUT') }, 'completed']);
    firstPower.arm();
    await first.queue.enqueue(record('t1'));
    await flush();
    expect(firstPower.status()).toMatchObject({ armed: true, phase: 'idle', failedTasks: 0 });
    expect(firstSpawn.calls).toHaveLength(0);

    first.scheduler.advance(3000);
    await flush();
    expect(first.queue.get('t1')?.state).toBe('Completed');
    expect(firstSpawn.calls).toHaveLength(1);
    expect(firstSpawn.calls[0]?.args[0]).toBe('/s');
    expect(firstPower.status()).toMatchObject({ phase: 'counting', armed: true, failedTasks: 0 });
    firstPower.dispose();

    // Exhaustion path: only the 4th (final) failure cancels the shutdown.
    const second = setup();
    const secondSpawn = spawnRecorder();
    const secondPower = createPowerOffService({
      supported: true, queue: second.queue, spawn: secondSpawn.spawn,
      now: () => second.scheduler.now, schedule: () => () => undefined,
    });
    const fail = { fail: appError('NETWORK_TIMEOUT') } as const;
    second.engine.scripts.set('t2', [fail, fail, fail, fail]);
    secondPower.arm();
    await second.queue.enqueue(record('t2'));
    await flush();
    second.scheduler.advance(3000); await flush();
    second.scheduler.advance(9000); await flush();
    second.scheduler.advance(27000); await flush();
    expect(second.queue.autoRetryOf('t2')).toEqual({ phase: 'exhausted', attempt: 3, maxAttempts: 3 });
    expect(secondPower.status()).toMatchObject({
      armed: false, phase: 'canceled', reason: 'failed', failedTasks: 1,
    });
    expect(secondSpawn.calls).toHaveLength(0);
    secondPower.dispose();
  });
});
