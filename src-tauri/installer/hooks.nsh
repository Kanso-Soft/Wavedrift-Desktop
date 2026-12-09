; Wavedrift NSIS installer hooks
; Ensures desktop shortcuts are created for both Wavedrift and Wavedrift Cinema

!define MUI_FINISHPAGE_SHOWREADME_CHECKED

!macro NSIS_HOOK_POSTINSTALL
  Call CreateOrUpdateDesktopShortcut

  ; Clean up legacy shortcuts if present
  ${If} ${FileExists} "$DESKTOP\wavedrift.lnk"
    Delete "$DESKTOP\wavedrift.lnk"
  ${EndIf}
  ${If} ${FileExists} "$DESKTOP\Wavedrift.lnk"
    Delete "$DESKTOP\Wavedrift.lnk"
  ${EndIf}
  ${If} ${FileExists} "$SMPROGRAMS\wavedrift.lnk"
    Delete "$SMPROGRAMS\wavedrift.lnk"
  ${EndIf}
  ${If} ${FileExists} "$SMPROGRAMS\Wavedrift.lnk"
    Delete "$SMPROGRAMS\Wavedrift.lnk"
  ${EndIf}

  ; Ensure Wavedrift Studio desktop shortcut has symmetrical Title Case branding & crisp icon
  ${If} ${FileExists} "$INSTDIR\resources\icon.ico"
    CreateShortcut "$DESKTOP\Wavedrift Studio.lnk" "$INSTDIR\wavedrift.exe" "" "$INSTDIR\resources\icon.ico" 0
  ${Else}
    CreateShortcut "$DESKTOP\Wavedrift Studio.lnk" "$INSTDIR\wavedrift.exe" "" "$INSTDIR\wavedrift.exe" 0
  ${EndIf}

  ; Create Wavedrift Cinema desktop shortcut with dedicated Cinema icon and --cinema parameter
  ${If} ${FileExists} "$INSTDIR\resources\cinema.ico"
    CreateShortcut "$DESKTOP\Wavedrift Cinema.lnk" "$INSTDIR\wavedrift.exe" "--cinema" "$INSTDIR\resources\cinema.ico" 0
  ${ElseIf} ${FileExists} "$INSTDIR\cinema.ico"
    CreateShortcut "$DESKTOP\Wavedrift Cinema.lnk" "$INSTDIR\wavedrift.exe" "--cinema" "$INSTDIR\cinema.ico" 0
  ${Else}
    CreateShortcut "$DESKTOP\Wavedrift Cinema.lnk" "$INSTDIR\wavedrift.exe" "--cinema"
  ${EndIf}

  ; Create Wavedrift Studio and Wavedrift Cinema start menu shortcuts
  !if "${STARTMENUFOLDER}" != ""
    ${If} ${FileExists} "$INSTDIR\resources\icon.ico"
      CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\Wavedrift Studio.lnk" "$INSTDIR\wavedrift.exe" "" "$INSTDIR\resources\icon.ico" 0
    ${Else}
      CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\Wavedrift Studio.lnk" "$INSTDIR\wavedrift.exe" "" "$INSTDIR\wavedrift.exe" 0
    ${EndIf}
    ${If} ${FileExists} "$INSTDIR\resources\cinema.ico"
      CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\Wavedrift Cinema.lnk" "$INSTDIR\wavedrift.exe" "--cinema" "$INSTDIR\resources\cinema.ico" 0
    ${ElseIf} ${FileExists} "$INSTDIR\cinema.ico"
      CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\Wavedrift Cinema.lnk" "$INSTDIR\wavedrift.exe" "--cinema" "$INSTDIR\cinema.ico" 0
    ${Else}
      CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\Wavedrift Cinema.lnk" "$INSTDIR\wavedrift.exe" "--cinema"
    ${EndIf}
  !else
    ${If} ${FileExists} "$INSTDIR\resources\icon.ico"
      CreateShortcut "$SMPROGRAMS\Wavedrift Studio.lnk" "$INSTDIR\wavedrift.exe" "" "$INSTDIR\resources\icon.ico" 0
    ${Else}
      CreateShortcut "$SMPROGRAMS\Wavedrift Studio.lnk" "$INSTDIR\wavedrift.exe" "" "$INSTDIR\wavedrift.exe" 0
    ${EndIf}
    ${If} ${FileExists} "$INSTDIR\resources\cinema.ico"
      CreateShortcut "$SMPROGRAMS\Wavedrift Cinema.lnk" "$INSTDIR\wavedrift.exe" "--cinema" "$INSTDIR\resources\cinema.ico" 0
    ${ElseIf} ${FileExists} "$INSTDIR\cinema.ico"
      CreateShortcut "$SMPROGRAMS\Wavedrift Cinema.lnk" "$INSTDIR\wavedrift.exe" "--cinema" "$INSTDIR\cinema.ico" 0
    ${Else}
      CreateShortcut "$SMPROGRAMS\Wavedrift Cinema.lnk" "$INSTDIR\wavedrift.exe" "--cinema"
    ${EndIf}
  !endif

  ; Refresh Windows Explorer icon cache after updating shortcuts
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$DESKTOP\Wavedrift Studio.lnk"
  Delete "$DESKTOP\Wavedrift Cinema.lnk"
  !if "${STARTMENUFOLDER}" != ""
    Delete "$SMPROGRAMS\$AppStartMenuFolder\Wavedrift Studio.lnk"
    Delete "$SMPROGRAMS\$AppStartMenuFolder\Wavedrift Cinema.lnk"
  !else
    Delete "$SMPROGRAMS\Wavedrift Studio.lnk"
    Delete "$SMPROGRAMS\Wavedrift Cinema.lnk"
  !endif
!macroend
