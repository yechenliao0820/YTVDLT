/**
 * D-284 / D-289 / D-291 / D-355 / D-362 · schedule the verified, STAGED
 * installer to start AFTER this process (and its exact-path children) exit.
 * ACK -> arm GO only; script goes to a BOM'd .ps1 via `cmd /c start /B`
 * (`powershell detached:true` exits without running; EncodedCommand exceeds
 * cmd's 8191-char line). Launcher exit is NOT failure — only ACK is.
 * D-362: the deadline awaits an in-flight probe and then does a final look.
 */
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { stat as statFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  WAITER_ACK_TIMEOUT_MS, buildWaiterScript, waiterEnv, type WaiterLaunchContext,
} from './installer-waiter-script.js';
/** The narrow child surface this module needs (fakes stay trivial). */
export interface WaiterChild {
  readonly pid?: number | undefined;
  once(event: 'error' | 'exit', listener: () => void): void;
  unref(): void;
}
export interface InstallerWaiterDeps {
  readonly pid: number;
  readonly spawn: (command: string, args: readonly string[], options: SpawnOptions) => WaiterChild;
  readonly statIsFile: (path: string) => Promise<boolean>;
  readonly remove: (path: string) => Promise<void>;
  /** Writes the waiter `.ps1` (test seam; defaults to `fs.writeFile`) / GO file. */
  readonly writeScript?: (path: string, text: string) => Promise<void>;
  readonly writeText?: (path: string, text: string) => Promise<void>;
  readonly ackTimeoutMs?: number;
  readonly pollMs?: number;
  readonly killTree?: (pid: number) => void;
}
const DEFAULT_POLL_MS = 100;
const defaultWrite = (path: string, text: string): Promise<void> => writeFile(path, text, 'utf8');
// PS 5.1 reads BOM-less .ps1 as ANSI; the Chinese popup strings need UTF-8 BOM.
const defaultWriteScript = (path: string, text: string): Promise<void> =>
  writeFile(path, `\uFEFF${text}`, 'utf8');

function defaultKillTree(pid: number): void {
  try {
    // Targeted at the spawned launcher (never `taskkill /IM`).
    const killer = nodeSpawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true, stdio: 'ignore', detached: true,
    });
    killer.once('error', () => undefined);
    killer.unref();
  } catch { /* best effort */ }
}

export function scheduleInstallerAfterExit(
  installerPath: string,
  deps: InstallerWaiterDeps,
  context: WaiterLaunchContext = {},
): Promise<boolean> {
  const ackTimeoutMs = deps.ackTimeoutMs ?? WAITER_ACK_TIMEOUT_MS;
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const killTree = deps.killTree ?? defaultKillTree;
  const writeText = deps.writeText ?? defaultWrite;
  const writeScript = deps.writeScript ?? defaultWriteScript;
  const appExePath = context.appExePath ?? process.execPath;
  const launchLogPath = context.launchLogPath ?? join(dirname(installerPath), 'installer-launch.log');
  // Control files live next to the persistent launch log (updatesDir in
  // production), never inside the staging dir that cleanup must empty.
  const controlDir = dirname(launchLogPath);
  const ackPath = join(controlDir, `installer-launch.${deps.pid}.ack`);
  const goPath = `${ackPath}.go`;
  const scriptPath = join(controlDir, `installer-launch.${deps.pid}.ps1`);
  const script = buildWaiterScript(deps.pid, {
    ...(context.waitTimeoutMs === undefined ? {} : { waitTimeoutMs: context.waitTimeoutMs }),
    ...(context.armGraceMs === undefined ? {} : { armGraceMs: context.armGraceMs }),
  });
  const launcher = `start "" /B powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass`
    + ` -WindowStyle Hidden -File "${scriptPath}"`;
  const env = { ...process.env, ...waiterEnv(installerPath, ackPath, launchLogPath, appExePath, goPath) };
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let probe: Promise<void> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
    let child: WaiterChild | null = null;
    const removeControls = (): void => {
      void deps.remove(ackPath).catch(() => undefined);
      void deps.remove(scriptPath).catch(() => undefined);
    };
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      if (pollTimer !== null) clearInterval(pollTimer);
      if (deadlineTimer !== null) clearTimeout(deadlineTimer);
      resolve(ok);
    };
    // D-362: single-flight ACK probe. The deadline awaits any in-flight probe
    // then does one final look, so an ACK landing just before the deadline is
    // armed instead of being killed by the old same-tick deadline check.
    const probeAck = (): Promise<void> => {
      if (settled) return Promise.resolve();
      if (probe !== null) return probe;
      probe = deps.statIsFile(ackPath).then(async (isFile) => {
        if (!isFile || settled || child === null) return;
        try {
          await writeText(goPath, String(deps.pid)); // arm: waiter may now act
        } catch {
          finish(false);
          return;
        }
        child.unref();
        removeControls();
        finish(true);
      }).catch(() => undefined).finally(() => { probe = null; });
      return probe;
    };
    void writeScript(scriptPath, script).then(() => {
      try {
        child = deps.spawn('cmd.exe', ['/d', '/s', '/c', launcher], {
          detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, env,
        });
      } catch {
        removeControls();
        resolve(false);
        return;
      }
      child.once('error', () => { removeControls(); finish(false); });
      pollTimer = setInterval(() => { void probeAck(); }, pollMs);
      deadlineTimer = setTimeout(() => {
        void probeAck().then(() => (settled ? undefined : probeAck())).then(() => {
          if (settled || child === null) return;
          if (child.pid !== undefined) killTree(child.pid);
          removeControls();
          finish(false);
        });
      }, ackTimeoutMs);
      (pollTimer as unknown as { unref?: () => void }).unref?.();
      (deadlineTimer as unknown as { unref?: () => void }).unref?.();
    }).catch(() => resolve(false));
  });
}

/** Production wiring (kept here so electron-entry stays a thin composition root). */
export function realInstallerWaiter(
  installerPath: string,
  context: WaiterLaunchContext = {},
): Promise<boolean> {
  return scheduleInstallerAfterExit(installerPath, {
    pid: process.pid,
    spawn: (command, args, options) => nodeSpawn(command, [...args], options) as ChildProcess,
    statIsFile: async (path) => (await statFile(path)).isFile(),
    remove: async (path) => { await unlink(path); },
  }, context);
}
