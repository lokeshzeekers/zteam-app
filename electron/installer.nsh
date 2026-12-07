; Custom NSIS hooks for the Zteam installer / uninstaller (referenced from package.json -> build.nsis.include).
;
; WHY: an update replaces Zteam.exe, which Windows cannot do while any Zteam process is alive. Electron
; runs as several processes (main, GPU, renderer...) that ALL use the image name Zteam.exe, and the
; app is started from the tray / taskbar all day. If one of them is still running when the old
; uninstaller starts, that uninstaller aborts and the installer reports
;   "Failed to uninstall old application files. Please try running the installer again.: 2"
; Closing every Zteam.exe up-front, before any file is touched, makes the update deterministic.
;
; Note: taskkill is used WITHOUT /T on purpose. During an auto-update this installer is started by
; the running app, and /T would also kill the installer itself (it is that process's child).

!macro zteamStopRunningApp
  nsExec::Exec 'taskkill /F /IM "${APP_EXECUTABLE_FILENAME}"'
  Pop $0
  Sleep 800
  ; second pass: catches helper processes that were still shutting down during the first one
  nsExec::Exec 'taskkill /F /IM "${APP_EXECUTABLE_FILENAME}"'
  Pop $0
  Sleep 700
!macroend

!macro customInit
  !insertmacro zteamStopRunningApp
!macroend

!macro customUnInit
  !insertmacro zteamStopRunningApp
!macroend
