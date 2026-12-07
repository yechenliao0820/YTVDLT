/**
 * m5-power-off-handlers.ts — D-324 · the two "shut down when this queue
 * finishes" channels.
 *
 * Domain file in the D-314/D-225 sense: the handler BODIES live here, the
 * channel names in `shared/src/ipc.ts`, the payload whitelist in
 * `m5-contracts.ts` and the registration goes through the composition root
 * (`m5-channels.ts`) like every other M5 domain. Nothing here may bypass that
 * root: the renderer's only lever is `{armed, seconds}`.
 *
 * Trust boundary (业主任务书 §3): the renderer cannot send a command, an argv
 * token, a countdown of its own, or a platform override. `seconds` is bounded
 * to the `POWER_OFF_SECONDS` allowlist here (not in the service alone) so an
 * invalid value is refused at the IPC edge with a stable error instead of
 * travelling further.
 */
import { IPC_CHANNELS } from '@ytvdlt/shared';
import { validateM5Payload } from './m5-contracts.js';
import { POWER_OFF_SECONDS } from './power-off-service.js';
import type { PowerOffPort, PowerOffStatus } from './m5-channels.js';

/** Answer for a build that has no service wired (unit harness / non-win32). */
function unsupported(): PowerOffStatus {
  return {
    supported: false,
    armed: false,
    phase: 'idle',
    secondsLeft: 0,
    reason: 'unavailable',
    failedTasks: 0,
  };
}

export function createPowerOffHandlers(deps: { readonly powerOff?: PowerOffPort }) {
  const handlers = new Map<string, (payload: unknown) => Promise<unknown>>();

  handlers.set(IPC_CHANNELS.POWER_OFF_STATUS, async (payload) => {
    validateM5Payload(IPC_CHANNELS.POWER_OFF_STATUS, payload);
    return deps.powerOff === undefined ? unsupported() : deps.powerOff.status();
  });

  handlers.set(IPC_CHANNELS.POWER_OFF_ARM, async (payload) => {
    const record = validateM5Payload(IPC_CHANNELS.POWER_OFF_ARM, payload);
    const armed = record['armed'];
    if (typeof armed !== 'boolean') throw new Error('[m5-ipc] power-off armed must be a boolean');
    if (deps.powerOff === undefined || deps.powerOff.status().supported !== true) {
      return unsupported();
    }
    if (!armed) return deps.powerOff.disarm();
    const seconds = record['seconds'];
    if (seconds !== undefined) {
      // Number.isInteger first: `indexOf(NaN)` / string coercion must not be
      // the thing that decides whether this reaches `shutdown /t`.
      if (typeof seconds !== 'number' || !Number.isInteger(seconds)
        || POWER_OFF_SECONDS.indexOf(seconds) === -1) {
        throw new Error('[m5-ipc] power-off countdown must be an allowed number of seconds');
      }
    }
    return deps.powerOff.arm(seconds as number | undefined);
  });

  return handlers;
}
