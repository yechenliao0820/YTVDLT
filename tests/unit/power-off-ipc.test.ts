/**
 * D-324 · the two power-off IPC channels.
 *
 * These pin the TRUST BOUNDARY, not the countdown (that is
 * `power-off-service.test.ts`): the renderer may send `{armed, seconds?}` and
 * nothing else, `seconds` must be an allowlisted integer, and a build without
 * the service answers `supported:false` instead of accepting an arm that
 * nothing will honour.
 */
import { describe, it, expect } from 'vitest';
import { IPC_CHANNELS } from '@ytvdlt/shared';
import { createPowerOffHandlers } from '../../apps/desktop/src/main/m5-power-off-handlers.js';
import type { PowerOffPort, PowerOffStatus } from '../../apps/desktop/src/main/m5-channels.js';

function statusOf(overrides: Partial<PowerOffStatus> = {}): PowerOffStatus {
  return {
    supported: true,
    armed: false,
    phase: 'idle',
    secondsLeft: 0,
    reason: '',
    failedTasks: 0,
    ...overrides,
  };
}

function fakePort(supported = true) {
  const calls: { kind: string; seconds?: number }[] = [];
  let current = statusOf({ supported });
  const port: PowerOffPort = {
    arm(seconds?: number) {
      calls.push(seconds === undefined ? { kind: 'arm' } : { kind: 'arm', seconds });
      current = statusOf({ supported, armed: true });
      return current;
    },
    disarm() {
      calls.push({ kind: 'disarm' });
      current = statusOf({ supported, phase: 'canceled', reason: 'user' });
      return current;
    },
    status: () => current,
    abortOnQuit: () => undefined,
    dispose: () => undefined,
  };
  return { port, calls };
}

describe('D-324 · power-off IPC', () => {
  it('STATUS 零载荷：多一个键就被拒', async () => {
    const { port } = fakePort();
    const handlers = createPowerOffHandlers({ powerOff: port });
    const status = handlers.get(IPC_CHANNELS.POWER_OFF_STATUS);
    expect(status).toBeTypeOf('function');
    await expect(status!({})).resolves.toMatchObject({ supported: true, phase: 'idle' });
    await expect(status!({ seconds: 60 })).rejects.toThrow(/key not allowed/);
  });

  it('ARM 只接受布尔 armed；缺省秒数走默认值', async () => {
    const { port, calls } = fakePort();
    const handlers = createPowerOffHandlers({ powerOff: port });
    const arm = handlers.get(IPC_CHANNELS.POWER_OFF_ARM)!;
    await arm({ armed: true });
    expect(calls).toEqual([{ kind: 'arm' }]);
    await arm({ armed: false });
    expect(calls.at(-1)).toEqual({ kind: 'disarm' });
  });

  it('seconds 必须是白名单里的整数（30/60/120/300）', async () => {
    const { port, calls } = fakePort();
    const arm = createPowerOffHandlers({ powerOff: port }).get(IPC_CHANNELS.POWER_OFF_ARM)!;
    await arm({ armed: true, seconds: 120 });
    expect(calls.at(-1)).toEqual({ kind: 'arm', seconds: 120 });
    for (const bad of [45, 0, -60, 60.5, '60', null, true]) {
      await expect(arm({ armed: true, seconds: bad })).rejects.toThrow(/countdown/);
    }
    // 拒绝不能留下半个 arm
    expect(calls.filter((call) => call.kind === 'arm' && call.seconds !== undefined)).toHaveLength(1);
  });

  it('armed 不是布尔就拒绝（不猜“真值”）', async () => {
    const { port } = fakePort();
    const arm = createPowerOffHandlers({ powerOff: port }).get(IPC_CHANNELS.POWER_OFF_ARM)!;
    for (const bad of ['true', 1, null, undefined]) {
      await expect(arm({ armed: bad })).rejects.toThrow(/boolean/);
    }
  });

  it('没有服务（单测构建 / 非 Windows）→ supported:false，ARM 不转发', async () => {
    const handlers = createPowerOffHandlers({});
    const status = handlers.get(IPC_CHANNELS.POWER_OFF_STATUS)!;
    const arm = handlers.get(IPC_CHANNELS.POWER_OFF_ARM)!;
    await expect(status({})).resolves.toMatchObject({ supported: false, armed: false });
    await expect(arm({ armed: true, seconds: 60 })).resolves.toMatchObject({ supported: false, armed: false });
  });

  it('服务自称不支持时，ARM 也不转发给服务', async () => {
    const { port, calls } = fakePort(false);
    const arm = createPowerOffHandlers({ powerOff: port }).get(IPC_CHANNELS.POWER_OFF_ARM)!;
    await expect(arm({ armed: true })).resolves.toMatchObject({ supported: false });
    expect(calls).toEqual([]);
  });
});
