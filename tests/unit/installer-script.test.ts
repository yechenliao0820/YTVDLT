/**
 * D-328 / D-355 / D-358 · installer-script guard.
 *
 * History: the stock electron-builder `_CHECK_APP_RUNNING` matched processes
 * by `$INSTDIR` prefix (kills the installer itself when the package lives in
 * `$INSTDIR\updates`). D-328 replaced it with `tasklist/taskkill /IM`, which
 * could still kill YTVDLT instances of other install directories. D-355
 * finally identifies the app by EXACT executable path
 * (`ExecutablePath -ieq $env:YTVDLT_TARGET_EXE`) and fails closed on probe
 * errors. D-358 adds the pre-uninstall user-data migration inside the same
 * custom hook (installer only, fail-closed). These source-level guards pin the
 * invariants; the real NSIS compile/runtime check happens at packaging time.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = readFileSync(
  fileURLToPath(new URL('../../apps/desktop/build/installer.nsh', import.meta.url)),
  'utf8',
);
const MIGRATION_SCRIPT = readFileSync(
  fileURLToPath(new URL('../../apps/desktop/build/migrate-user-data.ps1', import.meta.url)),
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
      CODE.indexOf('!macro ytvdltSetMigrateEnv'),
    );
    expect(stopBody).toContain('Where-Object { $$_.ExecutablePath -and ($$_.ExecutablePath -ieq $$env:YTVDLT_TARGET_EXE) }');
    expect(stopBody).toContain('foreach ($$proc in $$p) { Stop-Process -Id $$proc.ProcessId -Force -ErrorAction SilentlyContinue }');
    expect(stopBody).not.toContain('taskkill');
  });
});

/** electron-builder's own NSIS templates, located through pnpm's store. */
function nsisTemplateDirs(): string[] {
  const store = join(ROOT, 'node_modules', '.pnpm');
  if (!existsSync(store)) return [];
  const dirs: string[] = [];
  for (const entry of readdirSync(store)) {
    if (!entry.startsWith('app-builder-lib@')) continue;
    const dir = join(store, entry, 'node_modules', 'app-builder-lib', 'templates', 'nsis');
    if (existsSync(join(dir, 'installSection.nsh'))) dirs.push(dir);
  }
  return dirs;
}

describe('D-358 · pre-uninstall user-data migration in the installer', () => {
  it('defines an installer-only migration macro that copies the bundled script', () => {
    expect(SCRIPT).toContain('!macro ytvdltMigrateUserData');
    expect(SCRIPT).toContain('!macro ytvdltSetMigrateEnv');
    expect(SCRIPT).toContain('File /oname=$PLUGINSDIR\\ytvdlt-migrate-user-data.ps1 "${PROJECT_DIR}\\apps\\desktop\\build\\migrate-user-data.ps1"');
    expect(SCRIPT).toContain('ReadRegStr $R4 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation');
    expect(SCRIPT).toContain('StrCpy $R4 "$INSTDIR"');
    expect(SCRIPT).toContain('Kernel32::SetEnvironmentVariable(t "YTVDLT_MIGRATE_SOURCE", t "$R4")');
    expect(SCRIPT).toContain('Kernel32::SetEnvironmentVariable(t "YTVDLT_MIGRATE_TARGET", t "$APPDATA\\YTVDLT")');
    // D-369 (P4-2): cross-scope upgrades (old per-machine, new per-user or the
    // reverse) must still find the old InstallLocation: after the current
    // SHELL_CONTEXT root, read BOTH explicit roots before falling back to $INSTDIR.
    const migrateEnv = SCRIPT.slice(
      SCRIPT.indexOf('!macro ytvdltSetMigrateEnv'),
      SCRIPT.indexOf('!macro ytvdltMigrateUserData'),
    );
    const shell = migrateEnv.indexOf('ReadRegStr $R4 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation');
    const hklm = migrateEnv.indexOf('ReadRegStr $R4 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation');
    const hkcu = migrateEnv.indexOf('ReadRegStr $R4 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation');
    const fallback = migrateEnv.indexOf('StrCpy $R4 "$INSTDIR"');
    expect(shell).toBeGreaterThan(-1);
    expect(hklm).toBeGreaterThan(shell);
    expect(hkcu).toBeGreaterThan(hklm);
    expect(fallback).toBeGreaterThan(hkcu);
    expect(existsSync(join(ROOT, 'apps/desktop/build/migrate-user-data.ps1'))).toBe(true);
    // Windows PowerShell 5.1 reads BOM-less files as ANSI: the script must be ASCII.
    expect(/^[\x00-\x7F]*$/.test(MIGRATION_SCRIPT)).toBe(true);
  });

  it('runs the script with PowerShell Bypass and aborts the install on any non-zero exit', () => {
    const body = SCRIPT.slice(
      SCRIPT.indexOf('!macro ytvdltMigrateUserData'),
      SCRIPT.indexOf('!macro customCheckAppRunning'),
    );
    expect(body).toContain('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\\ytvdlt-migrate-user-data.ps1"');
    expect(body).toContain('Pop $R3');
    expect(body).toContain('${if} $R3 != 0');
    expect(body).toContain('MessageBox MB_OK|MB_ICONSTOP "用户数据迁移失败（错误码 $R3），安装已中止');
    expect(body).toContain('SetErrorLevel 2');
    expect(body).toContain('Quit');
    expect(body).toContain('YTVDLT-migration.log');
    expect(body).toContain('report.txt');
  });

  it('is invoked after the app-exit check and never in the uninstaller build', () => {
    const start = SCRIPT.indexOf('!macro customCheckAppRunning');
    const checkBody = SCRIPT.slice(start);
    const migrationCall = checkBody.indexOf('!insertmacro ytvdltMigrateUserData');
    expect(migrationCall).toBeGreaterThan(-1);
    expect(migrationCall).toBeGreaterThan(checkBody.indexOf('!insertmacro ytvdltProbeApp $R0'));
    expect(migrationCall).toBeGreaterThan(checkBody.indexOf('!insertmacro ytvdltStopApp'));
    expect(migrationCall).toBeGreaterThan(checkBody.indexOf('无法确认 YTVDLT 是否已退出'));
    expect(migrationCall).toBeGreaterThan(checkBody.indexOf('无法确认 YTVDLT 是否正在运行'));
    // Only inserted when BUILD_UNINSTALLER is not defined.
    const beforeCall = checkBody.slice(0, migrationCall);
    expect(beforeCall.trimEnd().endsWith('!ifndef BUILD_UNINSTALLER')).toBe(true);
    expect(checkBody.slice(migrationCall)).toContain('!endif');
    // Uninstall macro does not reference the migration.
    const uninstallBody = SCRIPT.slice(SCRIPT.indexOf('!macro customUnInstall'), SCRIPT.indexOf('!macro ytvdltSetAppEnv'));
    expect(uninstallBody).not.toContain('MigrateUserData');
  });

  it('relies on electron-builder’s template order: app check runs before uninstallOldVersion', () => {
    const dirs = nsisTemplateDirs();
    expect(dirs.length).toBeGreaterThan(0);
    for (const dir of dirs) {
      const section = readFileSync(join(dir, 'installSection.nsh'), 'utf8');
      const check = section.indexOf('!insertmacro CHECK_APP_RUNNING');
      const uninstall = section.indexOf('!insertmacro uninstallOldVersion');
      expect(check).toBeGreaterThan(-1);
      expect(uninstall).toBeGreaterThan(check);
      const include = readFileSync(join(dir, 'include', 'allowOnlyOneInstallerInstance.nsh'), 'utf8');
      expect(include).toMatch(/!ifmacrodef customCheckAppRunning[\s\S]*?!insertmacro customCheckAppRunning/);
    }
  });

  it('never deletes or moves user data from NSIS (copy-only migration)', () => {
    const nsis = SCRIPT.slice(SCRIPT.indexOf('!macro ytvdltSetMigrateEnv'));
    for (const forbidden of ['RMDir /r $INSTDIR', 'Delete "$INSTDIR', 'Rename "$INSTDIR', 'work\\', 'auth-work']) {
      expect(nsis).not.toContain(forbidden);
    }
    // PowerShell migration copies source -> staging -> target; it never removes
    // the source tree or writes outside target/staging/conflict diagnostics.
    expect(MIGRATION_SCRIPT).not.toMatch(/Remove-Item[^\r\n]*\\\$?source/i);
    expect(MIGRATION_SCRIPT).not.toContain('Delete-Source');
  });
});

describe('D-366 · migration carries a verified legacy in-install engine', () => {
  it('has the engine carry-over helper targeting runtime-overrides and stays PowerShell 5.1 ASCII', () => {
    expect(MIGRATION_SCRIPT).toContain('function Copy-LegacyEngineOverride');
    expect(MIGRATION_SCRIPT).toContain("Join-Under $Source 'runtime-state.json'");
    expect(MIGRATION_SCRIPT).toContain("Join-Under $Source 'resources\\runtime\\yt-dlp.exe'");
    expect(MIGRATION_SCRIPT).toContain("Join-Under $Target 'runtime-overrides\\yt-dlp.exe'");
    expect(MIGRATION_SCRIPT).toContain("$ScriptVersion = '1.0.1'");
    expect(MIGRATION_SCRIPT).toContain('engine carry-over skipped');
    expect(/^[\x00-\x7F]*$/.test(MIGRATION_SCRIPT)).toBe(true);
  });

  it('only warns/skips on engine carry-over problems (never calls Fail)', () => {
    const start = MIGRATION_SCRIPT.indexOf('function Copy-LegacyEngineOverride');
    const end = MIGRATION_SCRIPT.indexOf('function Invoke-Migration');
    const helper = MIGRATION_SCRIPT.slice(start, end);
    expect(helper.length).toBeGreaterThan(0);
    expect(helper).not.toContain('Fail ');
    expect(helper).toContain("Write-Log 'WARN'");
  });
});
