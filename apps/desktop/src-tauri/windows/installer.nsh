!macro CarbonStopIfIdle
  ${If} ${FileExists} "$INSTDIR\CarbonDesktop.exe"
    ExecWait '"$INSTDIR\CarbonDesktop.exe" --prepare-update' $0
    ${If} $0 != 0
      MessageBox MB_OK|MB_ICONEXCLAMATION "Finish active Carbon tasks and close terminals before continuing." /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro CarbonStopIfIdle
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ExecWait '"$INSTDIR\CarbonDesktop.exe" --install-cli' $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "Carbon could not configure the command line." /SD IDOK
  ${EndIf}
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Carbon" '"$INSTDIR\CarbonDesktop.exe" --background'
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=3000
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro CarbonStopIfIdle
  ExecWait '"$INSTDIR\CarbonDesktop.exe" --uninstall-cli' $0
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Carbon"
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=3000
!macroend
