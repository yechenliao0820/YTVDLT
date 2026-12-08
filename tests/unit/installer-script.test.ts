/**
 * D-328 · installer-script guard.
 *
 * The failure this pins down (owner-measured 2026-12-08): electron-builder's
 * stock `_CHECK_APP_RUNNING` decides "is the app running?" — and kills — by
 * `Process.Path.StartsWith('$INSTDIR')`. The in-app updater stores the package
 * under `<dataDir>\updates`, and in portable mode `<dataDir>` IS the install
 * root, so the installer matched ITSELF and terminated a second after launch.
 * Moving the same exe to the Desktop installed fine — the fingerprint of a
 * path-prefix match.
 *
 * The fix is a `customCheckAppRunning` override that identifies the app by
 * IMAGE NAME only. NSIS cannot be executed here, so the guard is source-level:
 * it fails if anyone re-introduces a path-prefix probe/kill, or removes the
 * override (which would silently fall back to the stock macro).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = readFileSync(
  fileURLToPath(new URL('../../apps/desktop/build/installer.nsh', import.meta.url)),
  'utf8',
);

/** Code only — the explanatory comment above the helpers mentions the old
 *  PowerShell one-liner on purpose and must not trip the forbidden-token scan. */
const CODE = SCRIPT.slice(SCRIPT.indexOf('!macro ytvdltFindApp'));

describe('D-328 · installer identifies the app by image name, never by $INSTDIR', () => {
  it('overrides electron-builder’s CHECK_APP_RUNNING (otherwise the stock macro returns)', () => {
    expect(SCRIPT).toContain('!macro customCheckAppRunning');
    // The stock macro is only skipped when THIS macro exists; electron-builder
    // tests `!ifmacrodef customCheckAppRunning`.
    expect(SCRIPT).toContain('!insertmacro ytvdltFindApp');
  });

  it('never probes or kills by path prefix (the self-kill bug)', () => {
    expect(CODE).not.toContain('StartsWith');
    expect(CODE).not.toContain('Get-CimInstance');
    expect(CODE).not.toContain('Stop-Process');
    expect(CODE).not.toContain('$INSTDIR');
  });

  it('matches the running app with tasklist/taskkill on the executable name', () => {
    expect(CODE).toContain('tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}"');
    expect(CODE).toContain('taskkill /IM "${APP_EXECUTABLE_FILENAME}"');
    // `--updated` (D-284 waiter) must not prompt: the app already exited.
    expect(CODE).toContain('${ifnot} ${isUpdated}');
  });
});
