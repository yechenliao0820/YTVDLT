/**
 * D-355 / D-356 · PowerShell script + environment for the installer waiter.
 *
 * Why a separate module: the waiter must wait for the MAIN process AND every
 * Electron child process of THIS installation (all share the app exe path),
 * without ever touching `YTVDLT.exe` instances living in another directory.
 * The old script only polled the main PID and relied on the installer's own
 * guard for the rest; the guard (and the old uninstaller's path-prefix kill)
 * was exactly what broke updates.
 *
 * D-356 · process identity now comes from `Get-CimInstance Win32_Process` +
 * `ExecutablePath` — the SAME predicate the NSIS macro uses. `Get-Process.Path`
 * was wrong twice over: a 32-bit PowerShell cannot read `.Path` of a 64-bit
 * process at all (measured: null while the process is running), and it cannot
 * tell "the query failed" from "no such process". The query has THREE states
 * and the script never conflates them:
 *
 *   found  — query succeeded, at least one process runs the target exe path
 *   none   — query succeeded, no process runs the target exe path
 *   failed — the query itself could not be trusted (CIM unavailable, target
 *            path missing/unparsable, or a same-named process whose
 *            `ExecutablePath` cannot be read). NEVER treated as `none`: the
 *            waiter logs, tells the user and aborts without launching.
 *
 * Paths travel through the ENVIRONMENT, never interpolated into the command.
 * The script is written as a UTF-8 BOM `.ps1` and launched with
 * `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File`
 * through `cmd /c start /B` (D-362 / 坑 51 & 76: `-EncodedCommand` exceeded
 * cmd's 8191-char line limit and `powershell detached:true` exited without
 * running; `-File` with a BOM also preserves the Chinese popup strings).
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
// D-362: 3 s was tight for a cold PowerShell 5.1 under AV scanning.
export const WAITER_ACK_TIMEOUT_MS = 8_000;
export const WAITER_ARM_GRACE_MS = 5_000;

export interface WaiterLaunchContext {
  /** Full path of the installed app exe (`<installDir>\YTVDLT.exe`). */
  readonly appExePath?: string;
  /** Persistent log in `<dataDir>/updates` (survives staging cleanup). */
  readonly launchLogPath?: string;
  readonly waitTimeoutMs?: number;
  /** How long the waiter waits for GO before aborting un-armed (test seam). */
  readonly armGraceMs?: number;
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

/**
 * Path normalization + the three-state query, shared by the waiter and the
 * tests.
 *
 * `Normalize-ExePath` only ever touches the STRING (long-path prefix, forward
 * slashes, `.`/`..`, trailing separators); identity stays "same full path,
 * case-insensitive" — never a directory prefix and never an image name.
 */
function identityLines(): string[] {
  return [
    'function Normalize-ExePath([string]$raw) {',
    "  if (-not $raw) { return '' }",
    '  $p = $raw.Trim()',
    "  if ($p.Length -eq 0) { return '' }",
    "  if ($p.StartsWith('\\\\?\\UNC\\', [System.StringComparison]::OrdinalIgnoreCase)) { $p = '\\\\' + $p.Substring(8) }",
    "  elseif ($p.StartsWith('\\\\?\\')) { $p = $p.Substring(4) }",
    "  $p = $p -replace '/', '\\'",
    '  try { $p = [System.IO.Path]::GetFullPath($p) } catch { return \'\' }',
    "  if ($p.Length -gt 3) { $p = $p.TrimEnd('\\') }",
    '  return $p',
    '}',
    '$target = Normalize-ExePath $env:YTVDLT_APP_EXE',
    "$leaf = ''",
    "if ($target) { try { $leaf = [System.IO.Path]::GetFileName($target) } catch { $leaf = '' } }",
    'function Get-AppState {',
    "  if (-not $target) { return @{ status = 'failed'; reason = 'YTVDLT_APP_EXE missing or unparsable'; procs = @(); mainAlive = $false } }",
    '  try { $all = @(Get-CimInstance Win32_Process -ErrorAction Stop) }',
    "  catch { return @{ status = 'failed'; reason = ('CIM query failed: ' + $_.Exception.Message); procs = @(); mainAlive = $false } }",
    '  $mine = New-Object System.Collections.ArrayList',
    '  $unreadable = New-Object System.Collections.ArrayList',
    '  $mainAlive = $false',
    '  foreach ($proc in $all) {',
    '    $path = $proc.ExecutablePath',
    '    if ($path) {',
    '      $norm = Normalize-ExePath $path',
    "      if (-not $norm) { return @{ status = 'failed'; reason = ('unparsable executable path for pid ' + $proc.ProcessId); procs = @(); mainAlive = $false } }",
    '      if ($norm -ieq $target) {',
    '        [void]$mine.Add($proc)',
    // Main-PID check stays: the recorded PID is "the main process" only when
    // the process NOW at that PID is this install's exe. A recycled PID that
    // belongs to an unrelated program is not proof the app is still running.
    '        if ($proc.ProcessId -eq $mainPid) { $mainAlive = $true }',
    '      }',
    '    } elseif ($leaf -and $proc.Name -and ($proc.Name -ieq $leaf)) {',
    '      [void]$unreadable.Add($proc.ProcessId)',
    '    }',
    '  }',
    // A process that is exiting can surface with no path at all. Re-read the
    // WHOLE table once (not once per PID: per-PID filters made the poll take
    // tens of seconds and the inventory time out): gone means there is nothing
    // left to wait for; still unreadable means it might be an elevated
    // instance of THIS install — never "none".
    '  if ($unreadable.Count -gt 0) {',
    '    try { $again = @(Get-CimInstance Win32_Process -ErrorAction Stop) }',
    "    catch { return @{ status = 'failed'; reason = 'CIM re-read failed for unreadable same-name processes'; procs = @(); mainAlive = $false } }",
    '    $byId = @{}',
    '    foreach ($entry in $again) { $byId[[int]$entry.ProcessId] = $entry }',
    '    foreach ($procId in $unreadable) {',
    '      if (-not $byId.ContainsKey([int]$procId)) { continue }',
    '      $re = $byId[[int]$procId]',
    '      $againNorm = Normalize-ExePath $re.ExecutablePath',
    "      if (-not $againNorm) { return @{ status = 'failed'; reason = ('cannot read the executable path of ' + $leaf + ' (pid ' + $procId + ')'); procs = @(); mainAlive = $false } }",
    '      if ($againNorm -ieq $target) {',
    '        [void]$mine.Add($re)',
    '        if ($procId -eq $mainPid) { $mainAlive = $true }',
    '      }',
    '    }',
    '  }',
    "  if ($mine.Count -gt 0) { return @{ status = 'found'; reason = ''; procs = @($mine); mainAlive = $mainAlive } }",
    "  return @{ status = 'none'; reason = ''; procs = @(); mainAlive = $false }",
    '}',
  ];
}

function logLines(): string[] {
  return [
    'function Write-Log([string]$text) {',
    '  try { Add-Content -LiteralPath $env:YTVDLT_LAUNCH_LOG -Value ((Get-Date -Format o) + $text) -ErrorAction Stop } catch { }',
    '}',
    'function Test-Armed {',
    '  return [bool](Test-Path -LiteralPath $env:YTVDLT_LAUNCH_GO -PathType Leaf)',
    '}',
    'function Show-Warn($text) {',
    "  try { (New-Object -ComObject WScript.Shell).Popup($text, 30, 'YTVDLT', 48) | Out-Null } catch { }",
    '}',
    // A single hiccup must not abort an otherwise fine upgrade, but the answer
    // is only ever `found` / `none` when a query actually SUCCEEDED: after
    // three consecutive failures the state stays `failed` and the caller
    // aborts without launching anything.
    'function Get-ConfirmedState {',
    '  $last = $null',
    '  for ($attempt = 1; $attempt -le 3; $attempt++) {',
    '    $last = Get-AppState',
    "    if ($last.status -ne 'failed') { return $last }",
    "    Write-Log (' probe failed (attempt ' + $attempt + '): ' + $last.reason)",
    '    if ($attempt -lt 3) { Start-Sleep -Milliseconds 400 }',
    '  }',
    '  return $last',
    '}',
  ];
}

/**
 * Stop ONE process, but only after re-reading its identity by PID: the id may
 * have been recycled by an unrelated program between the snapshot and here.
 */
function stopLines(): string[] {
  return [
    'function Stop-ConfirmedProcess([int]$procId) {',
    '  $confirmed = $false',
    '  try {',
    '    $fresh = @(Get-CimInstance Win32_Process -Filter "ProcessId = $procId" -ErrorAction Stop)',
    '    if ($fresh.Count -gt 0) {',
    '      $freshNorm = Normalize-ExePath $fresh[0].ExecutablePath',
    '      if ($freshNorm -and ($freshNorm -ieq $target)) { $confirmed = $true }',
    '    }',
    '  } catch { $confirmed = $false }',
    "  if (-not $confirmed) { Write-Log (' kill skipped: pid ' + $procId + ' is no longer a confirmed instance of ' + $target); return }",
    '  try { Stop-Process -Id $procId -Force -ErrorAction Stop } catch { Write-Log (" kill failed: pid " + $procId) }',
    '}',
  ];
}

/** PowerShell script (multi-line) for the waiter. */
export function buildWaiterScript(
  pid: number,
  options: { readonly waitTimeoutMs?: number; readonly armGraceMs?: number } = {},
): string {
  const waitMs = Math.max(1, Math.trunc(options.waitTimeoutMs ?? WAITER_WAIT_TIMEOUT_MS));
  const armMs = Math.max(1, Math.trunc(options.armGraceMs ?? WAITER_ARM_GRACE_MS));
  const mainPid = Math.max(1, Math.trunc(pid));
  const abortProbe = "Show-Warn 'YTVDLT 更新安装被中止：无法确认应用进程状态。请重新启动应用后重试，或手动运行原安装包。'";
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "try { Set-Content -LiteralPath $env:YTVDLT_LAUNCH_ACK -Value $PID -ErrorAction Stop } catch { }",
    `$deadline = (Get-Date).AddMilliseconds(${waitMs})`,
    `$armDeadline = (Get-Date).AddMilliseconds(${armMs})`,
    `$mainPid = ${mainPid}`,
    ...identityLines(),
    ...logLines(),
    ...stopLines(),
    'while ($true) {',
    '  $state = Get-ConfirmedState',
    "  if ($state.status -eq 'failed') {",
    "    Write-Log (' probe failed: ' + $state.reason)",
    "    if (-not (Test-Armed)) { Write-Log ' not armed: aborting without touching the app'; exit 6 }",
    `    ${abortProbe}`,
    '    exit 7',
    '  }',
    '  if ((-not $state.mainAlive) -and ($state.procs.Count -eq 0)) { break }',
    '  if ((-not (Test-Armed)) -and ((Get-Date) -ge $armDeadline) -and $state.mainAlive) {',
    "    Write-Log ' not armed: aborting without touching the app'",
    '    exit 6',
    '  }',
    '  if ((Get-Date) -ge $deadline) { break }',
    '  Start-Sleep -Milliseconds 200',
    '}',
    '$state = Get-ConfirmedState',
    "if ($state.status -eq 'failed') {",
    "  Write-Log (' probe failed: ' + $state.reason)",
    "  if (-not (Test-Armed)) { Write-Log ' not armed: aborting before launch'; exit 6 }",
    `  ${abortProbe}`,
    '  exit 7',
    '}',
    'if ($state.mainAlive -or ($state.procs.Count -gt 0)) {',
    "  if (-not (Test-Armed)) { Write-Log ' not armed: wait timeout, leaving app running'; exit 6 }",
    '  $ids = @($state.procs | ForEach-Object { $_.ProcessId })',
    '  foreach ($procId in $ids) { Stop-ConfirmedProcess $procId }',
    '  Start-Sleep -Milliseconds 500',
    '  $state = Get-ConfirmedState',
    "  if ($state.status -eq 'failed') {",
    "    Write-Log (' probe failed: ' + $state.reason)",
    `    ${abortProbe}`,
    '    exit 7',
    '  }',
    '  if ($state.mainAlive -or ($state.procs.Count -gt 0)) {',
    "    $left = @($state.procs | ForEach-Object { $_.ProcessId }) -join ','",
    "    Write-Log (' wait timeout: processes still running: ' + $left)",
    "    Show-Warn 'YTVDLT 更新安装被中止：旧进程未能退出。请重新启动应用后重试，或手动运行原安装包。'",
    '    exit 3',
    '  }',
    "  Write-Log (' wait timeout: stopped residual processes: ' + ($ids -join ','))",
    '}',
    "if (-not (Test-Armed)) { Write-Log ' not armed: aborting before launch'; exit 6 }",
    "if (-not (Test-Path -LiteralPath $env:YTVDLT_INSTALLER -PathType Leaf)) {",
    "  Write-Log (' launch failed: missing installer ' + $env:YTVDLT_INSTALLER)",
    "  Show-Warn 'YTVDLT 更新安装被中止：暂存的安装包不存在。原安装包仍保留，可在应用内重试。'",
    '  exit 4',
    '}',
    '$ok = $false',
    'for ($i = 0; $i -lt 3 -and -not $ok; $i++) {',
    "  try { Start-Process -FilePath $env:YTVDLT_INSTALLER -ArgumentList '--updated' -ErrorAction Stop; $ok = $true } catch { Start-Sleep -Milliseconds 700 }",
    '}',
    "Write-Log ($(if ($ok) { ' launched: ' } else { ' launch failed: ' }) + $env:YTVDLT_INSTALLER)",
    "if (-not $ok) { Show-Warn 'YTVDLT 更新安装被中止：安装程序未能启动。原安装包仍保留，可在应用内重试。' }",
    'if ($ok) { exit 0 } else { exit 5 }',
  ].join('\n');
}

/**
 * D-363 · single-PID exact-path probe used by the real Windows tests: exits
 * 0 when the process at `YTVDLT_TARGET_PID` has `ExecutablePath` equal to
 * `YTVDLT_TARGET_EXE` (case-insensitive full path), 1 when that PID does not
 * exist or its path differs, 2 when the input is invalid or the CIM query /
 * path read fails (fail-closed: an unreadable query is never "no process").
 * Querying one PID avoids a full `Win32_Process` enumeration (which timed out
 * under a loaded CI runner); production `Get-AppState` still enumerates all
 * processes so same-path Electron children are never missed.
 */
export function buildExactProcessProbeScript(): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$targetPid = 0',
    'if (-not [int]::TryParse([string]$env:YTVDLT_TARGET_PID, [ref]$targetPid) -or $targetPid -le 0) { exit 2 }',
    '$targetExe = [string]$env:YTVDLT_TARGET_EXE',
    'if ([string]::IsNullOrWhiteSpace($targetExe)) { exit 2 }',
    'try { $proc = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $targetPid) -ErrorAction Stop } catch { exit 2 }',
    'if ($null -eq $proc) { exit 1 }',
    '$actual = [string]$proc.ExecutablePath',
    'if ([string]::IsNullOrWhiteSpace($actual)) { exit 2 }',
    'if ([string]::Equals($actual, $targetExe, [StringComparison]::OrdinalIgnoreCase)) { exit 0 }',
    'exit 1',
  ].join('\n');
}

/**
 * The three-state query on its own: exit 0 = found, 1 = none, 2 = failed.
 * Lets a test assert that a broken query is NOT reported as "no process".
 */
export function buildProcessIdentityProbeScript(): string {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$mainPid = 0',
    ...identityLines(),
    '$state = Get-AppState',
    "if ($state.status -eq 'found') { exit 0 }",
    "if ($state.status -eq 'none') { exit 1 }",
    'exit 2',
  ].join('\n');
}

/**
 * The PID → path re-check on its own (`YTVDLT_KILL_PID` against
 * `YTVDLT_APP_EXE`), so the "never kill a recycled PID" rule can be exercised
 * against real processes without running the whole waiter.
 */
export function buildStopConfirmedProcessScript(): string {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$mainPid = 0',
    ...identityLines(),
    ...logLines(),
    ...stopLines(),
    'Stop-ConfirmedProcess ([int]$env:YTVDLT_KILL_PID)',
    'exit 0',
  ].join('\n');
}
