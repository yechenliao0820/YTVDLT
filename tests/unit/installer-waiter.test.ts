/**
 * D-291 / D-355 · installer waiter handshake + script contract.
 *
 * `spawn` succeeding only proves a PowerShell PROCESS started. The waiter must
 * PROVE the script is running (ACK file) before the app quits; otherwise the
 * install is silently lost. D-355 tightens the script: wait for the main PID
 * AND exact-path child processes, launch only the staged installer, log the
 * outcome, and never fall back to image-name kills.
 */
import { describe, it, expect } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  scheduleInstallerAfterExit, type WaiterChild,
} from '../../apps/desktop/src/main/installer-waiter.js';
import {
  buildExactProcessProbeScript, buildWaiterScript, waiterEnv,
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
    expect(script).toContain('Where-Object { $_.Path -and ($_.Path -ieq $target) }');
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
      '-NoProfile', '-NonInteractive', '-Command', probe,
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
    // A stand-in app that exits only after 1.2 s and leaves a marker.
    const dummy = spawn(process.execPath, [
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
        // Point at a non-existent app exe: only the main PID wait applies, so
        // the test does not depend on any real YTVDLT process being present.
        appExePath: join(dir, 'YTVDLT.exe'),
        launchLogPath: logPath,
        waitTimeoutMs: 15_000,
      });
      expect(scheduled).toBe(true);
      const started = Date.now();
      while (!existsSync(launchedFile) && Date.now() - started < 15_000) {
        await new Promise((resolve) => { setTimeout(resolve, 100); });
      }
      expect(existsSync(launchedFile)).toBe(true);
      expect(readFileSync(launchedFile, 'utf8')).toContain('after-exit --updated');
      const log = readFileSync(logPath, 'utf8');
      expect(log).toContain('launched:');
      expect(log).toContain(installer);
    } finally {
      try { dummy.kill(); } catch { /* already exited */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }, 30_000);
});
