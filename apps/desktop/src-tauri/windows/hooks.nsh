; Installer hooks (tauri.conf.json > bundle.windows.nsis.installerHooks).

; The app was called "Disc Voice" before it became noxxie. The new name installs
; into another folder, so remove the old install to keep a single app. Its data
; (sessions, settings) stays: noxxie copies it on the first start (src/migrate.rs).
!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Disc Voice" "UninstallString"
  ${If} $0 != ""
    ExecWait '$0 /S'
  ${EndIf}
!macroend
