/**
 * D-324 · "shut down when this queue finishes" (main-process service).
 *
 * Every case here drives an INJECTED spawn / clock / scheduler: nothing in this
 * file can shut the machine down, and no test waits for a real second. The
 * owner task book's safety rules are each pinned by a case:
 *   - an empty queue never fires (the "user ticked the box at boot" trap),
 *   - a parked (pending) record keeps the queue busy,
 *   - Error / Canceled cancels the whole thing and reports how many failed,
 *   - a new task during the countdown issues `shutdown /a`,
 *   - a real quit issues `shutdown /a` and stops evaluating,
 *   - the arm is one-shot per arm() call.
 */
import { describe, it, expect } from 'vitest';
import type { TaskEvent } from '@ytvdlt/shared';
import {
  createPowerOffService, DEFAULT_POWER_OFF_SECONDS, POWER_OFF_SECONDS,
  type PowerOffChild, type PowerOffQueue,
} from '../../apps/desktop/src/main/power-off-service.js';

interface FakeRecord { readonly id: string; state: string }

/** Minimal queue: mutable records + synchronous listener fan-out. */
function makeQueue(initial: readonly { id: string; state: string }[], pending: readonly string[] = []) {
  const records: FakeRecord[] = initial.map((entry) => ({ ...entry }));
  const pendingIds = new Set(pending);
  const listeners = new Set<(event: TaskEvent) => void>();
  return {
    records,
    list: (): readonly FakeRecord[] => records.map((entry) => ({ ...entry })),
    isPending: (taskId: string): boolean => pendingIds.has(taskId),
    onEvent(listener: (event: TaskEvent) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    emit(event: TaskEvent): void {
      for (const listener of [...listeners]) listener(event);
    },
    /** Move one record and emit the matching state-changed event. */
    move(taskId: string, from: string, to: string): void {
      const record = records.find((entry) => entry.id === taskId);
      if (record !== undefined) record.state = to;
      this.emit({ type: 'state-changed', taskId, from: from as never, to: to as never });
    },
    add(taskId: string): void {
      records.push({ id: taskId, state: 'Idle' });
      this.emit({ type: 'state-changed', taskId, from: 'Idle' as never, to: 'Idle' as never });
    },
  };
}

/** Deterministic clock + one-shot timers. */
function makeClock() {
  let clock = 1_000;
  let timers: { fn: () => void; at: number }[] = [];
  return {
    now: (): number => clock,
    schedule(fn: () => void, delayMs: number): () => void {
      const timer = { fn, at: clock + delayMs };
      timers.push(timer);
      return () => { timers = timers.filter((entry) => entry !== timer); };
    },
    advance(ms: number): void {
      clock += ms;
      const due = timers.filter((entry) => entry.at <= clock);
      timers = timers.filter((entry) => entry.at > clock);
      for (const timer of due) timer.fn();
    },
    pending: (): number => timers.length,
  };
}

function makeSpawn() {
  const calls: { command: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
  const spawn = (command: string, args: readonly string[], options: Record<string, unknown>): PowerOffChild => {
    calls.push({ command, args: [...args], options });
    return {
      // D-350: the OS answers within milliseconds, so the double answers
      // synchronously (code 0 = "accepted"). Until that confirmation arrives no
      // countdown exists, which is exactly what the production path relies on.
      once(event: string, listener: (value: never) => void) {
        if (event === 'exit') (listener as unknown as (code: number) => void)(0);
      },
      unref: () => undefined,
    };
  };
  return { calls, spawn };
}

/**
 * D-350 · a spawn whose exit code the test decides. `exit()` must be called for
 * any `/s` the test wants acknowledged; not calling it models a child that
 * never reports.
 */
function makeDeferredSpawn() {
  const calls: { command: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
  let pending: ((code: number | null) => void) | null = null;
  const spawn = (command: string, args: readonly string[], options: Record<string, unknown>): PowerOffChild => {
    calls.push({ command, args: [...args], options });
    return {
      once(event: string, listener: (value: never) => void) {
        if (event === 'exit') pending = listener as unknown as (code: number | null) => void;
      },
      unref: () => undefined,
    };
  };
  return {
    calls,
    spawn,
    exit(code: number | null): void {
      const listener = pending;
      pending = null;
      listener?.(code);
    },
    pendingExit: (): boolean => pending !== null,
  };
}

function boot(options: {
  records?: readonly { id: string; state: string }[];
  pending?: readonly string[];
  supported?: boolean;
} = {}) {
  const queue = makeQueue(options.records ?? [], options.pending ?? []);
  const clock = makeClock();
  const spawner = makeSpawn();
  const service = createPowerOffService({
    supported: options.supported ?? true,
    queue: queue as unknown as PowerOffQueue,
    spawn: spawner.spawn,
    now: clock.now,
    schedule: clock.schedule,
  });
  return { queue, clock, spawns: spawner.calls, service };
}

/** Same wiring, but the OS answer is driven by the test (D-350). */
function bootDeferred(options: {
  records?: readonly { id: string; state: string }[];
} = {}) {
  const queue = makeQueue(options.records ?? []);
  const clock = makeClock();
  const spawner = makeDeferredSpawn();
  const service = createPowerOffService({
    supported: true,
    queue: queue as unknown as PowerOffQueue,
    spawn: spawner.spawn,
    now: clock.now,
    schedule: clock.schedule,
  });
  return { queue, clock, spawns: spawner.calls, service, exit: spawner.exit };
}

const shutdownCalls = (calls: readonly { command: string }[]): number =>
  calls.filter((call) => call.command === 'shutdown').length;

const aborts = (calls: readonly { args: readonly string[] }[]): number =>
  calls.filter((call) => call.args[0] === '/a').length;

describe('D-324 · power-off service · arming rules', () => {
  it('空队列勾选后等到天亮也不关机（必须见过至少一个活跃任务）', () => {
    const { service, clock, spawns } = boot();
    const status = service.arm();
    expect(status).toMatchObject({ supported: true, armed: true, phase: 'idle', secondsLeft: 0 });
    clock.advance(10 * 60 * 1000);
    expect(shutdownCalls(spawns)).toBe(0);
  });

  it('非 Windows 构建如实报告 supported:false，连 arm 都不执行', () => {
    const { service, spawns } = boot({ supported: false });
    const status = service.arm();
    expect(status).toMatchObject({ supported: false, armed: false });
    expect(shutdownCalls(spawns)).toBe(0);
  });

  it('活跃任务跑完 → 默认 60 秒倒计时，argv 由主进程拼好', () => {
    const { service, queue, clock, spawns } = boot({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    expect(spawns).toHaveLength(0); // 队列还忙，不能提前开火
    queue.move('t1', 'Running', 'Completed');
    expect(spawns).toHaveLength(1);
    expect(spawns[0]).toMatchObject({
      command: 'shutdown',
      args: ['/s', '/t', String(DEFAULT_POWER_OFF_SECONDS), '/c', 'YTVDLT: 下载已完成，60 秒后关机'],
    });
    // 直接 spawn，不经 shell；窗口隐藏、无 stdio
    expect(spawns[0]?.options).toMatchObject({ windowsHide: true, stdio: 'ignore' });
    expect(service.status()).toMatchObject({ phase: 'counting', secondsLeft: 60, armed: true });

    clock.advance(30 * 1000);
    expect(service.status().secondsLeft).toBe(30);
    clock.advance(30 * 1000);
    expect(service.status().phase).toBe('done');
    // 倒计时结束时不再发第二条命令：关机由系统侧执行
    expect(shutdownCalls(spawns)).toBe(1);
  });

  it('countdown 长度可选（白名单内），非法值在服务层也拒绝', () => {
    const { service, queue, spawns } = boot({ records: [{ id: 't1', state: 'Running' }] });
    expect(POWER_OFF_SECONDS).toContain(120);
    expect(() => service.arm(45)).toThrow(/countdown must be/);
    service.arm(120);
    queue.move('t1', 'Running', 'Completed');
    expect(spawns[0]?.args.slice(0, 3)).toEqual(['/s', '/t', '120']);
    expect(String(spawns[0]?.args[4])).toContain('120');
  });

  it('排队中的 pending 记录也算“还在忙”', () => {
    const { service, queue, spawns } = boot({
      records: [{ id: 't1', state: 'Running' }, { id: 't2', state: 'Completed' }],
      pending: ['t2'],
    });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    // 状态全settled，但 t2 还停在 FIFO 里 → 不能关机
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({ phase: 'idle', armed: true });
  });

  it('重新 arm 必须重新见过活跃任务：上一轮 disarm 后空闲的队列不开火', () => {
    const { service, queue, spawns } = boot({ records: [{ id: 't1', state: 'Running' }] });
    service.arm(30);
    service.disarm();
    queue.move('t1', 'Running', 'Completed');
    // 用户只是「给下一批任务先挂着」：此刻队列空闲，但这一轮 arm 还没见过活跃任务。
    const status = service.arm(30);
    expect(shutdownCalls(spawns)).toBe(0);
    expect(status).toMatchObject({ armed: true, phase: 'idle', secondsLeft: 0 });

    queue.add('t2');
    queue.move('t2', 'Running', 'Completed');
    expect(shutdownCalls(spawns)).toBe(1);
  });

  it('一次性 arm：倒计时结束（done）后队列再忙再闲也不二次关机', () => {
    const { service, queue, clock, spawns } = boot({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    clock.advance(60 * 1000);
    expect(service.status().phase).toBe('done');

    queue.add('t2');
    queue.move('t2', 'Running', 'Completed');
    clock.advance(60 * 1000);
    expect(shutdownCalls(spawns)).toBe(1);
  });
});

describe('D-324 · power-off service · cancel rules', () => {
  it('有任务 Error / Canceled → 不关机，报告失败数', () => {
    const { service, queue, spawns } = boot({ records: [{ id: 't1', state: 'Running' }, { id: 't2', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Error');
    queue.move('t2', 'Running', 'Canceled');
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({
      armed: false, phase: 'canceled', reason: 'failed', failedTasks: 2, secondsLeft: 0,
    });
  });

  it('倒计时期间来了新任务 → shutdown /a，界面能看到原因', () => {
    const { service, queue, clock, spawns } = boot({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    expect(spawns[0]?.args[0]).toBe('/s');
    queue.add('t2');
    expect(spawns[1]).toMatchObject({ command: 'shutdown', args: ['/a'] });
    expect(service.status()).toMatchObject({ armed: false, phase: 'canceled', reason: 'new-task' });
    clock.advance(120 * 1000);
    // 取消之后不会再自己开回去
    expect(shutdownCalls(spawns)).toBe(2);
  });

  it('手动取消关机 → 只对本进程发起的倒计时发 /a', () => {
    const { service, queue, spawns } = boot({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    const status = service.disarm();
    expect(spawns[1]).toMatchObject({ command: 'shutdown', args: ['/a'] });
    expect(status).toMatchObject({ armed: false, phase: 'canceled', reason: 'user' });
  });

  it('没有待定关机时 disarm 不发 /a（不盲调）', () => {
    const { service, spawns } = boot();
    service.disarm();
    expect(shutdownCalls(spawns)).toBe(0);
  });

  it('退出应用（will-quit）→ /a，且之后不再评估队列', () => {
    const { service, queue, spawns } = boot({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    service.abortOnQuit();
    expect(spawns[1]).toMatchObject({ command: 'shutdown', args: ['/a'] });
    expect(service.status()).toMatchObject({ armed: false, reason: 'quit' });

    queue.add('t2');
    queue.move('t2', 'Running', 'Completed');
    expect(shutdownCalls(spawns)).toBe(2);
  });
});

/**
 * D-350 · `spawn` 成功 ≠ OS 已排定关机。
 *
 * Windows 在「已经有一次关机在排队」时会让 `shutdown /s` 以 **1190** 退出，
 * 而进程本身照样被拉起来——只看 spawn 是否成功，就会把别人的关机计划当成自己的：
 * 界面画着倒计时，用户取消/退出时那条 `shutdown /a` 取消的却是**他自己**排的那次。
 * 这组用例钉住「先确认、后认领」：exit 0 才算我们的，其余一律不认领、不发 /a。
 */
describe('D-350 · 关机所有权以 exit code 为准，不以 spawn 成功为准', () => {
  it('OS 拒绝（例如已有另一个关机计划）→ 不画倒计时，且之后永不发 /a', () => {
    const { service, queue, spawns, exit } = bootDeferred({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    // 命令发出去了，但还没有确认：此时不该有倒计时。
    expect(spawns).toHaveLength(1);
    expect(service.status()).toMatchObject({ phase: 'idle', armed: true, secondsLeft: 0 });

    exit(1190);
    expect(service.status()).toMatchObject({ phase: 'canceled', armed: false, reason: 'unavailable' });

    // 关键断言：用户随后取消 / 退出，都不得发出 /a——那是别人的关机计划。
    service.disarm();
    service.abortOnQuit();
    expect(aborts(spawns)).toBe(0);
    expect(shutdownCalls(spawns)).toBe(1);
  });

  it('子进程始终不回话 → 按「未排定」处理，同样不发 /a', () => {
    const { service, queue, clock, spawns } = bootDeferred({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    clock.advance(2_000);
    expect(service.status()).toMatchObject({ phase: 'canceled', reason: 'unavailable' });
    service.abortOnQuit();
    expect(aborts(spawns)).toBe(0);
  });

  it('确认成功后才开始倒计时，倒计时长度从确认时刻起算', () => {
    const { service, queue, clock, spawns, exit } = bootDeferred({ records: [{ id: 't1', state: 'Running' }] });
    service.arm(120);
    queue.move('t1', 'Running', 'Completed');
    expect(service.status().phase).toBe('idle');
    // 1 s into the confirmation window (well inside the 2 s safety timeout).
    clock.advance(1_000);
    exit(0);
    // The OS starts its own timer when it accepts, so the deadline runs from
    // here — not from the moment the (unconfirmed) command was spawned.
    expect(service.status()).toMatchObject({ phase: 'counting', secondsLeft: 120 });
    clock.advance(60_000);
    expect(service.status().secondsLeft).toBe(60);
    expect(shutdownCalls(spawns)).toBe(1);
  });

  it('D-371: disarming then re-arming inside the confirmation window clears the old cancel intent', () => {
    const { service, queue, spawns, exit } = bootDeferred({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    expect(service.disarm().armed).toBe(false);
    service.arm();
    exit(0);
    expect(aborts(spawns)).toBe(0);
    expect(service.status()).toMatchObject({ phase: 'counting', armed: true });
  });

  it('确认期间用户取消：确认成功后立刻 /a（此时它确实是我们的）', () => {
    const { service, queue, spawns, exit } = bootDeferred({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    expect(service.disarm().armed).toBe(false);
    exit(0);
    expect(aborts(spawns)).toBe(1);
    expect(service.status()).toMatchObject({ phase: 'canceled', reason: 'user' });
  });

  it('确认期间有新任务加入：确认成功后 /a，理由是新任务', () => {
    const { service, queue, spawns, exit } = bootDeferred({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    queue.add('t2');
    exit(0);
    expect(aborts(spawns)).toBe(1);
    expect(service.status()).toMatchObject({ phase: 'canceled', reason: 'new-task' });
  });

  it('D-378: a failure inside the confirmation window cancels the confirmed shutdown (rule 3)', () => {
    const { service, queue, spawns, exit } = bootDeferred({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    expect(spawns).toHaveLength(1);
    // The queue can look idle again right after a failure — the window must
    // not swallow it and let `settleSchedule` start the countdown.
    queue.move('t1', 'Completed', 'Error');
    exit(0);
    expect(aborts(spawns)).toBe(1);
    expect(service.status()).toMatchObject({
      phase: 'canceled', armed: false, reason: 'failed', failedTasks: 1, secondsLeft: 0,
    });
  });

  it('D-378: a new task that starts and fails inside the window also cancels it, citing the failure', () => {
    const { service, queue, spawns, exit } = bootDeferred({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    queue.add('t2');
    queue.move('t2', 'Idle', 'FetchingInfo');
    queue.move('t2', 'FetchingInfo', 'Error');
    exit(0);
    expect(aborts(spawns)).toBe(1);
    expect(service.status()).toMatchObject({ phase: 'canceled', armed: false, reason: 'failed', failedTasks: 1 });
  });

  it('确认期间退出应用：确认成功后 /a，不把关机留给用户', () => {
    const { service, queue, spawns, exit } = bootDeferred({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Completed');
    service.abortOnQuit();
    exit(0);
    expect(aborts(spawns)).toBe(1);
  });
});

describe('D-382 · power-off × auto-retry lifecycle', () => {
  type AutoPhase = 'waiting' | 'requeueing' | 'exhausted' | 'stopped';

  /** Queue double WITH the D-382 runtime auto-retry surface. */
  function bootAuto(initial: readonly { id: string; state: string }[]) {
    const records: FakeRecord[] = initial.map((entry) => ({ ...entry }));
    const autoRetries = new Map<string, { phase: string }>();
    const listeners = new Set<(event: TaskEvent) => void>();
    const queue = {
      records,
      list: (): readonly FakeRecord[] => records.map((entry) => ({ ...entry })),
      isPending: (): boolean => false,
      autoRetryOf: (taskId: string): { phase: string } | undefined => autoRetries.get(taskId),
      onEvent(listener: (event: TaskEvent) => void): () => void {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      emit(event: TaskEvent): void {
        for (const listener of [...listeners]) listener(event);
      },
      move(taskId: string, from: string, to: string): void {
        const record = records.find((entry) => entry.id === taskId);
        if (record !== undefined) record.state = to;
        queue.emit({ type: 'state-changed', taskId, from: from as never, to: to as never });
      },
      auto(taskId: string, phase: AutoPhase): void {
        if (phase === 'waiting' || phase === 'requeueing') autoRetries.set(taskId, { phase });
        else autoRetries.delete(taskId);
        queue.emit({ type: 'auto-retry', taskId, phase });
      },
      clearAuto(taskId: string): void { autoRetries.delete(taskId); },
    };
    const clock = makeClock();
    const spawner = makeSpawn();
    const service = createPowerOffService({
      supported: true,
      queue: queue as unknown as PowerOffQueue,
      spawn: spawner.spawn,
      now: clock.now,
      schedule: clock.schedule,
    });
    return { queue, clock, spawns: spawner.calls, service };
  }

  it('可重试失败等待期间不取消已 arm 的关机，重试成功后才进入倒计时', () => {
    const { service, queue, spawns } = bootAuto([{ id: 't1', state: 'Running' }]);
    service.arm();
    queue.move('t1', 'Running', 'Error');
    // The decision has not arrived yet: no premature countdown, no failure.
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({ armed: true, phase: 'idle', failedTasks: 0 });

    queue.auto('t1', 'waiting');
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({ armed: true, phase: 'idle', failedTasks: 0 });

    queue.auto('t1', 'requeueing');
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({ armed: true, phase: 'idle', failedTasks: 0 });

    queue.clearAuto('t1');
    queue.move('t1', 'Error', 'ReadyWithInfo');
    queue.move('t1', 'ReadyWithInfo', 'Running');
    queue.move('t1', 'Running', 'Completed');
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.args[0]).toBe('/s');
    expect(service.status()).toMatchObject({ phase: 'counting', armed: true, failedTasks: 0 });
  });

  it('重试次数耗尽 → 计一次失败并取消关机（reason failed）', () => {
    const { service, queue, spawns } = bootAuto([{ id: 't1', state: 'Running' }]);
    service.arm();
    queue.move('t1', 'Running', 'Error');
    queue.auto('t1', 'waiting');
    queue.auto('t1', 'requeueing');
    queue.move('t1', 'Error', 'ReadyWithInfo');
    queue.move('t1', 'ReadyWithInfo', 'Running');
    queue.move('t1', 'Running', 'Error');
    queue.auto('t1', 'exhausted');
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({
      armed: false, phase: 'canceled', reason: 'failed', failedTasks: 1, secondsLeft: 0,
    });
  });

  it('重试链以不可重试错误停止（stopped）→ 同样只计一次失败', () => {
    const { service, queue, spawns } = bootAuto([{ id: 't1', state: 'Running' }]);
    service.arm();
    queue.move('t1', 'Running', 'Error');
    queue.auto('t1', 'waiting');
    queue.auto('t1', 'requeueing');
    queue.move('t1', 'Error', 'ReadyWithInfo');
    queue.move('t1', 'ReadyWithInfo', 'Running');
    queue.move('t1', 'Running', 'Error');
    queue.auto('t1', 'stopped');
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({
      armed: false, phase: 'canceled', reason: 'failed', failedTasks: 1,
    });
  });

  it('普通首次失败（无自动重试资格）仍按旧规则立即失败', () => {
    const { service, queue, spawns } = bootAuto([{ id: 't1', state: 'Running' }]);
    service.arm();
    queue.move('t1', 'Running', 'Error');
    queue.auto('t1', 'stopped');
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({ armed: false, phase: 'canceled', reason: 'failed', failedTasks: 1 });
  });

  it('pending-error 决策窗口内有另一任务完成：队列仍视为忙，不提前开火', () => {
    const { service, queue, spawns } = bootAuto([
      { id: 't1', state: 'Running' }, { id: 't2', state: 'Running' },
    ]);
    service.arm();
    queue.move('t1', 'Running', 'Error'); // decision pending
    queue.move('t2', 'Running', 'Completed');
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({ armed: true, phase: 'idle' });

    queue.auto('t1', 'waiting');
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({ armed: true, phase: 'idle', failedTasks: 0 });

    queue.auto('t1', 'exhausted');
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({ armed: false, phase: 'canceled', reason: 'failed', failedTasks: 1 });
  });
});

describe('D-385 · Paused counts as an unfinished queue', () => {
  it('pausing the last running task does not start the countdown; only resuming and completing does', () => {
    const { service, queue, spawns, clock } = boot({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    clock.advance(60_000);
    queue.move('t1', 'Running', 'Paused');
    expect(shutdownCalls(spawns)).toBe(0);
    expect(service.status()).toMatchObject({ armed: true, phase: 'idle', failedTasks: 0 });
    clock.advance(10 * 60 * 1000);
    expect(shutdownCalls(spawns)).toBe(0);

    queue.move('t1', 'Paused', 'ReadyWithInfo');
    queue.move('t1', 'ReadyWithInfo', 'Running');
    expect(shutdownCalls(spawns)).toBe(0);
    queue.move('t1', 'Running', 'Completed');
    expect(shutdownCalls(spawns)).toBe(1);
    expect(spawns[0]?.args[0]).toBe('/s');
    expect(service.status()).toMatchObject({ phase: 'counting', armed: true, failedTasks: 0 });
  });

  it('disarming while a task is paused cancels the arm cleanly', () => {
    const { service, queue, spawns } = boot({ records: [{ id: 't1', state: 'Running' }] });
    service.arm();
    queue.move('t1', 'Running', 'Paused');
    expect(shutdownCalls(spawns)).toBe(0);
    const status = service.disarm();
    expect(status).toMatchObject({ armed: false, phase: 'idle' });
    queue.move('t1', 'Paused', 'ReadyWithInfo');
    queue.move('t1', 'ReadyWithInfo', 'Running');
    queue.move('t1', 'Running', 'Completed');
    expect(shutdownCalls(spawns)).toBe(0);
  });
});
