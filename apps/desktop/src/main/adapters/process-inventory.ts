/**
 * D-357 · real process inventory for the legacy-upgrade guard.
 *
 * The guard must know EVERY running `YTVDLT.exe` and which install directory it
 * belongs to. `Get-Process` cannot answer that: from a 32-bit PowerShell its
 * `.Path` is null for 64-bit processes (measured), and a failed query is
 * indistinguishable from "no such process". So the query goes through
 * `Get-CimInstance Win32_Process` — the same source the NSIS macro and the
 * waiter use — and ANY doubt (non-zero exit, timeout, unparsable output)
 * becomes `{ ok: false }`, which the guard turns into "cannot confirm".
 */
import { spawn as nodeSpawn, type SpawnOptions } from 'node:child_process';
import type { ProcessInventory, ProcessPathEntry } from '../legacy-upgrade-guard.js';

export const PROCESS_INVENTORY_TIMEOUT_MS = 15_000;
/** Hard ceiling on the captured stdout; a full process list is a few KiB. */
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;

export interface InventoryChild {
  readonly pid?: number | undefined;
  readonly stdout?: { on(event: 'data', listener: (chunk: Buffer) => void): void } | undefined;
  readonly stderr?: { on(event: 'data', listener: (chunk: Buffer) => void): void } | undefined;
  on(event: 'error' | 'close', listener: (code?: number | null) => void): void;
  kill(): void;
}

export interface ProcessInventoryOptions {
  readonly timeoutMs?: number;
  /** Test seam; defaults to `node:child_process.spawn`. */
  readonly spawn?: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => InventoryChild;
}

/**
 * PowerShell that prints ONE JSON array (`pid` / `name` / `path`). stdout is
 * forced to UTF-8 so Chinese install paths survive the round trip; the failure
 * branch writes a single line to stderr and exits 2, so "query failed" can
 * never be mistaken for "no other instance".
 */
export function buildProcessInventoryScript(): string {
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "$ErrorActionPreference = 'Stop'",
    'try {',
    '  $rows = @(Get-CimInstance Win32_Process -ErrorAction Stop)',
    // A process that is exiting can surface with no path at all; re-read the
    // WHOLE table once (per-PID filters are slow enough to blow the caller's
    // timeout on a normal machine) so a dying process does not look like an
    // unreadable one. Still unreadable stays `null` — the guard must treat
    // that as "cannot confirm".
    '  $againById = @{}',
    '  foreach ($proc in $rows) {',
    '    if (-not $proc.ExecutablePath) {',
    '      if ($againById.Count -eq 0) {',
    '        $again = @(Get-CimInstance Win32_Process -ErrorAction Stop)',
    '        foreach ($entry in $again) { $againById[[int]$entry.ProcessId] = $entry }',
    '      }',
    '      break',
    '    }',
    '  }',
    '  $out = @()',
    '  foreach ($proc in $rows) {',
    '    $path = $proc.ExecutablePath',
    '    if (-not $path -and $againById.Count -gt 0) {',
    '      $key = [int]$proc.ProcessId',
    '      if (-not $againById.ContainsKey($key)) { continue }',
    '      $path = $againById[$key].ExecutablePath',
    '    }',
    '    $out += [pscustomobject]@{ pid = [int]$proc.ProcessId; name = [string]$proc.Name; path = $path }',
    '  }',
    "  if ($out.Count -eq 0) { Write-Output '[]' } else { Write-Output (ConvertTo-Json -InputObject @($out) -Compress -Depth 3) }",
    '  exit 0',
    '} catch {',
    '  [Console]::Error.WriteLine($_.Exception.Message)',
    '  exit 2',
    '}',
  ].join('\n');
}

/** Pure parser: anything that is not a well-formed row fails the whole probe. */
export function parseProcessInventory(stdout: string): ProcessInventory {
  const text = String(stdout ?? '').trim();
  if (text === '') return { ok: false, reason: '进程查询没有输出' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: '进程查询输出无法解析' };
  }
  const rows: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  const processes: ProcessPathEntry[] = [];
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) return { ok: false, reason: '进程查询输出格式错误' };
    const record = row as Record<string, unknown>;
    const pid = record['pid'];
    const name = record['name'];
    const path = record['path'];
    if (typeof pid !== 'number' || !Number.isFinite(pid)) return { ok: false, reason: '进程查询输出缺少 pid' };
    // An unreadable name could hide a same-named process in another directory,
    // so it must fail the probe instead of being skipped.
    if (typeof name !== 'string' || name.trim() === '') return { ok: false, reason: '进程查询输出缺少进程名' };
    if (path !== null && path !== undefined && typeof path !== 'string') {
      return { ok: false, reason: '进程查询输出的可执行文件路径格式错误' };
    }
    const executablePath = typeof path === 'string' && path.trim() !== '' ? path : null;
    processes.push({ pid, name, executablePath });
  }
  return { ok: true, processes };
}

function reasonOf(detail: string): string {
  const line = detail.replace(/\s+/g, ' ').trim().slice(0, 300);
  return line === '' ? '进程查询失败' : `进程查询失败：${line}`;
}

/** Production inventory: one bounded PowerShell CIM query per call. */
export function createCimProcessInventory(
  options: ProcessInventoryOptions = {},
): () => Promise<ProcessInventory> {
  const timeoutMs = options.timeoutMs ?? PROCESS_INVENTORY_TIMEOUT_MS;
  const spawnFn = options.spawn
    ?? ((command: string, args: readonly string[], spawnOptions: SpawnOptions): InventoryChild =>
      nodeSpawn(command, [...args], spawnOptions) as unknown as InventoryChild);

  return (): Promise<ProcessInventory> => new Promise<ProcessInventory>((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (value: ProcessInventory): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve(value);
    };

    let child: InventoryChild;
    try {
      child = spawnFn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-Command', buildProcessInventoryScript(),
      ], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      });
    } catch (error) {
      resolve({ ok: false, reason: reasonOf(error instanceof Error ? error.message : String(error)) });
      return;
    }

    timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish({ ok: false, reason: `进程查询超时（${timeoutMs} ms）` });
    }, timeoutMs);
    (timer as unknown as { unref?: () => void }).unref?.();

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length + chunk.byteLength > MAX_STDOUT_BYTES) {
        try { child.kill(); } catch { /* already gone */ }
        finish({ ok: false, reason: '进程查询输出超过上限' });
        return;
      }
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.on('error', (code) => { finish({ ok: false, reason: reasonOf(stderr || String(code ?? '')) }); });
    child.on('close', (code) => {
      if (code !== 0) { finish({ ok: false, reason: reasonOf(stderr) }); return; }
      finish(parseProcessInventory(stdout));
    });
  });
}
