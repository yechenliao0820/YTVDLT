/**
 * D-328 / D-355 · installer-script guard.
 *
 * History: the stock electron-builder `_CHECK_APP_RUNNING` matched processes
 * by `$INSTDIR` prefix (kills the installer itself when the package lives in
 * `$INSTDIR\updates`). D-328 replaced it with `tasklist/taskkill /IM`, which
 * could still kill YTVDLT instances of other install directories. D-355
 * finally identifies the app by EXACT executable path
 * (`ExecutablePath -ieq $env:YTVDLT_TARGET_EXE`) and fails closed on probe
 * errors. These source-level guards pin the invariants that matter; the real
 * NSIS compile/runtime check happens at packaging time (see DECISIONS D-355).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = readFileSync(
  fileURLToPath(new URL('../../apps/desktop/build/installer.nsh', import.meta.url)),
  'utf8',
);

/** Code only — the comment block above mentions the old rules on purpose. */
const CODE = SCRIPT.slice(SCRIPT.indexOf('!macro ytvdltSetAppEnv'));

describe('D-328 / D-355 · installer identifies the app by exact executable path', () => {
  it('overrides electron-builder’s CHECK_APP_RUNNING (otherwise the stock macro returns)', () => {
    expect(SCRIPT).toContain('!macro customCheckAppRunning');
    expect(SCRIPT).toContain('!insertmacro ytvdltProbeApp');
    expect(SCRIPT).toContain('!insertmacro ytvdltSetAppEnv');
  });

  it('never probes or kills by $INSTDIR path prefix (the self-kill bug)', () => {
    expect(CODE).not.toContain('StartsWith');
    expect(CODE).not.toContain('Path -like');
  });

  it('never falls back to image-name / global taskkill (would hit other install dirs)', () => {
    expect(CODE).not.toContain('taskkill');
    expect(CODE).not.toContain('tasklist');
    expect(CODE).not.toContain('IMAGENAME');
    expect(CODE).not.toContain('/IM ');
  });

  it('passes the target path through an environment variable, not command text', () => {
    // NSIS `$$env:` -> PowerShell `$env:`.
    expect(CODE).toContain('Kernel32::SetEnvironmentVariable(t "YTVDLT_TARGET_EXE", t "$INSTDIR\\${APP_EXECUTABLE_FILENAME}")');
    expect(CODE).toContain('$$_.ExecutablePath -ieq $$env:YTVDLT_TARGET_EXE');
    expect(CODE).toContain('$$proc.ProcessId');
  });

  it('uses PowerShell CIM because the 32-bit installer cannot read 64-bit Get-Process .Path', () => {
    expect(CODE).toContain('Get-CimInstance Win32_Process -ErrorAction Stop');
    expect(CODE).not.toContain('Get-Process');
  });

  it('passes -ExecutionPolicy Bypass to both probes (module .psm1 load is not blocked by a Restricted default)', () => {
    expect(CODE.match(/powershell\.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command/g))
      .toHaveLength(2);
  });

  it('keeps the stock UX for manual installs and skips the prompt on --updated', () => {
    expect(CODE).toContain('${ifnot} ${isUpdated}');
    expect(CODE).toContain('MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)"');
    expect(CODE).toContain('MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)"');
  });

  it('fails closed and explains when the probe cannot answer (never silent success)', () => {
    expect(CODE).toContain('SetErrorLevel 2');
    expect(CODE).toContain('无法确认 YTVDLT 是否正在运行');
    expect(CODE).toContain('无法确认 YTVDLT 是否已退出');
    expect(CODE).toContain('${elseIf} $R0 == 1');
  });

  it('only stops processes returned by the exact-path filter', () => {
    const stopBody = CODE.slice(
      CODE.indexOf('!macro ytvdltStopApp'),
      CODE.indexOf('!macro customCheckAppRunning'),
    );
    expect(stopBody).toContain('Where-Object { $$_.ExecutablePath -and ($$_.ExecutablePath -ieq $$env:YTVDLT_TARGET_EXE) }');
    expect(stopBody).toContain('foreach ($$proc in $$p) { Stop-Process -Id $$proc.ProcessId -Force -ErrorAction SilentlyContinue }');
    expect(stopBody).not.toContain('taskkill');
  });
});
