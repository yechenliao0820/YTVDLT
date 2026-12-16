/**
 * D-284 / D-289 / D-291 / D-355 · schedule the verified, STAGED installer to
 * start AFTER this process (and its exact-path children) have exited.
 *
 * D-355: the installer is the external staging copy (never `<dataDir>/updates`);
 * the waiter waits for the main PID + exact-path children, stops only this
 * installation's processes on a bounded timeout, and arms (GO file) only after
 * the ACK file is observed. Measured spawn facts: `powershell.exe` with
 * `detached: true` exits 0 WITHOUT running (DETACHED_PROCESS); `-EncodedCommand`
 * exceeds cmd's 8191-char line. So the script goes to a BOM'd `.ps1` launched
 * via `cmd.exe /c start "" /B powershell -File ...`; launcher exit is NOT
 * failure — only ACK is. Without GO an un-ACKed waiter never acts.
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
  /** Writes the waiter `.ps1` (test seam; defaults to `fs.writeFile`). */
  readonly writeScript?: (path: string, text: string) => Promise<void>;
  /** Writes the GO file (arming) after ACK is observed. */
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
    let probing = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const cleanupControls = (): void => {
      void deps.remove(ackPath).catch(() => undefined);
      void deps.remove(scriptPath).catch(() => undefined);
    };
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearInterval(timer);
      resolve(ok);
    };
    void writeScript(scriptPath, script).then(() => {
      let child: WaiterChild;
      try {
        child = deps.spawn('cmd.exe', ['/d', '/s', '/c', launcher], {
          detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, env,
        });
      } catch {
        cleanupControls();
        resolve(false);
        return;
      }
      child.once('error', () => { cleanupControls(); finish(false); });
      const deadline = Date.now() + ackTimeoutMs;
      timer = setInterval(() => {
        if (probing) return;
        probing = true;
        void deps.statIsFile(ackPath).then(async (isFile) => {
          if (!isFile || settled) return;
          try {
            await writeText(goPath, String(deps.pid)); // arm: waiter may now act
          } catch {
            finish(false);
            return;
          }
          child.unref();
          void deps.remove(ackPath).catch(() => undefined);
          void deps.remove(scriptPath).catch(() => undefined);
          finish(true);
        }).catch(() => undefined).finally(() => { probing = false; });
        if (Date.now() >= deadline) {
          if (child.pid !== undefined) killTree(child.pid);
          cleanupControls();
          finish(false);
        }
      }, pollMs);
      (timer as unknown as { unref?: () => void }).unref?.();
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
