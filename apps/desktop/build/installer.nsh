; YTVDLT NSIS tweaks (0.2.1, D-97).
;
; Why this file exists: `win.icon`, `nsis.installerIcon` and `shortcutName` all
; point at the brand mark, and the built EXE really does embed it (verified by
; comparing the .ico DIB payload against `dist-0.1.10/win-unpacked/YTVDLT.exe`).
; What still goes wrong on a real machine is the *shell*: Windows caches shortcut
; and icon images by path + timestamp, so an in-place upgrade can keep showing
; the previous (Electron "atom") icon on the desktop even though the new exe is
; correct.
;
; `SHChangeNotify(SHCNE_ASSOCCHANGED)` is the documented way to make Explorer
; drop that cache and re-read every icon. It is cheap, needs no elevation and
; cannot fail the install.
;
; Manual recovery on an already-broken machine (no reinstall needed):
;   ie4uinit.exe -show       (rebuild the icon cache)
; or delete the desktop shortcut and let the installer recreate it.

!macro ytvdltRefreshShellIcons
  DetailPrint "刷新 Windows 图标缓存…"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro customInstall
  !insertmacro ytvdltRefreshShellIcons
!macroend

!macro customUnInstall
  ; Uninstall leaves the desktop shortcut deletion to NSIS; still flush the
  ; cache so the now-dangling entry disappears immediately.
  !insertmacro ytvdltRefreshShellIcons
!macroend

; ---------------------------------------------------------------------------
; D-328 · never kill by `$INSTDIR` path prefix.
;
; electron-builder's stock `_CHECK_APP_RUNNING` uses, whenever PowerShell is
; available, `Get-CimInstance Win32_Process | ? { $_.Path.StartsWith('$INSTDIR') }`
; for BOTH the "is the app running?" probe and the kill. That is a path-prefix
; match, not an app match: every executable living under the install root is
; counted — including **the installer itself**, because the in-app updater saves
; the package in `<dataDir>\updates`, and in portable mode `<dataDir>` is the
; install root. The result is a self-kill: the installer's own `Stop-Process`
; terminates the installer a second after it starts, so "download and install"
; silently aborts (owner-measured 2026-12-08; moving the same exe to the Desktop
; makes it install, which is the fingerprint of a path-prefix match).
;
; This override keeps the stock UX (prompt / retry when the app cannot be
; closed) but identifies the app by IMAGE NAME only:
;   * FIND  — `tasklist /FI "IMAGENAME eq <app>.exe"` + anchored findstr;
;   * KILL  — `taskkill /IM <app>.exe /F` (the installer's own name differs, so
;             it can never match itself, whatever directory it runs from).
; `--updated` (D-284 waiter) skips the prompt: the app has already exited.
;
; Residual, accepted: `taskkill /IM` also matches a second instance the user
; launches inside the same ~1 s window. The stock path-prefix kill has the same
; race, and a running app would make the file copy fail anyway.
; ---------------------------------------------------------------------------

!macro ytvdltFindApp _RETURN
  nsExec::Exec `"$SYSDIR\cmd.exe" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
  Pop ${_RETURN}
!macroend

!macro ytvdltKillApp
  nsExec::Exec `"$SYSDIR\cmd.exe" /C taskkill /IM "${APP_EXECUTABLE_FILENAME}" /F`
  Pop $R2
!macroend

!macro customCheckAppRunning
  !insertmacro ytvdltFindApp $R0
  ${if} $R0 == 0
    ${ifnot} ${isUpdated}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK ytvdltDoStop
      Quit
    ${endif}
    ytvdltDoStop:
    DetailPrint "$(appClosing)"
    !insertmacro ytvdltKillApp
    Sleep 400
    !insertmacro ytvdltFindApp $R1
    ${if} $R1 == 0
      Sleep 800
      !insertmacro ytvdltKillApp
      Sleep 400
      !insertmacro ytvdltFindApp $R1
      ${if} $R1 == 0
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY ytvdltRetry
        Quit
        ytvdltRetry:
        Goto ytvdltDoStop
      ${endif}
    ${endif}
  ${endif}
!macroend
