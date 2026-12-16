; YTVDLT NSIS tweaks (0.2.1, D-97; process guard rewritten by D-328 -> D-355).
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
; D-355 (supersedes the IMAGENAME taskkill in D-328) · identify the app by
; EXACT EXECUTABLE PATH, never by `$INSTDIR` prefix and never by image name
; alone.
;
; Why:
;   * The old rule killed the installer itself when the package lived under
;     `$INSTDIR\updates` (portable mode) because `Path.StartsWith($INSTDIR)`
;     matched every exe in the install tree.
;   * D-328 replaced that with `tasklist/taskkill /IM YTVDLT.exe`, which still
;     terminates YTVDLT instances belonging to OTHER install directories.
;   * Now only processes whose `Path` equals `$INSTDIR\YTVDLT.exe`
;     (case-insensitive, exact equality) are probed or stopped. The installer
;     (`YTVDLT.Setup.*.exe`), the PowerShell waiter and any other instance in
;     another directory can never match.
;
; Paths are passed to PowerShell through ENVIRONMENT variables, never
; interpolated into the command text, so quotes/spaces in `$INSTDIR` cannot
; become a command-injection seam. `$$_`, `$$env:`, `$$p` etc. are NSIS
; escapes (`$$` -> `$`) for PowerShell variables.
;
; IMPORTANT: the installer runs 32-bit, so `$SYSDIR\...\powershell.exe` is the
; 32-bit PowerShell. Its `Get-Process` cannot read `.Path` of 64-bit YTVDLT
; processes (measured: count=0 while the process exists), so the guard uses
; `Get-CimInstance Win32_Process` (`ExecutablePath`), exactly like the stock
; template does.
;
; Probe exit codes: 0 = matching process exists, 1 = none, anything else
; (including nsExec "error"/"timeout") = probe failed -> fail closed, explain,
; quit with error level 2. There is NO image-name kill fallback.
;
; D-355 also stages the installer OUTSIDE the install tree before launching
; it; that is what keeps PRE-D-328 uninstallers (which still contain the old
; path-prefix kill) from terminating a new installer during an upgrade.
; ---------------------------------------------------------------------------

!macro ytvdltSetAppEnv
  System::Call 'Kernel32::SetEnvironmentVariable(t "YTVDLT_TARGET_EXE", t "$INSTDIR\${APP_EXECUTABLE_FILENAME}")'
!macroend

!macro ytvdltProbeApp _RETURN
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "try { $$p = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $$_.ExecutablePath -and ($$_.ExecutablePath -ieq $$env:YTVDLT_TARGET_EXE) }); if ($$p.Count -gt 0) { exit 0 }; exit 1 } catch { exit 2 }"`
  Pop ${_RETURN}
!macroend

!macro ytvdltStopApp
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "try { $$p = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $$_.ExecutablePath -and ($$_.ExecutablePath -ieq $$env:YTVDLT_TARGET_EXE) }); foreach ($$proc in $$p) { Stop-Process -Id $$proc.ProcessId -Force -ErrorAction SilentlyContinue }; exit 0 } catch { exit 2 }"`
  Pop $R2
!macroend

!macro customCheckAppRunning
  !insertmacro ytvdltSetAppEnv
  !insertmacro ytvdltProbeApp $R0
  ${if} $R0 == 0
    ${ifnot} ${isUpdated}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK ytvdltDoStop
      Quit
    ${endif}
    ytvdltDoStop:
    DetailPrint "$(appClosing)"
    !insertmacro ytvdltStopApp
    Sleep 400
    !insertmacro ytvdltProbeApp $R1
    ${if} $R1 == 0
      Sleep 800
      !insertmacro ytvdltStopApp
      Sleep 400
      !insertmacro ytvdltProbeApp $R1
    ${endif}
    ${if} $R1 == 1
      ; target process exited
    ${elseIf} $R1 == 0
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY ytvdltRetry
      SetErrorLevel 2
      Quit
      ytvdltRetry:
      Goto ytvdltDoStop
    ${else}
      DetailPrint "YTVDLT 进程探测失败（PowerShell 返回 $R1）"
      MessageBox MB_OK|MB_ICONSTOP "无法确认 YTVDLT 是否已退出（PowerShell 不可用或被策略拦截）。请先手动退出 YTVDLT 后重试安装。"
      SetErrorLevel 2
      Quit
    ${endif}
  ${elseIf} $R0 == 1
    ; app is not running: nothing to close
  ${else}
    DetailPrint "YTVDLT 进程探测失败（PowerShell 返回 $R0）"
    MessageBox MB_OK|MB_ICONSTOP "无法确认 YTVDLT 是否正在运行（PowerShell 不可用或被策略拦截）。请先手动退出 YTVDLT 后重试安装。"
    SetErrorLevel 2
    Quit
  ${endif}
!macroend
