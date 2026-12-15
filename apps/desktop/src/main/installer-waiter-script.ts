/**
 * D-355 · PowerShell script + environment for the installer waiter.
 *
 * Why a separate module: the waiter must wait for the MAIN process AND every
 * Electron child process of THIS installation (all share the app exe path),
 * without ever touching `YTVDLT.exe` instances living in another directory.
 * The old script only polled the main PID and relied on the installer's own
 * guard for the rest; the guard (and the old uninstaller's path-prefix kill)
 * was exactly what broke updates.
 *
 * Paths travel through the ENVIRONMENT, never interpolated into the command.
 * The script is passed as `-EncodedCommand <base64 UTF-16LE>` (safe for cmd's
 * `start "" /B` launcher — no quotes/newlines/dollar signs on a command line).
 *
 * Arming (D-355): the waiter writes the ACK file first; only after the main
 * process observed that ACK does it write the GO file. Without GO the waiter
 * NEVER stops app processes and NEVER launches the installer — so a waiter
 * that started late, was blocked, or was never confirmed cannot act behind
 * the running app's back.
 *
 * The only interpolated value is the numeric PID.
 */

export const WAITER_WAIT_TIMEOUT_MS = 30_000;
export const WAITER_ACK_TIMEOUT_MS = 3_000;
export const WAITER_ARM_GRACE_MS = 5_000;

export interface WaiterLaunchContext {
  /** Full path of the installed app exe (`<installDir>\YTVDLT.exe`). */
  readonly appExePath?: string;
  /** Persistent log in `<dataDir>/updates` (survives staging cleanup). */
  readonly launchLogPath?: string;
  readonly waitTimeoutMs?: number;
}

/** Environment variables the waiter script reads (all paths via env). */
export function waiterEnv(
  installerPath: string,
  ackPath: string,
  launchLogPath: string,
  appExePath: string,
  goPath = `${ackPath}.go`,
): Record<string, string> {
  return {
    YTVDLT_INSTALLER: installerPath,
    YTVDLT_LAUNCH_ACK: ackPath,
    YTVDLT_LAUNCH_GO: goPath,
    YTVDLT_LAUNCH_LOG: launchLogPath,
    YTVDLT_APP_EXE: appExePath,
  };
}

/** PowerShell script (multi-line) for the waiter. */
export function buildWaiterScript(pid: number, options: { readonly waitTimeoutMs?: number } = {}): string {
  const waitMs = Math.max(1, Math.trunc(options.waitTimeoutMs ?? WAITER_WAIT_TIMEOUT_MS));
  const mainPid = Math.max(1, Math.trunc(pid));
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "try { Set-Content -LiteralPath $env:YTVDLT_LAUNCH_ACK -Value $PID -ErrorAction Stop } catch { }",
    `$deadline = (Get-Date).AddMilliseconds(${waitMs})`,
    `$armDeadline = (Get-Date).AddMilliseconds(${WAITER_ARM_GRACE_MS})`,
    'function Get-YtvdltProcess {',
    '  $target = $env:YTVDLT_APP_EXE',
    '  if (-not $target) { return @() }',
    '  return @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path -ieq $target) })',
    '}',
    `$mainPid = ${mainPid}`,
    'function Test-MainAlive {',
    '  try { return [bool](Get-Process -Id $mainPid -ErrorAction SilentlyContinue) } catch { return $false }',
    '}',
    'function Test-Armed {',
    '  return [bool](Test-Path -LiteralPath $env:YTVDLT_LAUNCH_GO -PathType Leaf)',
    '}',
    'function Show-Warn($text) {',
    "  try { (New-Object -ComObject WScript.Shell).Popup($text, 30, 'YTVDLT', 48) | Out-Null } catch { }",
    '}',
    'while ($true) {',
    '  $procs = @(Get-YtvdltProcess)',
    '  $isArmed = Test-Armed',
    '  if ((-not (Test-MainAlive)) -and ($procs.Count -eq 0)) { break }',
    '  if ((-not $isArmed) -and ((Get-Date) -ge $armDeadline) -and (Test-MainAlive)) {',
    "    try { Add-Content -LiteralPath $env:YTVDLT_LAUNCH_LOG -Value ((Get-Date -Format o) + ' not armed: aborting without touching the app') -ErrorAction Stop } catch { }",
    '    exit 6',
    '  }',
    '  if ((Get-Date) -ge $deadline) { break }',
    '  Start-Sleep -Milliseconds 200',
    '}',
    '$procs = @(Get-YtvdltProcess)',
    'if ((Test-MainAlive) -or ($procs.Count -gt 0)) {',
    '  if (-not (Test-Armed)) {',
    "    try { Add-Content -LiteralPath $env:YTVDLT_LAUNCH_LOG -Value ((Get-Date -Format o) + ' not armed: wait timeout, leaving app running') -ErrorAction Stop } catch { }",
    '    exit 6',
    '  }',
    '  $ids = @($procs | ForEach-Object { $_.Id })',
    '  foreach ($procId in $ids) { try { Stop-Process -Id $procId -Force -ErrorAction Stop } catch { } }',
    '  Start-Sleep -Milliseconds 500',
    '  $procs = @(Get-YtvdltProcess)',
    '  if ((Test-MainAlive) -or ($procs.Count -gt 0)) {',
    "    $left = @($procs | ForEach-Object { $_.Id }) -join ','",
    "    try { Add-Content -LiteralPath $env:YTVDLT_LAUNCH_LOG -Value ((Get-Date -Format o) + ' wait timeout: processes still running: ' + $left) -ErrorAction Stop } catch { }",
    "    Show-Warn 'YTVDLT 更新安装被中止：旧进程未能退出。请重新启动应用后重试，或手动运行原安装包。'",
    '    exit 3',
    '  }',
    "  try { Add-Content -LiteralPath $env:YTVDLT_LAUNCH_LOG -Value ((Get-Date -Format o) + ' wait timeout: stopped residual processes: ' + ($ids -join ',')) -ErrorAction Stop } catch { }",
    '}',
    'if (-not (Test-Armed)) {',
    "  try { Add-Content -LiteralPath $env:YTVDLT_LAUNCH_LOG -Value ((Get-Date -Format o) + ' not armed: aborting before launch') -ErrorAction Stop } catch { }",
    '  exit 6',
    '}',
    "if (-not (Test-Path -LiteralPath $env:YTVDLT_INSTALLER -PathType Leaf)) {",
    "  try { Add-Content -LiteralPath $env:YTVDLT_LAUNCH_LOG -Value ((Get-Date -Format o) + ' launch failed: missing installer ' + $env:YTVDLT_INSTALLER) -ErrorAction Stop } catch { }",
    "  Show-Warn 'YTVDLT 更新安装被中止：暂存的安装包不存在。原安装包仍保留，可在应用内重试。'",
    '  exit 4',
    '}',
    '$ok = $false',
    'for ($i = 0; $i -lt 3 -and -not $ok; $i++) {',
    "  try { Start-Process -FilePath $env:YTVDLT_INSTALLER -ArgumentList '--updated' -ErrorAction Stop; $ok = $true } catch { Start-Sleep -Milliseconds 700 }",
    '}',
    "try { Add-Content -LiteralPath $env:YTVDLT_LAUNCH_LOG -Value ((Get-Date -Format o) + $(if ($ok) { ' launched: ' } else { ' launch failed: ' }) + $env:YTVDLT_INSTALLER) -ErrorAction Stop } catch { }",
    "if (-not $ok) { Show-Warn 'YTVDLT 更新安装被中止：安装程序未能启动。原安装包仍保留，可在应用内重试。' }",
    'if ($ok) { exit 0 } else { exit 5 }',
  ].join('\n');
}

/**
 * Probe expression used by the unit tests against the real PowerShell: exits
 * 0 when a process whose executable path equals `YTVDLT_TARGET_EXE` exists,
 * 1 when none, 2 when the probe itself fails (fail-closed, never "not found").
 * Same exact-path predicate (CIM, 32/64-bit safe) the NSIS macro uses.
 */
export function buildExactProcessProbeScript(): string {
  return [
    'try {',
    '  if (@(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq $env:YTVDLT_TARGET_EXE) }).Count -gt 0) { exit 0 }',
    '  exit 1',
    '} catch { exit 2 }',
  ].join('\n');
}
