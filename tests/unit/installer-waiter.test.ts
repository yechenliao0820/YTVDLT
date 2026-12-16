/**
 * D-291 / D-355 / D-356 · installer waiter handshake + script contract.
 *
 * `spawn` succeeding only proves a PowerShell PROCESS started. The waiter must
 * PROVE the script is running (ACK file) before the app quits; otherwise the
 * install is silently lost. D-355 tightens the script: wait for the main PID
 * AND exact-path child processes, launch only the staged installer, log the
 * outcome, and never fall back to image-name kills.
 *
 * D-356 moves process identity to `Get-CimInstance Win32_Process` +
 * `ExecutablePath` (the NSIS predicate) and makes a FAILED query a third state
 * that is never treated as "no process". The real-Windows cases below run the
 * shipped script against real processes: a same-path child that outlives the
 * main process, an instance in another directory, a broken CIM query, a
 * recycled PID, and a 32-bit PowerShell host.
 */
import { describe, it, expect } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { stat, unlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  scheduleInstallerAfterExit, type WaiterChild,
} from '../../apps/desktop/src/main/installer-waiter.js';
import {
  buildExactProcessProbeScript, buildProcessIdentityProbeScript,
  buildStopConfirmedProcessScript, buildWaiterScript, waiterEnv,
} from '../../apps/desktop/src/main/installer-waiter-script.js';

class FakeChild implements WaiterChild {
  readonly pid = 4242;
  unrefCalls = 0;
  private handlers = new Map<string, (() => void)[]>();

  once(event: 'error' | 'exit', listener: () => void): void {
    const list = this.handlers.get(event) ?? [];
    list.push(listener);
    this.handlers.set(event, list);
  }

  unref(): void { this.unrefCalls += 1; }

  emit(event: 'error' | 'exit'): void {
    for (const handler of this.handlers.get(event) ?? []) handler();
  }
}

function waiterFixture(options: {
  readonly ackAfterMs?: number | null;
  readonly spawnThrows?: boolean;
}) {
  const child = new FakeChild();
  const killed: number[] = [];
  const removed: string[] = [];
  const armed: string[] = [];
  const scripts: Array<{ path: string; text: string }> = [];
  const spawned: Array<{
    command: string; args: readonly string[]; env: Record<string, string | undefined>;
  }> = [];
  const ackAt = options.ackAfterMs === undefined ? 0 : options.ackAfterMs;
  const startedAt = Date.now();
  const installerPath = 'C:/Temp/YTVDLT-update/abc/YTVDLT Setup 0.3.4.exe';
  const scheduled = scheduleInstallerAfterExit(installerPath, {
    pid: 777,
    spawn: (command, args, spawnOptions) => {
      spawned.push({
        command, args, env: (spawnOptions.env ?? {}) as Record<string, string | undefined>,
      });
      if (options.spawnThrows === true) throw new Error('EPERM');
      return child;
    },
    statIsFile: async () => {
      if (ackAt === null) return false;
      return Date.now() - startedAt >= ackAt;
    },
    remove: async (path) => { removed.push(path); },
    writeScript: async (path, text) => { scripts.push({ path, text }); },
    writeText: async (path) => { armed.push(path); },
    ackTimeoutMs: 60,
    pollMs: 5,
    killTree: (pid) => { killed.push(pid); },
  }, {
    appExePath: 'C:/Program Files/YTVDLT/YTVDLT.exe',
    launchLogPath: 'C:/AppData/YTVDLT/updates/installer-launch.log',
    waitTimeoutMs: 12345,
  });
  return { scheduled, child, killed, removed, spawned, armed, scripts, installerPath };
}

describe('D-291 · installer waiter ACK handshake', () => {
  it('resolves true only after the ACK file exists, then arms GO and removes ACK/script', async () => {
    const f = waiterFixture({ ackAfterMs: 10 });
    await expect(f.scheduled).resolves.toBe(true);
    expect(f.child.unrefCalls).toBe(1);
    expect(f.removed).toHaveLength(2);
    expect(f.removed[0]).toContain('installer-launch.');
    expect(f.removed[0]?.endsWith('.ack')).toBe(true);
    expect(f.removed[1]?.endsWith('.ps1')).toBe(true);
    expect(f.armed).toEqual([`${f.removed[0]}.go`]);
    expect(f.killed).toEqual([]);
  });

  it('no ACK within the window: resolves false, never arms GO, kills the launcher', async () => {
    const f = waiterFixture({ ackAfterMs: null });
    await expect(f.scheduled).resolves.toBe(false);
    // Without GO the waiter cannot stop processes or launch anything.
    expect(f.armed).toEqual([]);
    expect(f.killed).toEqual([4242]);
    expect(f.child.unrefCalls).toBe(0);
  });

  it('a spawn throw is reported as "not scheduled" (caller fails safely)', async () => {
    const f = waiterFixture({ spawnThrows: true });
    await expect(f.scheduled).resolves.toBe(false);
    expect(f.killed).toEqual([]);
    expect(f.armed).toEqual([]);
  });

  it('a child that exits before the ACK is still a failure (ACK is the only proof)', async () => {
    const f = waiterFixture({ ackAfterMs: null });
    setTimeout(() => f.child.emit('exit'), 5);
    await expect(f.scheduled).resolves.toBe(false);
    expect(f.armed).toEqual([]);
  });

  it('a child error before the ACK is a failure', async () => {
    const f = waiterFixture({ ackAfterMs: null });
    setTimeout(() => f.child.emit('error'), 5);
    await expect(f.scheduled).resolves.toBe(false);
  });
});

describe('D-355 · waiter script and context', () => {
  it('passes installer / ACK / GO / log / app paths through the ENVIRONMENT only', async () => {
    const f = waiterFixture({ ackAfterMs: 10 });
    await f.scheduled;
    expect(f.spawned).toHaveLength(1);
    const call = f.spawned[0];
    expect(call?.command).toBe('cmd.exe');
    expect(call?.env['YTVDLT_INSTALLER']).toBe(f.installerPath);
    expect(call?.env['YTVDLT_APP_EXE']).toBe('C:/Program Files/YTVDLT/YTVDLT.exe');
    expect(call?.env['YTVDLT_LAUNCH_LOG']).toBe('C:/AppData/YTVDLT/updates/installer-launch.log');
    expect(call?.env['YTVDLT_LAUNCH_ACK']).toMatch(/installer-launch\.777\.ack$/);
    expect(call?.env['YTVDLT_LAUNCH_GO']).toMatch(/installer-launch\.777\.ack\.go$/);
    // Control files live in the persistent log directory, not the staging dir.
    const ackPath = join('C:/AppData/YTVDLT/updates', 'installer-launch.777.ack');
    const scriptPath = join('C:/AppData/YTVDLT/updates', 'installer-launch.777.ps1');
    expect(call?.env['YTVDLT_LAUNCH_ACK']).toBe(ackPath);
    expect(f.scripts).toHaveLength(1);
    expect(f.scripts[0]?.path).toBe(scriptPath);
    // The launcher carries only cmd's `start /B` + a quoted script path; no
    // installer/app path is interpolated.
    const launcher = call?.args[call.args.length - 1] ?? '';
    expect(launcher).toContain('start "" /B powershell.exe');
    expect(launcher).toContain(`-File "${scriptPath}"`);
    expect(launcher).not.toContain(f.installerPath);
    expect(launcher).not.toContain('C:/Program Files/YTVDLT/YTVDLT.exe');
    const script = f.scripts[0]?.text ?? '';
    expect(script).toContain('AddMilliseconds(12345)');
    expect(script).toContain('$env:YTVDLT_LAUNCH_GO');
    expect(script).not.toContain(f.installerPath);
  });

  it('waits for main PID + exact-path processes before starting the STAGED installer', () => {
    const script = buildWaiterScript(4321, { waitTimeoutMs: 23456 });
    expect(script).toContain('$mainPid = 4321');
    expect(script).toContain('$deadline = (Get-Date).AddMilliseconds(23456)');
    expect(script).toContain("Start-Process -FilePath $env:YTVDLT_INSTALLER -ArgumentList '--updated'");
    expect(script.indexOf('Start-Process')).toBeGreaterThan(script.indexOf('while ($true)'));
    expect(script.indexOf('Start-Process')).toBeGreaterThan(script.indexOf('wait timeout'));
    // ACK is the first statement so scheduling is only "confirmed" when the
    // script is really running.
    expect(script.indexOf('Set-Content -LiteralPath $env:YTVDLT_LAUNCH_ACK'))
      .toBeLessThan(script.indexOf('while ($true)'));
    // D-355 arming: without GO the waiter neither stops processes nor launches.
    expect(script).toContain('not armed: aborting without touching the app');
    expect(script).toContain('not armed: wait timeout, leaving app running');
    expect(script).toContain('not armed: aborting before launch');
    expect(script.indexOf('Test-Armed')).toBeLessThan(script.indexOf('Stop-Process'));
    expect(script).not.toContain('taskkill');
    expect(script).not.toContain('/IM');
    expect(script).toContain('Stop-Process -Id $procId -Force');
    expect(script).toContain('exit 3');
    expect(script).toContain("' launched: '");
    expect(script).toContain("' launch failed: '");
    expect(script).toContain('Test-Path -LiteralPath $env:YTVDLT_INSTALLER');
  });

  it('D-356: identity is the CIM ExecutablePath of this install, never an image name', () => {
    const script = buildWaiterScript(4321);
    expect(script).toContain('Get-CimInstance Win32_Process');
    expect(script).toContain('$path = $proc.ExecutablePath');
    expect(script).toContain('$norm = Normalize-ExePath $path');
    expect(script).toContain('if ($norm -ieq $target)');
    // The three states must stay distinguishable: a failed query may never be
    // read as "no target process".
    expect(script).toContain("status = 'found'");
    expect(script).toContain("status = 'none'");
    expect(script).toContain("status = 'failed'");
    expect(script).toContain('exit 7');
    // The old mechanism is gone, and no image-name / prefix fallback came back
    // (`StartsWith` survives only inside the long-path-prefix stripper).
    expect(script).not.toContain('Get-Process');
    expect(script).not.toContain('StartsWith($target');
    expect(script).not.toContain('-like');
    // PID → path is re-read immediately before anything is stopped.
    expect(script).toContain('Get-CimInstance Win32_Process -Filter "ProcessId = $procId"');
    expect(script).toContain('kill skipped: pid');
  });

  it('waiterEnv exports the five expected path variables', () => {
    expect(waiterEnv('C:/t/s.exe', 'C:/t/a.ack', 'C:/l/log.txt', 'C:/i/app.exe')).toEqual({
      YTVDLT_INSTALLER: 'C:/t/s.exe',
      YTVDLT_LAUNCH_ACK: 'C:/t/a.ack',
      YTVDLT_LAUNCH_GO: 'C:/t/a.ack.go',
      YTVDLT_LAUNCH_LOG: 'C:/l/log.txt',
      YTVDLT_APP_EXE: 'C:/i/app.exe',
    });
  });

  it('real Windows probe: exact executable path matches, a different path does not', () => {
    if (process.platform !== 'win32') return;
    const probe = buildExactProcessProbeScript();
    const run = (target: string): number | null => spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', probe,
    ], {
      env: { ...process.env, YTVDLT_TARGET_EXE: target },
      encoding: 'utf8', timeout: 15_000, windowsHide: true,
    }).status;
    // The running test runner itself is a real process at `process.execPath`.
    expect(run(process.execPath)).toBe(0);
    expect(run(join('C:\\', '__ytvdlt_no_such_dir__', 'YTVDLT.exe'))).toBe(1);
  });

  it('real Windows waiter: ACKs, waits for the target PID, then launches with --updated', async () => {
    if (process.platform !== 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-waiter-real-'));
    const exitMarker = join(dir, 'exit-marker.txt');
    const launchedFile = join(dir, 'launched.txt');
    const installer = join(dir, 'fake-installer.cmd');
    writeFileSync(installer, [
      '@echo off',
      `if exist "${exitMarker}" (echo after-exit %* > "${launchedFile}") else (echo before-exit %* > "${launchedFile}")`,
      'exit /b 0',
      '',
    ].join('\r\n'));
    // A stand-in app that exits only after 1.2 s and leaves a marker. It runs
    // from a real copy at the app exe path, so BOTH the recorded main PID and
    // the exact ExecutablePath identify it as this installation.
    const exe = exeCopy(dir);
    const dummy = spawn(exe, [
      '-e', "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], 'x'), 1200)",
      exitMarker,
    ], { stdio: 'ignore', windowsHide: true });
    await new Promise<void>((resolve) => { dummy.once('spawn', () => resolve()); });
    try {
      const logPath = join(dir, 'installer-launch.log');
      const scheduled = await scheduleInstallerAfterExit(installer, {
        pid: dummy.pid ?? 0,
        spawn: (command, args, options) => spawn(command, [...args], options),
        statIsFile: async (path) => (await stat(path)).isFile(),
        remove: async (path) => { await unlink(path); },
        ackTimeoutMs: 15_000,
        pollMs: 50,
      }, {
        // Main PID is alive while the target exe runs: the waiter must wait
        // until it exits. Same-path children use their own D-356 cases below.
        appExePath: exe,
        launchLogPath: logPath,
        waitTimeoutMs: 15_000,
        armGraceMs: 20_000,
      });
      expect(scheduled).toBe(true);
      const started = Date.now();
      while (!existsSync(launchedFile) && Date.now() - started < 15_000) {
        await new Promise((resolve) => { setTimeout(resolve, 100); });
      }
      expect(existsSync(launchedFile)).toBe(true);
      expect(await waitForText(launchedFile, 'after-exit --updated', 15_000)).toBe(true);
      const log = readText(logPath);
      expect(log).toContain('launched:');
      expect(log).toContain(installer);
    } finally {
      try { dummy.kill(); } catch { /* already exited */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 30_000);
});

// ---------------------------------------------------------------------------
// D-356 · real Windows cases. Every process below is a REAL process started
// from a REAL copy of the test runner's exe (hard link when possible), so the
// CIM `ExecutablePath` the waiter reads is the one Windows actually recorded.
// ---------------------------------------------------------------------------

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** A real `YTVDLT.exe` in `dir` (hard link to the runner's node.exe). */
function exeCopy(dir: string, name = 'YTVDLT.exe'): string {
  const target = join(dir, name);
  if (!existsSync(target)) {
    try { linkSync(process.execPath, target); } catch { copyFileSync(process.execPath, target); }
  }
  return target;
}

interface Sleeper {
  readonly pid: number;
  readonly child: ChildProcess;
  isAlive(): boolean;
  /** Diagnostic for a fixture that died before it was supposed to. */
  exitInfo(): string;
}

function spawnNode(exe: string, code: string, arg?: string): Sleeper {
  const child = spawn(exe, arg === undefined ? ['-e', code] : ['-e', code, arg], {
    stdio: 'ignore', windowsHide: true,
  });
  let exited = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  child.once('exit', (code, signal) => {
    exited = true;
    exitCode = code;
    exitSignal = signal;
  });
  return {
    pid: child.pid ?? 0,
    child,
    isAlive: () => !exited,
    exitInfo: () => `code=${String(exitCode)} signal=${String(exitSignal)}`,
  };
}

/** Stand-in installer that records whether the marker already existed. */
function fakeInstaller(dir: string, launchedFile: string, marker: string): string {
  const installer = join(dir, 'fake-installer.cmd');
  writeFileSync(installer, [
    '@echo off',
    `if exist "${marker}" (echo after-exit %* > "${launchedFile}") else (echo before-exit %* > "${launchedFile}")`,
    'exit /b 0',
    '',
  ].join('\r\n'));
  return installer;
}

/** The waiter appends to its log while the test reads it; a transient share
 *  violation (EBUSY) must not fail the assertion — retry via the polling loop. */
function readText(path: string): string {
  try { return readFileSync(path, 'utf8'); } catch { return ''; }
}

/** `cmd.exe` may have created the file before it flushed the redirected
 *  output; poll for the CONTENT, not merely for existence. */
async function waitForText(path: string, needle: string, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (readText(path).includes(needle)) return true;
    await sleep(100);
  }
  return readText(path).includes(needle);
}

async function waitForFile(path: string, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (!existsSync(path)) {
    if (Date.now() - started >= timeoutMs) return false;
    await sleep(100);
  }
  return true;
}

/** The ids the waiter reported as stopped, parsed from its own log line. */
function stoppedIdsOf(log: string): string[] {
  const line = log.split(/\r?\n/).find((entry) => entry.includes('wait timeout: stopped residual processes'));
  if (line === undefined) return [];
  const ids = line.slice(line.indexOf('processes:') + 'processes:'.length).trim();
  return ids === '' ? [] : ids.split(',').map((id) => id.trim());
}

/** A module directory whose `CimCmdlets` makes every CIM query fail for real. */
function brokenCimModuleDir(dir: string): string {
  const modDir = join(dir, 'modules');
  mkdirSync(join(modDir, 'CimCmdlets'), { recursive: true });
  writeFileSync(
    join(modDir, 'CimCmdlets', 'CimCmdlets.psm1'),
    'function Get-CimInstance { throw "simulated WMI outage" }\r\nExport-ModuleMember -Function Get-CimInstance\r\n',
    'utf8',
  );
  return modDir;
}

/**
 * The module path that makes CIM fail while every other cmdlet keeps working.
 * The stub directory is PREPENDED to the ambient `PSModulePath` so the real
 * modules (wherever this machine keeps them) stay reachable, while the stub
 * `CimCmdlets` is always the first one PowerShell finds. Every case variant
 * of the variable is removed first: on Windows a spawn env block may carry
 * both `PSModulePath` and `PSMODULEPATH`, and the ambient one would silently
 * win.
 */
function withBrokenCim(
  base: Record<string, string | undefined>,
  modDir: string,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base };
  let ambient = '';
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'psmodulepath') {
      if (ambient === '') ambient = env[key] ?? '';
      delete env[key];
    }
  }
  const rest = ambient
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  // PowerShell only auto-appends the per-user module directory when
  // PSModulePath is NOT inherited; once we set the variable we must name it
  // ourselves or a machine that keeps its modules there loses every cmdlet.
  const userModules = join(homedir(), 'Documents', 'WindowsPowerShell', 'Modules');
  env.PSModulePath = [modDir, ...rest, userModules].join(';');
  return env;
}

function runScriptFile(
  dir: string,
  name: string,
  script: string,
  env: Record<string, string>,
  timeoutMs = 30_000,
): ReturnType<typeof spawnSync> {
  const file = join(dir, name);
  writeFileSync(file, `\uFEFF${script}`, 'utf8');
  return spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file,
  ], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
  });
}

describe('D-356 · real Windows process identity', () => {
  it('main process exits, a same-path child does not: the installer waits for the child', async () => {
    if (process.platform !== 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-waiter-child-'));
    const exe = exeCopy(dir);
    const gate = join(dir, 'child-gate.txt');
    const childExit = `${gate}.exit`;
    const launchedFile = join(dir, 'launched.txt');
    const installer = fakeInstaller(dir, launchedFile, childExit);
    const main = spawnNode(exe, 'setTimeout(() => {}, 300)');
    // The child stays alive (on this machine's real clock, not a 4 s guess)
    // until the test writes `gate`: under a loaded CI run the waiter's ACK can
    // take longer than any fixed sleep, which used to let a fixed timer expire
    // before the "child is still alive" assertion.
    const child = spawnNode(
      exe,
      "const fs=require('node:fs');const t=setInterval(()=>{if(fs.existsSync(process.argv[1])){clearInterval(t);fs.writeFileSync(process.argv[1]+'.exit','x');process.exit(0);}},50)",
      gate,
    );
    try {
      const logPath = join(dir, 'installer-launch.log');
      const scheduled = await scheduleInstallerAfterExit(installer, {
        pid: main.pid,
        spawn: (command, args, options) => spawn(command, [...args], options),
        statIsFile: async (path) => (await stat(path)).isFile(),
        remove: async (path) => { await unlink(path); },
        ackTimeoutMs: 20_000,
        pollMs: 50,
      }, { appExePath: exe, launchLogPath: logPath, waitTimeoutMs: 25_000, armGraceMs: 20_000 });
      expect(scheduled).toBe(true);

      // Main is gone, the same-path child is not: nothing may be launched.
      await sleep(1500);
      expect(main.isAlive()).toBe(false);
      expect(child.isAlive(), `child died early (${child.exitInfo()})`).toBe(true);
      expect(existsSync(launchedFile)).toBe(false);

      writeFileSync(gate, 'release', 'utf8');
      expect(await waitForText(launchedFile, 'after-exit --updated', 25_000)).toBe(true);
      expect(child.isAlive()).toBe(false);
      expect(readText(logPath)).toContain('launched:');
    } finally {
      try { main.child.kill(); } catch { /* ignore */ }
      try { child.child.kill(); } catch { /* ignore */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 60_000);

  it('an instance in another directory is neither waited for nor stopped', async () => {
    if (process.platform !== 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'ytvdlt-waiter-other-'));
    const dirA = join(root, 'a');
    const dirB = join(root, 'b');
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    const exeA = exeCopy(dirA);
    const exeB = exeCopy(dirB);
    const exitMarker = join(root, 'main-exit.txt');
    const launchedFile = join(root, 'launched.txt');
    const installer = fakeInstaller(root, launchedFile, exitMarker);
    const main = spawnNode(
      exeA,
      "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], 'x'), 500)",
      exitMarker,
    );
    const other = spawnNode(exeB, 'setTimeout(() => {}, 40000)');
    try {
      const logPath = join(root, 'installer-launch.log');
      const scheduled = await scheduleInstallerAfterExit(installer, {
        pid: main.pid,
        spawn: (command, args, options) => spawn(command, [...args], options),
        statIsFile: async (path) => (await stat(path)).isFile(),
        remove: async (path) => { await unlink(path); },
        ackTimeoutMs: 20_000,
        pollMs: 50,
      }, { appExePath: exeA, launchLogPath: logPath, waitTimeoutMs: 25_000, armGraceMs: 20_000 });
      expect(scheduled).toBe(true);
      expect(await waitForText(launchedFile, 'after-exit --updated', 25_000)).toBe(true);
      // The other directory's instance was never part of this installation.
      expect(other.isAlive()).toBe(true);
      const log = readText(logPath);
      expect(log).toContain('launched:');
      expect(log).not.toContain('wait timeout');
    } finally {
      try { main.child.kill(); } catch { /* ignore */ }
      try { other.child.kill(); } catch { /* ignore */ }
      try { rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 60_000);

  it('the wait-timeout kill touches only this install path', async () => {
    if (process.platform !== 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'ytvdlt-waiter-timeout-'));
    const dirA = join(root, 'a');
    const dirB = join(root, 'b');
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    const exeA = exeCopy(dirA);
    const exeB = exeCopy(dirB);
    const launchedFile = join(root, 'launched.txt');
    const installer = fakeInstaller(root, launchedFile, join(root, 'never-written.txt'));
    const main = spawnNode(exeA, 'setTimeout(() => {}, 40000)');
    const other = spawnNode(exeB, 'setTimeout(() => {}, 40000)');
    try {
      const logPath = join(root, 'installer-launch.log');
      const scheduled = await scheduleInstallerAfterExit(installer, {
        pid: main.pid,
        spawn: (command, args, options) => spawn(command, [...args], options),
        statIsFile: async (path) => (await stat(path)).isFile(),
        remove: async (path) => { await unlink(path); },
        ackTimeoutMs: 20_000,
        pollMs: 50,
      }, { appExePath: exeA, launchLogPath: logPath, waitTimeoutMs: 2500, armGraceMs: 20_000 });
      expect(scheduled).toBe(true);
      expect(await waitForFile(launchedFile, 25_000)).toBe(true);
      expect(main.isAlive()).toBe(false);
      expect(other.isAlive()).toBe(true);
      const log = readText(logPath);
      expect(log).toContain('wait timeout: stopped residual processes');
      expect(stoppedIdsOf(log)).toEqual([String(main.pid)]);
    } finally {
      try { main.child.kill(); } catch { /* ignore */ }
      try { other.child.kill(); } catch { /* ignore */ }
      try { rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 60_000);

  it('a failed CIM query is never read as "no target process"', async () => {
    if (process.platform !== 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-waiter-cimfail-'));
    const exe = exeCopy(dir);
    const modDir = brokenCimModuleDir(dir);
    const launchedFile = join(dir, 'launched.txt');
    const installer = fakeInstaller(dir, launchedFile, join(dir, 'never-written.txt'));
    const main = spawnNode(exe, 'setTimeout(() => {}, 40000)');
    try {
      const logPath = join(dir, 'installer-launch.log');
      // Prove the fault first: with this module path the identity query can no
      // longer answer (exit 2), which is the state the waiter must respect.
      const broken = spawnSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', buildProcessIdentityProbeScript(),
      ], {
        env: { ...withBrokenCim(process.env, modDir), YTVDLT_APP_EXE: exe },
        encoding: 'utf8', timeout: 20_000, windowsHide: true,
      });
      expect(broken.status).toBe(2);

      const scheduled = await scheduleInstallerAfterExit(installer, {
        pid: main.pid,
        spawn: (command, args, options) => spawn(command, [...args], {
          ...options,
          env: withBrokenCim(options.env as Record<string, string | undefined>, modDir),
        }),
        statIsFile: async (path) => (await stat(path)).isFile(),
        remove: async (path) => { await unlink(path); },
        ackTimeoutMs: 20_000,
        pollMs: 50,
      }, { appExePath: exe, launchLogPath: logPath, waitTimeoutMs: 25_000, armGraceMs: 20_000 });
      expect(scheduled).toBe(true);

      // The waiter must give up without launching and without killing.
      expect(await waitForFile(logPath, 20_000)).toBe(true);
      const started = Date.now();
      while (!readText(logPath).includes('probe failed') && Date.now() - started < 20_000) {
        await sleep(100);
      }
      expect(readText(logPath)).toContain('probe failed');
      await sleep(2000);
      expect(existsSync(launchedFile)).toBe(false);
      expect(main.isAlive()).toBe(true);
      expect(readText(logPath)).not.toContain('launched:');
    } finally {
      try { main.child.kill(); } catch { /* ignore */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 60_000);

  it('the recorded main PID is re-verified by path before anything is stopped', async () => {
    if (process.platform !== 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'ytvdlt-waiter-pidreuse-'));
    const dirA = join(root, 'a');
    const dirB = join(root, 'b');
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    const exeA = exeCopy(dirA);
    const exeB = exeCopy(dirB);
    const launchedFile = join(root, 'launched.txt');
    const installer = fakeInstaller(root, launchedFile, join(root, 'never-written.txt'));
    const mine = spawnNode(exeA, 'setTimeout(() => {}, 40000)');
    const foreign = spawnNode(exeB, 'setTimeout(() => {}, 40000)');
    try {
      const logPath = join(root, 'installer-launch.log');
      const scheduled = await scheduleInstallerAfterExit(installer, {
        // The id the app recorded now belongs to a DIFFERENT program — the
        // exact shape of PID reuse.
        pid: foreign.pid,
        spawn: (command, args, options) => spawn(command, [...args], options),
        statIsFile: async (path) => (await stat(path)).isFile(),
        remove: async (path) => { await unlink(path); },
        ackTimeoutMs: 20_000,
        pollMs: 50,
      }, { appExePath: exeA, launchLogPath: logPath, waitTimeoutMs: 2500, armGraceMs: 20_000 });
      expect(scheduled).toBe(true);
      expect(await waitForFile(launchedFile, 25_000)).toBe(true);
      expect(mine.isAlive()).toBe(false);
      expect(foreign.isAlive()).toBe(true);
      const log = readText(logPath);
      expect(log).toContain('wait timeout: stopped residual processes');
      expect(stoppedIdsOf(log)).toEqual([String(mine.pid)]);
    } finally {
      try { mine.child.kill(); } catch { /* ignore */ }
      try { foreign.child.kill(); } catch { /* ignore */ }
      try { rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 60_000);

  it('Stop-ConfirmedProcess refuses a PID whose path is not this install', async () => {
    if (process.platform !== 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'ytvdlt-stop-confirmed-'));
    const dirA = join(root, 'a');
    const dirB = join(root, 'b');
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    const exeA = exeCopy(dirA);
    const exeB = exeCopy(dirB);
    const logPath = join(root, 'stop.log');
    const mine = spawnNode(exeA, 'setTimeout(() => {}, 40000)');
    const foreign = spawnNode(exeB, 'setTimeout(() => {}, 40000)');
    const script = buildStopConfirmedProcessScript();
    try {
      // A recycled / foreign PID must survive.
      runScriptFile(root, 'stop-foreign.ps1', script, {
        YTVDLT_KILL_PID: String(foreign.pid),
        YTVDLT_APP_EXE: exeA,
        YTVDLT_LAUNCH_LOG: logPath,
      });
      expect(foreign.isAlive()).toBe(true);
      expect(readText(logPath)).toContain('kill skipped: pid');

      // A confirmed instance of this install path is stopped.
      runScriptFile(root, 'stop-mine.ps1', script, {
        YTVDLT_KILL_PID: String(mine.pid),
        YTVDLT_APP_EXE: exeA,
        YTVDLT_LAUNCH_LOG: logPath,
      });
      const started = Date.now();
      while (mine.isAlive() && Date.now() - started < 10_000) {
        await sleep(100);
      }
      expect(mine.isAlive()).toBe(false);
      expect(foreign.isAlive()).toBe(true);
    } finally {
      try { mine.child.kill(); } catch { /* ignore */ }
      try { foreign.child.kill(); } catch { /* ignore */ }
      try { rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 60_000);

  it('a 32-bit PowerShell reads the full path through CIM', () => {
    if (process.platform !== 'win32') return;
    const ps32 = join('C:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(existsSync(ps32)).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-waiter-32bit-'));
    const exe = exeCopy(dir);
    const proc = spawnNode(exe, 'setTimeout(() => {}, 40000)');
    try {
      const probe = buildExactProcessProbeScript();
      const run = (target: string): number | null => spawnSync(ps32, [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', probe,
      ], {
        env: { ...process.env, YTVDLT_TARGET_EXE: target },
        encoding: 'utf8', timeout: 20_000, windowsHide: true,
      }).status;
      // A 64-bit process is fully visible to the 32-bit host through CIM.
      expect(run(exe)).toBe(0);
      expect(run(exe.toUpperCase())).toBe(0);
      expect(run(join(dir, 'not-here', 'YTVDLT.exe'))).toBe(1);
      // The identity block agrees, including "cannot confirm".
      const identity = buildProcessIdentityProbeScript();
      const identityRun = (target: string): number | null => spawnSync(ps32, [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', identity,
      ], {
        env: { ...process.env, YTVDLT_APP_EXE: target },
        encoding: 'utf8', timeout: 20_000, windowsHide: true,
      }).status;
      expect(identityRun(exe)).toBe(0);
      // Normalization: long-path prefix and forward slashes are the same path.
      expect(identityRun(`\\\\?\\${exe}`)).toBe(0);
      expect(identityRun(exe.replace(/\\/g, '/'))).toBe(0);
      expect(identityRun(join(dir, 'not-here', 'YTVDLT.exe'))).toBe(1);
      expect(identityRun('')).toBe(2);
    } finally {
      try { proc.child.kill(); } catch { /* ignore */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 60_000);

  it('without GO the waiter neither stops processes nor launches the installer', async () => {
    if (process.platform !== 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-waiter-nogo-'));
    const exe = exeCopy(dir);
    const launchedFile = join(dir, 'launched.txt');
    const installer = fakeInstaller(dir, launchedFile, join(dir, 'never-written.txt'));
    const logPath = join(dir, 'installer-launch.log');
    const proc = spawnNode(exe, 'setTimeout(() => {}, 40000)');
    try {
      const result = runScriptFile(dir, 'waiter.ps1', buildWaiterScript(proc.pid, { waitTimeoutMs: 20_000 }), {
        YTVDLT_INSTALLER: installer,
        YTVDLT_LAUNCH_ACK: join(dir, 'ack'),
        YTVDLT_LAUNCH_GO: join(dir, 'ack.go'),
        YTVDLT_LAUNCH_LOG: logPath,
        YTVDLT_APP_EXE: exe,
      }, 30_000);
      expect(result.status).toBe(6);
      expect(proc.isAlive()).toBe(true);
      expect(existsSync(launchedFile)).toBe(false);
      expect(readText(logPath)).toContain('not armed');
    } finally {
      try { proc.child.kill(); } catch { /* ignore */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 60_000);

  it('a missing installer is reported as a launch failure, never as success', async () => {
    if (process.platform !== 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'ytvdlt-waiter-nolaunch-'));
    const exe = exeCopy(dir);
    const logPath = join(dir, 'installer-launch.log');
    const goPath = join(dir, 'ack.go');
    writeFileSync(goPath, 'go', 'utf8');
    try {
      runScriptFile(dir, 'waiter.ps1', buildWaiterScript(999999, { waitTimeoutMs: 2000 }), {
        YTVDLT_INSTALLER: join(dir, 'does-not-exist.exe'),
        YTVDLT_LAUNCH_ACK: join(dir, 'ack'),
        YTVDLT_LAUNCH_GO: goPath,
        YTVDLT_LAUNCH_LOG: logPath,
        YTVDLT_APP_EXE: exe,
      }, 30_000);
      const log = readText(logPath);
      expect(log).toContain('launch failed: missing installer');
      expect(log).not.toContain('launched:');
    } finally {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 60_000);
});
