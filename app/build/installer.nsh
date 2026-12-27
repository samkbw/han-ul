# Format a UTC SYSTEMTIME at $1 as ISO 8601 in $2.
!macro hanulFormatSystemTime
  System::Call '*$1(&i2 .r2, &i2 .r3, &i2, &i2 .r4, &i2 .r5, &i2 .r6, &i2 .r7, &i2 .r8)'
  IntFmt $2 "%04u" $2
  IntFmt $3 "%02u" $3
  IntFmt $4 "%02u" $4
  IntFmt $5 "%02u" $5
  IntFmt $6 "%02u" $6
  IntFmt $7 "%02u" $7
  IntFmt $8 "%03u" $8
  StrCpy $2 "$2-$3-$4T$5:$6:$7.$8Z"
!macroend

!macro hanulWriteInstallLog MODE MESSAGE PROCESS_START
  !ifndef BUILD_UNINSTALLER
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    Push $8
    Push $9
    Push $R0
    StrCpy $9 "${MESSAGE}"
    System::Call 'kernel32::GetTickCount64() l .r0'
    System::Alloc 16
    Pop $1
    System::Call 'kernel32::GetSystemTime(p r1)'
    !insertmacro hanulFormatSystemTime
    StrCpy $R0 $2
    !if ${PROCESS_START} == 1
      # GetCurrentProcess pseudo-handle (-1); FILETIME values are 64-bit.
      System::Call 'kernel32::GetProcessTimes(p -1, *l .r2, *l .r3, *l .r4, *l .r5) i.r6'
      ${If} $6 != 0
        System::Call 'kernel32::FileTimeToSystemTime(*l r2, p r1) i.r6'
      ${EndIf}
      ${If} $6 != 0
        !insertmacro hanulFormatSystemTime
        StrCpy $9 "$9 | process created=$2"
      ${Else}
        StrCpy $9 "$9 | process creation time unavailable"
      ${EndIf}
    !endif
    System::Free $1
    ClearErrors
    FileOpen $1 "$EXEDIR\hanul-install.log" ${MODE}
    ${IfNot} ${Errors}
      FileSeek $1 0 END
      FileWriteUTF16LE $1 "$0 ms | $R0 | $9$\r$\n"
      FileClose $1
    ${EndIf}
    Pop $R0
    Pop $9
    Pop $8
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
    ClearErrors
  !endif
!macroend

!macro hanulInstallLog MODE MESSAGE
  !insertmacro hanulWriteInstallLog ${MODE} "${MESSAGE}" 0
!macroend

!macro preInit
  !ifndef BUILD_UNINSTALLER
    ${If} ${UAC_IsInnerInstance}
      !insertmacro hanulWriteInstallLog a "elevated installer start" 1
    ${Else}
      !insertmacro hanulWriteInstallLog w "installer start (${VERSION})" 1
    ${EndIf}
  !endif
!macroend

# Han-ul installer text. NSIS picks the language from Windows: Korean on Korean Windows, English otherwise.
# installer.nsi inserts this macro after the languages are loaded.
!macro customHeader
  LangString hanulRunning ${LANG_ENGLISH} "Han-ul is running. In that Windows account, choose [Quit Han-ul] from the tray and try again."
  LangString hanulRunning ${LANG_KOREAN} "실행 중인 한울이 있습니다. 해당 Windows 계정의 트레이에서 [한울 종료]를 선택한 뒤 다시 시도해 주세요."
  LangString hanulToolsInUse ${LANG_ENGLISH} "Codex or Claude is using Han-ul tools. Quit those programs and try again."
  LangString hanulToolsInUse ${LANG_KOREAN} "Codex 또는 Claude에서 한울 도구를 사용 중입니다. 해당 프로그램을 종료한 뒤 다시 시도하세요."
  LangString hanulFileInUse ${LANG_ENGLISH} "The Han-ul program file is still in use. Check whether Han-ul, Codex or Claude is running in another Windows account."
  LangString hanulFileInUse ${LANG_KOREAN} "한울 실행 파일이 아직 사용 중입니다. 다른 Windows 계정에서 한울, Codex 또는 Claude가 실행 중인지 확인해 주세요."
  LangString hanulCheckFailed ${LANG_ENGLISH} "Could not check whether the Han-ul files can be replaced. Try again or cancel the installation. ($R0)"
  LangString hanulCheckFailed ${LANG_KOREAN} "한울 설치 파일을 교체할 수 있는지 확인하지 못했습니다. 다시 시도하거나 설치를 취소해 주세요. ($R0)"
  LangString hanulUpdateTitle ${LANG_ENGLISH} "Han-ul Update"
  LangString hanulUpdateTitle ${LANG_KOREAN} "한울 업데이트"
  LangString hanulUpdateProgress ${LANG_ENGLISH} "Installing the new version. Please wait."
  LangString hanulUpdateProgress ${LANG_KOREAN} "새 버전을 설치하고 있습니다. 잠시 기다려 주세요."
  LangString hanulRemoveAllUsersFailed ${LANG_ENGLISH} "Could not remove the existing all-users installation of Han-ul. Approve the administrator request and install again. ($R0)"
  LangString hanulRemoveAllUsersFailed ${LANG_KOREAN} "기존 모든 사용자용 한울을 제거하지 못했습니다. 관리자 권한 요청을 승인하고 다시 설치해 주세요. ($R0)"
  LangString hanulAllUsersInstalled ${LANG_ENGLISH} "Han-ul is already installed for all users. Update it with [Everyone on this PC], or remove it in Windows Settings and install with [Only for me]."
  LangString hanulAllUsersInstalled ${LANG_KOREAN} "모든 사용자용 한울이 이미 설치되어 있습니다. [이 PC의 모든 사용자]로 업데이트하거나, Windows 설정에서 기존 설치를 제거한 뒤 [나만 사용]으로 설치해 주세요."
  LangString hanulInstallFailed ${LANG_ENGLISH} "Could not complete the installation."
  LangString hanulInstallFailed ${LANG_KOREAN} "설치를 완료하지 못했습니다."
  LangString hanulOpenWith ${LANG_ENGLISH} "Open with Han-ul"
  LangString hanulOpenWith ${LANG_KOREAN} "한울로 열기"
  LangString hanulTextFile ${LANG_ENGLISH} "Han-ul text file"
  LangString hanulTextFile ${LANG_KOREAN} "한울 텍스트 파일"
!macroend

# Native checks cover the normal shutdown path. PowerShell classifies running
# processes (including their command lines) and handles any ambiguous result.
!macro hanulNativePreflight
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  Push $R5
  StrCpy $R0 13
  StrCpy $R5 ""
  ${If} $R1 != ""
    StrCpy $R5 $R1 -1 1
  ${EndIf}
  ${Do}
    !ifndef BUILD_UNINSTALLER
      ${If} ${isUpdated}
      ${AndIf} ${FileExists} "$EXEPATH.hanul-exit"
        ClearErrors
        FileOpen $0 "$EXEPATH.hanul-exit" r
        ${If} ${Errors}
          ${ExitDo}
        ${EndIf}
        FileRead $0 $1
        FileClose $0
        IntFmt $2 "%u" $1
        ${If} $1 != $2
        ${OrIf} $1 == 0
          ${ExitDo}
        ${EndIf}
        # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
        System::Call 'kernel32::OpenProcess(i 0x101000, i 0, i r1) p.r0 ?e'
        Pop $2
        ${If} $0 == 0
          ${If} $2 != 87 # ERROR_INVALID_PARAMETER: PID no longer exists
            ${ExitDo}
          ${EndIf}
        ${Else}
          StrCpy $2 ${NSIS_MAX_STRLEN}
          System::Call 'kernel32::QueryFullProcessImageNameW(p r0, i 0, t.r1, *i r2) i.r3'
          ${If} $3 == 0
            System::Call 'kernel32::CloseHandle(p r0)'
            ${ExitDo}
          ${EndIf}
          StrCpy $3 0
          ${If} $1 == "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
          ${OrIf} $1 == $R5
            System::Call 'kernel32::WaitForSingleObject(p r0, i -1) i.r3'
          ${EndIf}
          System::Call 'kernel32::CloseHandle(p r0)'
          ${If} $3 != 0
            ${ExitDo}
          ${EndIf}
        ${EndIf}
        ClearErrors
        Delete "$EXEPATH.hanul-exit"
        ${If} ${Errors}
          ${ExitDo}
        ${EndIf}
      ${EndIf}
    !endif
    !insertmacro hanulInstallLog a "initiator wait complete"

    # PROCESSENTRY32W (32-bit NSIS): 9 DWORDs followed by WCHAR[260].
    System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p.r0'
    ${If} $0 == -1
      ${ExitDo}
    ${EndIf}
    System::Alloc 556
    Pop $1
    ${If} $1 == 0
      System::Call 'kernel32::CloseHandle(p r0)'
      ${ExitDo}
    ${EndIf}
    System::Call '*$1(i 556)'
    System::Call 'kernel32::Process32FirstW(p r0, p r1) i.r2 ?e'
    Pop $3
    ${While} $2 != 0
      System::Call '*$1(i,i,i.r5,i,i,i,i,i,i,&w260 .r4)'
      ${If} $4 == "${APP_EXECUTABLE_FILENAME}"
        System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r5) p.r6 ?e'
        Pop $7
        ${If} $6 == 0
          ${If} $7 != 87
            ${Break}
          ${EndIf}
        ${Else}
          StrCpy $7 ${NSIS_MAX_STRLEN}
          System::Call 'kernel32::QueryFullProcessImageNameW(p r6, i 0, t.r8, *i r7) i.r9'
          System::Call 'kernel32::CloseHandle(p r6)'
          ${If} $9 == 0
          ${OrIf} $8 == "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
          ${OrIf} $8 == $R5
            ${Break}
          ${EndIf}
        ${EndIf}
      ${EndIf}
      System::Call 'kernel32::Process32NextW(p r0, p r1) i.r2 ?e'
      Pop $3
    ${EndWhile}
    System::Free $1
    System::Call 'kernel32::CloseHandle(p r0)'
    ${If} $2 != 0
    ${OrIf} $3 != 18 # ERROR_NO_MORE_FILES
      ${ExitDo}
    ${EndIf}
    !insertmacro hanulInstallLog a "process scan complete"

    # Same exclusive write-open as the PowerShell File.Open check.
    ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      System::Call 'kernel32::CreateFileW(t "$INSTDIR\${APP_EXECUTABLE_FILENAME}", i 0x40000000, i 0, p 0, i 3, i 0x80, p 0) p.r0 ?e'
      Pop $2
      ${If} $0 == -1
        !insertmacro hanulInstallLog a "native installed executable lock check failed: win32=$2"
        ${ExitDo}
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p r0)'
    ${EndIf}
    ${If} $R5 != ""
    ${AndIf} ${FileExists} "$R5"
      System::Call 'kernel32::CreateFileW(t "$R5", i 0x40000000, i 0, p 0, i 3, i 0x80, p 0) p.r0 ?e'
      Pop $2
      ${If} $0 == -1
        !insertmacro hanulInstallLog a "native previous executable lock check failed: win32=$2"
        ${ExitDo}
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p r0)'
    ${EndIf}
    !insertmacro hanulInstallLog a "file lock check complete"
    StrCpy $R0 0
  ${LoopWhile} 0 == 1
  Pop $R5
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro hanulCheckInstallFiles
  InitPluginsDir
  File /oname=$PLUGINSDIR\check-install-files.ps1 "${BUILD_RESOURCES_DIR}\check-install-files.ps1"
  ${Do}
    StrCpy $R3 ""
    !ifndef BUILD_UNINSTALLER
      ${If} ${isUpdated}
        StrCpy $R3 `-UpdateExitFile "$EXEPATH.hanul-exit"`
      ${EndIf}
    !endif
    !insertmacro hanulInstallLog a "preflight start"
    !insertmacro hanulNativePreflight
    ${If} $R0 != 0
      !insertmacro hanulInstallLog a "native preflight fallback"
      !ifdef BUILD_UNINSTALLER
        nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\check-install-files.ps1" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" $R1 $R3`
        Pop $R0
      !else
        nsExec::ExecToStack `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\check-install-files.ps1" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" $R1 $R3`
        Pop $R0
        Pop $R4
        DetailPrint "$R4"
        !insertmacro hanulInstallLog a "$R4"
      !endif
    ${EndIf}
    !insertmacro hanulInstallLog a "preflight end code=$R0"
    ${If} $R0 == 0
      ${ExitDo}
    ${EndIf}
    !ifndef BUILD_UNINSTALLER
      ${If} ${Silent}
      ${AndIf} ${isUpdated}
        SetErrorLevel 1
        Quit
      ${EndIf}
    !endif
    ${Switch} $R0
      ${Case} 10
        StrCpy $R2 "$(hanulRunning)"
        ${Break}
      ${Case} 11
        StrCpy $R2 "$(hanulToolsInUse)"
        ${Break}
      ${Case} 12
        StrCpy $R2 "$(hanulFileInUse)"
        ${Break}
      ${Default}
        StrCpy $R2 "$(hanulCheckFailed)"
    ${EndSwitch}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$R2" IDRETRY +3
    SetErrorLevel 1
    Quit
  ${Loop}
!macroend

!macro customInit
  ${If} ${isUpdated}
  ${AndIf} ${isForceRun}
    SetSilent normal
    SetAutoClose true
  ${EndIf}
  # The updater's silent machine-wide elevation is decided after customInit.
  # Remove a legacy installation first, while still running as the original user.
  # A shown update migrates on the install-mode page (customInstallMode) so the progress window is visible.
  ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" "HanulInstallScope"
  ${IfNot} ${UAC_IsInnerInstance}
  ${AndIf} $hasPerMachineInstallation == "1"
  ${AndIf} $0 != "all"
    ${If} ${isUpdated}
      ${If} ${Silent}
        Call HanulMigrateMachineInstall
      ${EndIf}
    ${ElseIfNot} ${Silent}
      !insertmacro setInstallModePerUser
    ${EndIf}
  ${EndIf}
  # silent per-machine upgrades skip CHECK_APP_RUNNING in the elevated inner installer.
  ${If} ${Silent}
  ${AndIf} ${UAC_IsInnerInstance}
    Call HanulInstallPreflight
  ${EndIf}
!macroend

!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${If} ${isUpdated}
      # Install-mode page pre runs in the original (non-elevated) instance, before the elevation decision.
      ${IfNot} ${Silent}
      ${AndIf} $hasPerMachineInstallation == "1"
        ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" "HanulInstallScope"
        ${If} $0 != "all"
          Call HanulShowUpdateProgress
          Call HanulMigrateMachineInstall
        ${EndIf}
      ${EndIf}
      # Match the existing silent upgrade's machine-wide preference and elevation.
      ${If} $hasPerMachineInstallation == "1"
      ${OrIf} $installMode == "all"
        StrCpy $isForceMachineInstall "1"
      ${Else}
        StrCpy $isForceCurrentInstall "1"
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!macro customPageAfterChangeDir
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW HanulInstallPreflightOnPage
  Function HanulInstallPreflightOnPage
    ${If} ${isUpdated}
      Call HanulShowUpdateProgress
    ${EndIf}
    Call HanulInstallPreflight
  FunctionEnd
  Function HanulShowUpdateProgress
    SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:$(hanulUpdateTitle)"
    !insertmacro MUI_HEADER_TEXT "$(hanulUpdateTitle)" "$(hanulUpdateProgress)"
    ShowWindow $HWNDPARENT ${SW_SHOW}
    System::Call 'user32::UpdateWindow(p $HWNDPARENT)'
    !insertmacro hanulInstallLog a "installer progress shown"
  FunctionEnd
  Function HanulMigrateMachineInstall
    !insertmacro hanulInstallLog a "legacy machine installation migration start"
    InitPluginsDir
    SetOutPath $PLUGINSDIR
    File /oname=$PLUGINSDIR\check-install-files.ps1 "${BUILD_RESOURCES_DIR}\check-install-files.ps1"
    StrCpy $R3 ""
    ${If} ${isUpdated}
      StrCpy $R3 `-UpdateExitFile "$EXEPATH.hanul-exit"`
    ${EndIf}
    nsExec::ExecToStack `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\check-install-files.ps1" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" -MigrateMachineInstall -InstallKey "${INSTALL_REGISTRY_KEY}" -UninstallKey "${UNINSTALL_REGISTRY_KEY}" $R3`
    Pop $R0
    Pop $R4
    !insertmacro hanulInstallLog a "$R4"
    !insertmacro hanulInstallLog a "legacy removal exit code=$R0"
    ReadRegStr $R2 HKLM "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    ReadRegStr $R3 HKLM "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
    ${If} $R0 != 0
    ${OrIf} $R2 != ""
    ${OrIf} $R3 != ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(hanulRemoveAllUsersFailed)"
      SetErrorLevel 1
      Quit
    ${EndIf}
    StrCpy $hasPerMachineInstallation "0"
    StrCpy $hasPerUserInstallation "1"
    !insertmacro setInstallModePerUser
    !insertmacro hanulInstallLog a "legacy machine removal complete; installing per-user"
  FunctionEnd

  Function HanulInstallPreflight
    StrCpy $R1 ""
    ${If} $installMode == "all"
      ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
      ${If} $R1 != ""
        StrCpy $R1 `"$R1\${APP_EXECUTABLE_FILENAME}"`
      ${EndIf}
    ${Else}
      ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" "InstallLocation"
      ${If} $R0 != ""
        ReadRegStr $R2 HKLM "${INSTALL_REGISTRY_KEY}" "HanulInstallScope"
        ${If} $R2 != "all"
          Call HanulMigrateMachineInstall
          StrCpy $R0 ""
          StrCpy $R1 ""
        ${EndIf}
        ${If} $R0 != ""
          ${If} ${Silent}
          ${AndIf} ${isUpdated}
            !insertmacro hanulInstallLog a "preflight error: machine-wide installation already exists"
          ${Else}
            MessageBox MB_OK|MB_ICONEXCLAMATION "$(hanulAllUsersInstalled)"
          ${EndIf}
          SetErrorLevel 1
          Quit
        ${EndIf}
      ${EndIf}
    ${EndIf}
    !insertmacro hanulCheckInstallFiles
    !insertmacro hanulInstallLog a "file replacement start (old uninstall and extraction)"
  FunctionEnd
!macroend


# ===== 연결 프로그램(VS Code 방식) =====
# 텍스트·코드 형식의 OpenWithProgids에 한울 ProgID만 더해 Windows '연결 프로그램' 목록에 보이게 한다.
# 확장자의 기본값(기본 프로그램)은 건드리지 않는다. 파일·폴더 우클릭 '한울로 열기'도 넣는다. 제거할 때 모두 지운다.
!define HANUL_PROGID "Han-ul.File"
!macro hanulOpenWithAdd EXT
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${HANUL_PROGID}" ""
!macroend
!macro hanulOpenWithRemove EXT
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${HANUL_PROGID}"
  DeleteRegKey /ifempty SHCTX "Software\Classes\.${EXT}\OpenWithProgids"
  DeleteRegKey /ifempty SHCTX "Software\Classes\.${EXT}"
!macroend
!macro hanulContextMenuAdd KEY ARG
  WriteRegStr SHCTX "Software\Classes\${KEY}\shell\Han-ul" "" "$(hanulOpenWith)"
  WriteRegStr SHCTX "Software\Classes\${KEY}\shell\Han-ul" "Icon" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  WriteRegStr SHCTX "Software\Classes\${KEY}\shell\Han-ul\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "${ARG}"'
!macroend

!macro hanulRegisterOpenWith
  !insertmacro hanulInstallLog a "open-with registration start"
  WriteRegStr SHCTX "Software\Classes\${HANUL_PROGID}" "" "$(hanulTextFile)"
  WriteRegStr SHCTX "Software\Classes\${HANUL_PROGID}\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "Software\Classes\${HANUL_PROGID}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  !insertmacro hanulOpenWithAdd txt
  !insertmacro hanulOpenWithAdd md
  !insertmacro hanulOpenWithAdd markdown
  !insertmacro hanulOpenWithAdd log
  !insertmacro hanulOpenWithAdd ini
  !insertmacro hanulOpenWithAdd cfg
  !insertmacro hanulOpenWithAdd conf
  !insertmacro hanulOpenWithAdd toml
  !insertmacro hanulOpenWithAdd yaml
  !insertmacro hanulOpenWithAdd yml
  !insertmacro hanulOpenWithAdd json
  !insertmacro hanulOpenWithAdd jsonc
  !insertmacro hanulOpenWithAdd xml
  !insertmacro hanulOpenWithAdd csv
  !insertmacro hanulOpenWithAdd tsv
  !insertmacro hanulOpenWithAdd html
  !insertmacro hanulOpenWithAdd htm
  !insertmacro hanulOpenWithAdd css
  !insertmacro hanulOpenWithAdd scss
  !insertmacro hanulOpenWithAdd less
  !insertmacro hanulOpenWithAdd js
  !insertmacro hanulOpenWithAdd mjs
  !insertmacro hanulOpenWithAdd cjs
  !insertmacro hanulOpenWithAdd jsx
  !insertmacro hanulOpenWithAdd ts
  !insertmacro hanulOpenWithAdd tsx
  !insertmacro hanulOpenWithAdd vue
  !insertmacro hanulOpenWithAdd svelte
  !insertmacro hanulOpenWithAdd py
  !insertmacro hanulOpenWithAdd pyi
  !insertmacro hanulOpenWithAdd java
  !insertmacro hanulOpenWithAdd kt
  !insertmacro hanulOpenWithAdd kts
  !insertmacro hanulOpenWithAdd c
  !insertmacro hanulOpenWithAdd h
  !insertmacro hanulOpenWithAdd cpp
  !insertmacro hanulOpenWithAdd hpp
  !insertmacro hanulOpenWithAdd cc
  !insertmacro hanulOpenWithAdd cs
  !insertmacro hanulOpenWithAdd go
  !insertmacro hanulOpenWithAdd rs
  !insertmacro hanulOpenWithAdd rb
  !insertmacro hanulOpenWithAdd php
  !insertmacro hanulOpenWithAdd pl
  !insertmacro hanulOpenWithAdd lua
  !insertmacro hanulOpenWithAdd r
  !insertmacro hanulOpenWithAdd swift
  !insertmacro hanulOpenWithAdd dart
  !insertmacro hanulOpenWithAdd scala
  !insertmacro hanulOpenWithAdd sql
  !insertmacro hanulOpenWithAdd sh
  !insertmacro hanulOpenWithAdd bash
  !insertmacro hanulOpenWithAdd zsh
  !insertmacro hanulOpenWithAdd ps1
  !insertmacro hanulOpenWithAdd psm1
  !insertmacro hanulOpenWithAdd bat
  !insertmacro hanulOpenWithAdd cmd
  !insertmacro hanulOpenWithAdd gradle
  !insertmacro hanulOpenWithAdd properties
  !insertmacro hanulOpenWithAdd env
  !insertmacro hanulOpenWithAdd gitignore
  !insertmacro hanulOpenWithAdd gitattributes
  !insertmacro hanulOpenWithAdd editorconfig
  !insertmacro hanulOpenWithAdd dockerfile
  !insertmacro hanulOpenWithAdd tex
  !insertmacro hanulOpenWithAdd rst
  !insertmacro hanulContextMenuAdd "*" "%1"
  !insertmacro hanulContextMenuAdd "Directory" "%V"
  !insertmacro hanulContextMenuAdd "Directory\Background" "%V"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  !insertmacro hanulInstallLog a "open-with registration complete"
!macroend

!macro hanulUnregisterOpenWith
  !insertmacro hanulOpenWithRemove txt
  !insertmacro hanulOpenWithRemove md
  !insertmacro hanulOpenWithRemove markdown
  !insertmacro hanulOpenWithRemove log
  !insertmacro hanulOpenWithRemove ini
  !insertmacro hanulOpenWithRemove cfg
  !insertmacro hanulOpenWithRemove conf
  !insertmacro hanulOpenWithRemove toml
  !insertmacro hanulOpenWithRemove yaml
  !insertmacro hanulOpenWithRemove yml
  !insertmacro hanulOpenWithRemove json
  !insertmacro hanulOpenWithRemove jsonc
  !insertmacro hanulOpenWithRemove xml
  !insertmacro hanulOpenWithRemove csv
  !insertmacro hanulOpenWithRemove tsv
  !insertmacro hanulOpenWithRemove html
  !insertmacro hanulOpenWithRemove htm
  !insertmacro hanulOpenWithRemove css
  !insertmacro hanulOpenWithRemove scss
  !insertmacro hanulOpenWithRemove less
  !insertmacro hanulOpenWithRemove js
  !insertmacro hanulOpenWithRemove mjs
  !insertmacro hanulOpenWithRemove cjs
  !insertmacro hanulOpenWithRemove jsx
  !insertmacro hanulOpenWithRemove ts
  !insertmacro hanulOpenWithRemove tsx
  !insertmacro hanulOpenWithRemove vue
  !insertmacro hanulOpenWithRemove svelte
  !insertmacro hanulOpenWithRemove py
  !insertmacro hanulOpenWithRemove pyi
  !insertmacro hanulOpenWithRemove java
  !insertmacro hanulOpenWithRemove kt
  !insertmacro hanulOpenWithRemove kts
  !insertmacro hanulOpenWithRemove c
  !insertmacro hanulOpenWithRemove h
  !insertmacro hanulOpenWithRemove cpp
  !insertmacro hanulOpenWithRemove hpp
  !insertmacro hanulOpenWithRemove cc
  !insertmacro hanulOpenWithRemove cs
  !insertmacro hanulOpenWithRemove go
  !insertmacro hanulOpenWithRemove rs
  !insertmacro hanulOpenWithRemove rb
  !insertmacro hanulOpenWithRemove php
  !insertmacro hanulOpenWithRemove pl
  !insertmacro hanulOpenWithRemove lua
  !insertmacro hanulOpenWithRemove r
  !insertmacro hanulOpenWithRemove swift
  !insertmacro hanulOpenWithRemove dart
  !insertmacro hanulOpenWithRemove scala
  !insertmacro hanulOpenWithRemove sql
  !insertmacro hanulOpenWithRemove sh
  !insertmacro hanulOpenWithRemove bash
  !insertmacro hanulOpenWithRemove zsh
  !insertmacro hanulOpenWithRemove ps1
  !insertmacro hanulOpenWithRemove psm1
  !insertmacro hanulOpenWithRemove bat
  !insertmacro hanulOpenWithRemove cmd
  !insertmacro hanulOpenWithRemove gradle
  !insertmacro hanulOpenWithRemove properties
  !insertmacro hanulOpenWithRemove env
  !insertmacro hanulOpenWithRemove gitignore
  !insertmacro hanulOpenWithRemove gitattributes
  !insertmacro hanulOpenWithRemove editorconfig
  !insertmacro hanulOpenWithRemove dockerfile
  !insertmacro hanulOpenWithRemove tex
  !insertmacro hanulOpenWithRemove rst
  DeleteRegKey SHCTX "Software\Classes\${HANUL_PROGID}"
  DeleteRegKey SHCTX "Software\Classes\*\shell\Han-ul"
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\Han-ul"
  DeleteRegKey SHCTX "Software\Classes\Directory\Background\shell\Han-ul"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  # 실제 제거와 설치 범위 이전(예전 HKLM 제거기는 --updated 없이 실행)에서만 지운다.
  # 업데이트는 새 설치가 다시 등록하므로 지우지 않는다(교체 실패로 복구될 때 등록이 사라지지 않게).
  ${IfNot} ${isUpdated}
    !insertmacro hanulUnregisterOpenWith
  ${EndIf}
!macroend

!macro customInstall
  !insertmacro hanulInstallLog a "file replacement complete"
  # electron-builder has already written DisplayVersion in this install scope.
  ReadRegStr $0 SHCTX "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
  ${If} $0 != "${VERSION}"
    !insertmacro hanulInstallLog a "uninstall registration error: DisplayVersion=$0 expected=${VERSION}"
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(hanulInstallFailed)"
    SetErrorLevel 1
    Quit
  ${EndIf}
  !insertmacro hanulInstallLog a "uninstall registration complete: mode=$installMode version=$0"
  !insertmacro hanulRegisterOpenWith
  ${If} $installMode == "all"
    ClearErrors
    WriteRegStr HKLM "${INSTALL_REGISTRY_KEY}" "HanulInstallScope" "all"
    ${If} ${Errors}
      !insertmacro hanulInstallLog a "machine installation scope registration failed"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(hanulInstallFailed)"
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${EndIf}
  # Stable Electron AppUserModelId: keep an existing login item enabled at the new path.
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
  ${If} $0 != ""
  ${AndIf} $installMode == "CurrentUser"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --hanul-login'
    !insertmacro hanulInstallLog a "login item path refreshed"
  ${EndIf}
  ${If} ${isUpdated}
    ${AndIf} ${isForceRun}
    HideWindow
    !insertmacro hanulInstallLog a "installer progress hidden"
    !insertmacro hanulInstallLog a "installation complete, restarting app"
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--updated"
  ${Else}
    !insertmacro hanulInstallLog a "installation complete"
  ${EndIf}
!macroend

!macro customFinishPage
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_FINISH
!macroend

!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    StrCpy $R1 ""
    !insertmacro hanulCheckInstallFiles
  !else
    ${If} ${Silent}
      Call HanulInstallPreflight
    ${EndIf}
  !endif
!macroend

# ===== 미리 설치 교체 모드 =====
!define hanulReplaceLog `!insertmacro hanulReplaceLogCall`
!macro hanulReplaceLogCall MESSAGE
  Push `${MESSAGE}`
  Call HanulReplaceLog
!macroend
# --replace-staged=<상태 파일>로 실행되면 화면 없이 Han-ul.new에서 바뀐 파일만 Han-ul로 옮기고 결과를 상태 파일에 남긴다.
# 바뀐 파일 목록(hanul-stage-changes)은 미리 설치(--stage)가 만들고, 교체를 시작하면 Han-ul.old\hanul-replacing으로 옮겨 진행 중 표시로 쓴다.
# GUI 프로그램(NSIS)이라 콘솔 없이 부모(한울) 종료 뒤에도 실행된다. installer.nsi의 .onInit 앞에서 넣는다.
!macro hanulReplaceStagedFunctions
  Var hanulReplaceState
  Var hanulReplaceLog
  Var hanulReplaceLive
  Var hanulReplaceVersion
  Var hanulReplaceKey
  Var hanulReplacePhase
  Var hanulReplaceReason
  Var hanulReplaceStart
  Var hanulReplaceMutex
  Var hanulReplaceOwned
  Var hanulReplaceRecover
  Var hanulReplaceProbe
  Var hanulReplaceRestart
  Var hanulReplaceOldVersion
  Var hanulReplaceFound
  Var hanulReplaceOk
  Var hanulReplaceHolders
  Var hanulReplaceMoveError
  Var hanulReplaceBackup
  Var hanulChangesNew
  Var hanulChangesLive
  Var hanulChangesHandle
  Var hanulChangesReplace
  Var hanulChangesDelete
  Var hanulChangesFailed

  # 실제 시각(UTC)과 시작 후 경과 ms를 replace-install.log(UTF-16LE)에 한 줄 남긴다.
  Function HanulReplaceLog
    Exch $9
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    Push $8
    Push $R8
    System::Call 'kernel32::GetTickCount64() l .r0'
    System::Int64Op $0 - $hanulReplaceStart
    Pop $R8
    System::Alloc 16
    Pop $1
    System::Call 'kernel32::GetSystemTime(p r1)'
    !insertmacro hanulFormatSystemTime
    System::Free $1
    ClearErrors
    FileOpen $1 $hanulReplaceLog a
    ${IfNot} ${Errors}
      FileSeek $1 0 END $3
      ${If} $3 == 0
        FileWriteWord $1 0xFEFF
      ${EndIf}
      FileWriteUTF16LE $1 "$2 | $R8 ms | $9$\r$\n"
      FileClose $1
    ${EndIf}
    ClearErrors
    Pop $R8
    Pop $8
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
    Pop $9
  FunctionEnd

  Function HanulJsonEscape
    Exch $0
    Push $1
    Push $2
    Push $3
    StrCpy $1 ""
    StrCpy $3 0
    ${Do}
      StrCpy $2 $0 1 $3
      ${If} $2 == ""
        ${ExitDo}
      ${ElseIf} $2 == "\"
        StrCpy $2 "\\"
      ${ElseIf} $2 == '"'
        StrCpy $2 '\"'
      ${EndIf}
      StrCpy $1 "$1$2"
      IntOp $3 $3 + 1
    ${Loop}
    StrCpy $0 $1
    Pop $3
    Pop $2
    Pop $1
    Exch $0
  FunctionEnd

  # 앱과 같은 상태 파일(JSON)을 임시 파일에 쓰고 MoveFileExW로 바꾼다. 결과는 $hanulReplaceOk(1/0).
  Function HanulReplaceSave
    Push $6
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    StrCpy $hanulReplaceOk 0
    Push $hanulReplaceLive
    Call HanulJsonEscape
    Pop $1
    Push $hanulReplaceKey
    Call HanulJsonEscape
    Pop $2
    Push $hanulReplaceVersion
    Call HanulJsonEscape
    Pop $3
    Push $hanulReplaceReason
    Call HanulJsonEscape
    Pop $4
    Push $EXEPATH
    Call HanulJsonEscape
    Pop $5
    Push $hanulReplaceHolders
    Call HanulJsonEscape
    Pop $6
    ClearErrors
    FileOpen $0 "$hanulReplaceState.tmp" w
    ${If} ${Errors}
      ${hanulReplaceLog} "state save failed: temporary file open"
    ${Else}
      FileWriteWord $0 0xFEFF
      FileWriteUTF16LE $0 '{"installDir":"$1","registryKey":"$2","version":"$3","phase":"$hanulReplacePhase","reason":"$4","installerPath":"$5","holders":"$6"}'
      FileClose $0
      ${If} ${Errors}
        ${hanulReplaceLog} "state save failed: temporary file write"
      ${Else}
        # MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH: 한 번에 바꾼다(ReplaceFileW는 방금 쓴 파일을 다른 프로그램이 열고 있으면 1175로 실패).
        System::Call 'kernel32::MoveFileExW(w "$hanulReplaceState.tmp", w "$hanulReplaceState", i 9) i.r0 ?e'
        Pop $1
        ${If} $0 == 0
          Delete "$hanulReplaceState.tmp"
          ${hanulReplaceLog} "state save failed: win32=$1"
        ${Else}
          StrCpy $hanulReplaceOk 1
          ${hanulReplaceLog} "$hanulReplacePhase $hanulReplaceReason"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
    Pop $6
  FunctionEnd

  # 설치 폴더의 Han-ul.exe로 실행 중인 프로세스(앱·hanul-mcp 연결기 포함) PID를 $hanulReplaceFound에 둔다(없으면 0).
  # 프로세스를 열 수 없거나 목록을 끝까지 읽지 못하면 사용 중으로 본다.
  # 종료 코드가 정해진 프로세스는 이미 끝났거나 끝나는 중이므로(이때 경로를 읽지 못할 수 있음) 핸들로 마저 기다리고 실행 중으로 보지 않는다.
  Function HanulReplaceFindRunning
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    Push $8
    Push $9
    StrCpy $hanulReplaceFound 0
    System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p.r0 ?e'
    Pop $3
    ${If} $0 == -1
      StrCpy $hanulReplaceFound "unknown (snapshot win32=$3)"
    ${Else}
      # PROCESSENTRY32W (32-bit NSIS): 9 DWORDs followed by WCHAR[260].
      System::Alloc 556
      Pop $1
      System::Call '*$1(i 556)'
      System::Call 'kernel32::Process32FirstW(p r0, p r1) i.r2 ?e'
      Pop $3
      ${While} $2 != 0
        System::Call '*$1(i,i,i.r5,i,i,i,i,i,i,&w260 .r4)'
        ${If} $4 == "${APP_EXECUTABLE_FILENAME}"
          # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
          System::Call 'kernel32::OpenProcess(i 0x101000, i 0, i r5) p.r6 ?e'
          Pop $7
          ${If} $6 == 0
            ${If} $7 != 87 # ERROR_INVALID_PARAMETER: already exited
              StrCpy $hanulReplaceFound "$5 (open win32=$7)"
              ${Break}
            ${EndIf}
          ${Else}
            StrCpy $7 ${NSIS_MAX_STRLEN}
            System::Call 'kernel32::QueryFullProcessImageNameW(p r6, i 0, w.r8, *i r7) i.r9'
            ${If} $9 == 0
            ${OrIf} $8 == "$hanulReplaceLive\${APP_EXECUTABLE_FILENAME}"
              StrCpy $7 -1
              System::Call 'kernel32::GetExitCodeProcess(p r6, *i .r8) i.r9'
              ${If} $9 != 0
              ${AndIf} $8 != 259 # STILL_ACTIVE
                System::Call 'kernel32::WaitForSingleObject(p r6, i -1) i.r7'
                ${hanulReplaceLog} "process $5 already exited: result=$7"
              ${EndIf}
              ${If} $7 != 0
                System::Call 'kernel32::CloseHandle(p r6)'
                StrCpy $hanulReplaceFound $5
                ${Break}
              ${EndIf}
            ${EndIf}
            System::Call 'kernel32::CloseHandle(p r6)'
          ${EndIf}
        ${EndIf}
        System::Call 'kernel32::Process32NextW(p r0, p r1) i.r2 ?e'
        Pop $3
      ${EndWhile}
      System::Free $1
      System::Call 'kernel32::CloseHandle(p r0)'
      ${If} $hanulReplaceFound == 0
      ${AndIf} $3 != 18 # ERROR_NO_MORE_FILES
        StrCpy $hanulReplaceFound "unknown (process list win32=$3)"
      ${EndIf}
    ${EndIf}
    Pop $9
    Pop $8
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  # PID $5가 Electron 하위 프로세스인지 $R5(1/0)에 둔다. $1: 실행 파일 경로.
  # Chromium은 하위 프로세스를 항상 "<실행 파일>" --type=<종류>로 띄운다. ELECTRON_RUN_AS_NODE로 뜬 연결기·CLI는 첫 인자가 스크립트나 -e다.
  # 명령줄은 WMI Win32_Process.CommandLine으로 읽는다. 읽지 못하면 하위 프로세스로 보지 않는다(끝나는 중이면 HanulReplaceFindRunning이 마저 기다린다).
  Function HanulReplaceIsElectronChild
    Push $0
    Push $2
    Push $3
    Push $4
    Push $7
    Push $8
    Push $9
    StrCpy $R5 0
    StrCpy $8 ""
    StrCpy $9 '"$1" --type='
    # IWbemLocator
    System::Call 'ole32::CoCreateInstance(g "{4590F811-1D3A-11D0-891F-00AA004B2E24}", p 0, i 1, g "{DC12A687-737F-11CF-884D-00AA004B2E24}", *p .r0) i.r3'
    ${If} $3 == 0
      System::Call 'oleaut32::SysAllocString(w "ROOT\CIMV2") p.r4'
      # IWbemLocator::ConnectServer → IWbemServices
      System::Call '$0->3(p r4, p 0, p 0, p 0, i 0, p 0, p 0, *p .r2) i.r3'
      System::Call 'oleaut32::SysFreeString(p r4)'
      ${If} $3 == 0
        # RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE, RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE
        System::Call 'ole32::CoSetProxyBlanket(p r2, i 10, i 0, p 0, i 3, i 3, p 0, i 0) i.r3'
        ${If} $3 == 0
          StrCpy $7 'Win32_Process.Handle="$5"'
          System::Call 'oleaut32::SysAllocString(w r7) p.r4'
          # IWbemServices::GetObject → IWbemClassObject
          System::Call '$2->6(p r4, i 0, p 0, *p .r7, p 0) i.r3'
          System::Call 'oleaut32::SysFreeString(p r4)'
          ${If} $3 == 0
            System::Alloc 16 # VARIANT
            Pop $4
            System::Call 'oleaut32::VariantInit(p r4)'
            # IWbemClassObject::Get
            System::Call '$7->4(w "CommandLine", i 0, p r4, p 0, p 0) i.r3'
            System::Call '$7->2()'
            ${If} $3 == 0
              System::Call '*$4(&i2 .r3, &i6, p .r7)'
              ${If} $3 == 8 # VT_BSTR
                StrLen $3 $9
                IntOp $3 $3 + 1
                System::Call 'kernel32::lstrcpynW(w .r8, p r7, i r3)'
              ${EndIf}
              StrCpy $3 0
            ${EndIf}
            System::Call 'oleaut32::VariantClear(p r4)'
            System::Free $4
          ${EndIf}
        ${EndIf}
        System::Call '$2->2()'
      ${EndIf}
      System::Call '$0->2()'
    ${EndIf}
    ${If} $8 == $9
      StrCpy $R5 1
    ${ElseIf} $8 == ""
      ${hanulReplaceLog} "process $5 command line not read: result=$3"
    ${EndIf}
    Pop $9
    Pop $8
    Pop $7
    Pop $4
    Pop $3
    Pop $2
    Pop $0
  FunctionEnd

  # 끝난 본체(PID $0, 실행 파일 $1)가 띄운 Electron 하위 프로세스가 끝날 때까지 핸들로 기다린다.
  # Electron은 하위 프로세스를 모두 본체가 직접 띄우므로 직계 자식만 본다. 나머지 Han-ul.exe는 HanulReplaceFindRunning이 판정한다.
  # PID 재사용은 생성 시각으로 거른다. $2(본체 핸들)를 쥔 동안은 본체 PID가 재사용되지 않으므로 본체 생성 뒤 ~ 목록을 읽기 전에 생긴 것만,
  # 본체가 이미 사라졌으면($2=0) 본체가 띄운 이 설치 프로그램보다 먼저 생긴 것만 본체의 자식으로 본다.
  Function HanulReplaceWaitChildren
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    Push $8
    Push $9
    Push $R3
    Push $R4
    Push $R5
    StrCpy $R3 0
    ${If} $2 != 0
      System::Call 'kernel32::GetProcessTimes(p r2, *l .R3, *l, *l, *l) i.r3'
      System::Call 'kernel32::GetSystemTimePreciseAsFileTime(*l .R4)'
    ${Else}
      System::Call 'kernel32::GetProcessTimes(p -1, *l .R4, *l, *l, *l) i.r3'
    ${EndIf}
    StrCpy $6 -1
    ${If} $3 != 0
      System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p.r6'
    ${EndIf}
    ${If} $6 == -1
      ${hanulReplaceLog} "child process list not read"
    ${Else}
      StrCpy $7 $6
      System::Alloc 556
      Pop $8
      System::Call '*$8(i 556)'
      System::Call 'kernel32::Process32FirstW(p r7, p r8) i.r9'
      ${While} $9 != 0
        System::Call '*$8(i,i,i.r5,i,i,i,i.r3,i,i,&w260 .r4)'
        ${If} $4 == "${APP_EXECUTABLE_FILENAME}"
        ${AndIf} $3 == $0
          System::Call 'kernel32::OpenProcess(i 0x101000, i 0, i r5) p.r6'
          ${If} $6 != 0
            StrCpy $3 ${NSIS_MAX_STRLEN}
            System::Call 'kernel32::QueryFullProcessImageNameW(p r6, i 0, w.r4, *i r3) i.r3'
            ${If} $3 != 0
            ${AndIf} $4 == $1
              System::Call 'kernel32::GetProcessTimes(p r6, *l .r4, *l, *l, *l) i.r3'
              ${If} $3 != 0
                System::Int64Op $4 >= $R3
                Pop $3
                ${If} $3 != 0
                  System::Int64Op $4 <= $R4
                  Pop $3
                ${EndIf}
              ${EndIf}
              ${If} $3 != 0
                Call HanulReplaceIsElectronChild
                ${If} $R5 == 1
                  ${hanulReplaceLog} "child process $5 wait start"
                  System::Call 'kernel32::WaitForSingleObject(p r6, i -1) i.r3'
                  ${hanulReplaceLog} "child process $5 wait complete: result=$3"
                ${EndIf}
              ${EndIf}
            ${EndIf}
            System::Call 'kernel32::CloseHandle(p r6)'
          ${EndIf}
        ${EndIf}
        System::Call 'kernel32::Process32NextW(p r7, p r8) i.r9'
      ${EndWhile}
      System::Free $8
      System::Call 'kernel32::CloseHandle(p r7)'
    ${EndIf}
    Pop $R5
    Pop $R4
    Pop $R3
    Pop $9
    Pop $8
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
  FunctionEnd

  # PID($0)의 실행 파일이 $1이면 프로세스 핸들로 끝날 때까지 기다린다(시간 제한·재시도 없음).
  # $1이 한울이면 이어서 본체가 띄운 하위 프로세스도 기다린다.
  Function HanulReplaceWaitProcess
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    StrCpy $6 0 # 본체가 끝난 것을 확인했으면 1
    # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    System::Call 'kernel32::OpenProcess(i 0x101000, i 0, i r0) p.r2 ?e'
    Pop $3
    ${If} $2 == 0
      ${hanulReplaceLog} "process $0 not open: win32=$3"
      ${If} $3 == 87 # ERROR_INVALID_PARAMETER: already exited
        StrCpy $6 1
      ${EndIf}
    ${Else}
      StrCpy $4 ${NSIS_MAX_STRLEN}
      System::Call 'kernel32::QueryFullProcessImageNameW(p r2, i 0, w.r3, *i r4) i.r5'
      ${If} $5 != 0
      ${AndIf} $3 == $1
        ${hanulReplaceLog} "process $0 wait start"
        System::Call 'kernel32::WaitForSingleObject(p r2, i -1) i.r5'
        ${hanulReplaceLog} "process $0 wait complete: result=$5"
        ${If} $5 == 0
          StrCpy $6 1
        ${EndIf}
      ${Else}
        ${If} $5 != 0
          ${hanulReplaceLog} "process $0 is another program: $3"
          StrCpy $6 1
        ${Else}
          # 끝났거나 끝나는 중인 프로세스는 경로를 읽지 못한다. 종료 코드가 정해졌으면 마저 끝날 때까지 기다린다.
          System::Call 'kernel32::GetExitCodeProcess(p r2, *i .r4) i.r5'
          ${If} $5 != 0
          ${AndIf} $4 != 259 # STILL_ACTIVE
            System::Call 'kernel32::WaitForSingleObject(p r2, i -1) i.r5'
            ${hanulReplaceLog} "process $0 already exited: result=$5"
            ${If} $5 == 0
              StrCpy $6 1
            ${EndIf}
          ${Else}
            ${hanulReplaceLog} "process $0 path not read"
          ${EndIf}
        ${EndIf}
        # 이 PID가 본체였는지 확인할 수 없으므로 본체 핸들로 쓰지 않는다.
        System::Call 'kernel32::CloseHandle(p r2)'
        StrCpy $2 0
      ${EndIf}
    ${EndIf}
    ${If} $6 == 1
    ${AndIf} $1 == "$hanulReplaceLive\${APP_EXECUTABLE_FILENAME}"
      Call HanulReplaceWaitChildren
    ${EndIf}
    ${If} $2 != 0
      System::Call 'kernel32::CloseHandle(p r2)'
    ${EndIf}
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
  FunctionEnd

  # 진단 기록용: 옮기지 못한 파일($0)을 Windows Restart Manager에 등록해 파일을 연 프로세스를 찾는다(프로세스 종료 없음).
  # 결과: $hanulReplaceHolders(찾은 프로세스 "이름 (pid N, 종류)" 목록), $R0(실패 이유에 붙일 문구).
  Function HanulReplaceFindHolders
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    Push $8
    Push $9
    Push $R1
    Push $R2
    Push $R3
    StrCpy $hanulReplaceHolders ""
    System::Call 'kernel32::GetTickCount64() l .r9'
    # CCH_RM_SESSION_KEY + 1 WCHARs
    System::Alloc 66
    Pop $1
    System::Call 'rstrtmgr::RmStartSession(*i .r2, i 0, p r1) i.r3'
    System::Free $1
    ${If} $3 != 0
      StrCpy $R0 "Restart Manager start failed (win32=$3)"
    ${Else}
      System::Call '*(&w${NSIS_MAX_STRLEN} r0) p.r7'
      System::Call '*(p r7) p.r8'
      System::Call 'rstrtmgr::RmRegisterResources(i r2, i 1, p r8, i 0, p 0, i 0, p 0) i.r3'
      System::Free $8
      System::Free $7
      ${hanulReplaceLog} "restart manager registered: $0, error=$3"
      # RM_PROCESS_INFO는 668바이트. 16개 자리로 한 번만 읽는다(넘치면 ERROR_MORE_DATA로 개수만 남긴다).
      System::Alloc 10688
      Pop $6
      System::Call 'rstrtmgr::RmGetList(i r2, *i .r4, *i 16 r5, p r6, *i .r7) i.r3'
      ${If} $3 == 234
        StrCpy $R0 "$4 processes are using the file (more than 16, names not read)"
      ${ElseIf} $3 != 0
        StrCpy $R0 "Restart Manager list failed (win32=$3)"
      ${Else}
        StrCpy $1 0
        ${While} $1 < $5
          IntOp $8 $1 * 668
          IntOp $8 $6 + $8
          System::Call '*$8(i .r7, i, i, &w256 .R1, &w64, i .R2)'
          ${If} $R2 == 1
            StrCpy $R3 "window"
          ${ElseIf} $R2 == 2
            StrCpy $R3 "window"
          ${ElseIf} $R2 == 3
            StrCpy $R3 "service"
          ${ElseIf} $R2 == 4
            StrCpy $R3 "Explorer"
          ${ElseIf} $R2 == 5
            StrCpy $R3 "console"
          ${ElseIf} $R2 == 1000
            StrCpy $R3 "system"
          ${Else}
            StrCpy $R3 "unknown"
          ${EndIf}
          ${If} $hanulReplaceHolders != ""
            StrCpy $hanulReplaceHolders "$hanulReplaceHolders, "
          ${EndIf}
          StrCpy $hanulReplaceHolders "$hanulReplaceHolders$R1 (pid $7, $R3)"
          IntOp $1 $1 + 1
        ${EndWhile}
        ${If} $hanulReplaceHolders == ""
          StrCpy $R0 "Restart Manager found no process using the file"
        ${Else}
          StrCpy $R0 "file in use by $hanulReplaceHolders"
        ${EndIf}
      ${EndIf}
      System::Free $6
      System::Call 'rstrtmgr::RmEndSession(i r2)'
    ${EndIf}
    System::Call 'kernel32::GetTickCount64() l .r1'
    System::Int64Op $1 - $9
    Pop $1
    ${hanulReplaceLog} "restart manager result ($1 ms): $R0"
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $9
    Pop $8
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
  FunctionEnd

  # 두 파일($0, $1)의 내용이 같으면 $2에 1, 다르거나 읽을 수 없으면 0.
  Function HanulFilesEqual
    Push $3
    Push $4
    Push $5
    Push $6
    Push $7
    Push $8
    Push $9
    StrCpy $2 0
    ClearErrors
    FileOpen $3 $0 r
    ${IfNot} ${Errors}
      FileOpen $4 $1 r
      ${IfNot} ${Errors}
        FileSeek $3 0 END $5
        FileSeek $4 0 END $6
        ${If} $5 == $6
          FileSeek $3 0 SET
          FileSeek $4 0 SET
          System::Alloc 1048576
          Pop $7
          System::Alloc 1048576
          Pop $8
          ${Do}
            System::Call 'kernel32::ReadFile(p r3, p r7, i 1048576, *i .r5, p 0) i.r9'
            ${If} $9 == 0
              ${ExitDo}
            ${EndIf}
            System::Call 'kernel32::ReadFile(p r4, p r8, i 1048576, *i .r6, p 0) i.r9'
            ${If} $9 == 0
            ${OrIf} $5 != $6
              ${ExitDo}
            ${EndIf}
            ${If} $5 == 0
              StrCpy $2 1
              ${ExitDo}
            ${EndIf}
            System::Call 'ntdll::RtlCompareMemory(p r7, p r8, p r5) p.r9'
            ${If} $9 != $5
              ${ExitDo}
            ${EndIf}
          ${Loop}
          System::Free $8
          System::Free $7
        ${EndIf}
        FileClose $4
      ${EndIf}
      FileClose $3
    ${EndIf}
    ClearErrors
    Pop $9
    Pop $8
    Pop $7
    Pop $6
    Pop $5
    Pop $4
    Pop $3
  FunctionEnd

  # Locate 콜백: 새 폴더의 파일($R9)이 현재 설치본에 없거나 다르면 R(교체)로 적는다.
  Function HanulChangesAddNew
    Push $0
    Push $1
    Push $2
    Push $3
    StrLen $3 "$hanulChangesNew\"
    StrCpy $3 $R9 "" $3
    StrCpy $0 $3 12
    ${If} $0 != "hanul-stage-"
      StrCpy $0 $R9
      StrCpy $1 "$hanulChangesLive\$3"
      Call HanulFilesEqual
      ${If} $2 != 1
        IntOp $hanulChangesReplace $hanulChangesReplace + 1
        FileWriteUTF16LE $hanulChangesHandle "R|$3$\r$\n"
        ${If} ${Errors}
          StrCpy $hanulChangesFailed 1
        ${EndIf}
      ${EndIf}
    ${EndIf}
    Pop $3
    Pop $2
    Pop $1
    Pop $0
    Push ""
  FunctionEnd

  # Locate 콜백: 현재 설치본의 파일($R9)이 새 버전에 없으면 D(삭제)로 적는다.
  Function HanulChangesAddOld
    Push $0
    Push $3
    StrLen $3 "$hanulChangesLive\"
    StrCpy $3 $R9 "" $3
    StrCpy $0 $3 12
    ${If} $0 == "hanul-stage-"
    ${OrIfNot} ${FileExists} "$hanulChangesNew\$3"
      IntOp $hanulChangesDelete $hanulChangesDelete + 1
      FileWriteUTF16LE $hanulChangesHandle "D|$3$\r$\n"
      ${If} ${Errors}
        StrCpy $hanulChangesFailed 1
      ${EndIf}
    ${EndIf}
    Pop $3
    Pop $0
    Push ""
  FunctionEnd

  # 목록을 만든 뒤 설치본이 바뀌었는지 알아보는 값(실행 파일과 app.asar의 수정 시각)을 $0에 둔다.
  Function HanulChangesBase
    Push $1
    Push $2
    Push $3
    Push $4
    StrCpy $1 ""
    StrCpy $2 ""
    StrCpy $3 ""
    StrCpy $4 ""
    GetFileTime "$hanulChangesLive\${APP_EXECUTABLE_FILENAME}" $1 $2
    GetFileTime "$hanulChangesLive\resources\app.asar" $3 $4
    ClearErrors
    StrCpy $0 "$1:$2:$3:$4"
    Pop $4
    Pop $3
    Pop $2
    Pop $1
  FunctionEnd

  # $hanulChangesNew와 $hanulChangesLive를 비교해 바뀐 파일 목록을 만든다. 형식: 버전, 기준 값, R|경로·D|경로, 끝 표시 E. 결과는 $hanulReplaceOk.
  Function HanulBuildChanges
    Push $0
    StrCpy $hanulReplaceOk 0
    StrCpy $hanulChangesReplace 0
    StrCpy $hanulChangesDelete 0
    ClearErrors
    StrCpy $hanulChangesFailed 0
    FileOpen $hanulChangesHandle "$hanulChangesNew\hanul-stage-changes" w
    ${IfNot} ${Errors}
      Call HanulChangesBase
      FileWriteUTF16LE $hanulChangesHandle "$hanulReplaceVersion$\r$\n$0$\r$\n"
      ${If} ${Errors}
        StrCpy $hanulChangesFailed 1
      ${EndIf}
      ${Locate} "$hanulChangesNew" "/L=F" "HanulChangesAddNew"
      ${If} ${Errors}
        StrCpy $hanulChangesFailed 1
      ${EndIf}
      # 첫 미리 설치에는 비교할 설치 폴더가 없을 수 있다.
      ${If} ${FileExists} "$hanulChangesLive\*.*"
        ${Locate} "$hanulChangesLive" "/L=F" "HanulChangesAddOld"
        ${If} ${Errors}
          StrCpy $hanulChangesFailed 1
        ${EndIf}
      ${EndIf}
      ClearErrors
      FileWriteUTF16LE $hanulChangesHandle "E$\r$\n"
      ${IfNot} ${Errors}
      ${AndIf} $hanulChangesFailed == 0
        StrCpy $hanulReplaceOk 1
      ${EndIf}
      FileClose $hanulChangesHandle
    ${EndIf}
    ClearErrors
    Pop $0
  FunctionEnd

  # 미리 만든 목록이 끝까지 있고 그 뒤 설치본이 그대로면 $hanulReplaceOk에 1.
  Function HanulCheckChanges
    Push $0
    Push $1
    Push $2
    Push $3
    StrCpy $hanulReplaceOk 0
    StrCpy $hanulChangesReplace 0
    StrCpy $hanulChangesDelete 0
    ClearErrors
    FileOpen $1 "$hanulChangesNew\hanul-stage-changes" r
    ${IfNot} ${Errors}
      FileReadUTF16LE $1 $2
      FileReadUTF16LE $1 $3
      Call HanulChangesBase
      ${If} $2 == "$hanulReplaceVersion$\r$\n"
      ${AndIf} $3 == "$0$\r$\n"
        ${Do}
          ClearErrors
          FileReadUTF16LE $1 $2
          ${If} ${Errors}
            ${ExitDo}
          ${EndIf}
          StrCpy $3 $2 2
          ${If} $3 == "R|"
            IntOp $hanulChangesReplace $hanulChangesReplace + 1
          ${ElseIf} $3 == "D|"
            IntOp $hanulChangesDelete $hanulChangesDelete + 1
          ${ElseIf} $2 == "E$\r$\n"
            StrCpy $hanulReplaceOk 1
            ${ExitDo}
          ${EndIf}
        ${Loop}
      ${EndIf}
      FileClose $1
    ${EndIf}
    ClearErrors
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  # 파일 하나를 $0에서 $1로 옮긴다. 다른 프로그램이 잡고 있으면(5·32·33) 5초 뒤 한 번만 다시 시도한다.
  # 결과는 $hanulReplaceOk와 $hanulReplaceMoveError.
  Function HanulReplaceMove
    Push $2
    StrCpy $hanulReplaceOk 0
    ${GetParent} $1 $2
    CreateDirectory $2
    System::Call 'kernel32::MoveFileExW(w r0, w r1, i 0) i.r2 ?e'
    Pop $hanulReplaceMoveError
    ${If} $2 == 0
      ${If} $hanulReplaceMoveError == 5
      ${OrIf} $hanulReplaceMoveError == 32
      ${OrIf} $hanulReplaceMoveError == 33
        ${hanulReplaceLog} "file in use, retrying in 5 seconds: win32=$hanulReplaceMoveError $0"
        Sleep 5000
        System::Call 'kernel32::MoveFileExW(w r0, w r1, i 0) i.r2 ?e'
        Pop $hanulReplaceMoveError
        ${If} $2 != 0
          ${hanulReplaceLog} "retry moved: $0"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ${If} $2 != 0
      StrCpy $hanulReplaceOk 1
    ${Else}
      ${hanulReplaceLog} "move failed: win32=$hanulReplaceMoveError $0"
    ${EndIf}
    ClearErrors
    Pop $2
  FunctionEnd

  # 목록대로 현재 파일은 .old로, 새 파일은 설치 폴더로 옮긴다. 실패하면 $0에 옮기지 못한 파일을 두고 $hanulReplaceOk는 0.
  Function HanulReplaceApply
    Push $1
    Push $2
    Push $3
    Push $4
    StrCpy $0 "$hanulReplaceLive.old\hanul-replacing"
    StrCpy $hanulReplaceOk 0
    ClearErrors
    FileOpen $4 $0 r
    ${IfNot} ${Errors}
      FileReadUTF16LE $4 $2
      FileReadUTF16LE $4 $2
      ${Do}
        StrCpy $hanulReplaceOk 0
        ClearErrors
        FileReadUTF16LE $4 $2
        ${If} ${Errors}
          ${ExitDo}
        ${EndIf}
        ${If} $2 == "E$\r$\n"
          StrCpy $hanulReplaceOk 1
          ${ExitDo}
        ${EndIf}
        StrCpy $3 $2 1
        StrCpy $2 $2 -2 2
        StrCpy $hanulReplaceOk 1
        ${If} ${FileExists} "$hanulReplaceLive\$2"
          StrCpy $0 "$hanulReplaceLive\$2"
          StrCpy $1 "$hanulReplaceLive.old\$2"
          Call HanulReplaceMove
        ${EndIf}
        ${If} $hanulReplaceOk == 1
        ${AndIf} $3 == "R"
          StrCpy $0 "$hanulReplaceLive.new\$2"
          StrCpy $1 "$hanulReplaceLive\$2"
          Call HanulReplaceMove
        ${EndIf}
        ${If} $hanulReplaceOk != 1
          ${ExitDo}
        ${EndIf}
      ${Loop}
      FileClose $4
    ${EndIf}
    ClearErrors
    Pop $4
    Pop $3
    Pop $2
    Pop $1
  FunctionEnd

  # .old의 목록대로 옮긴 파일을 되돌린다. 어느 단계에서 끊겼든 파일이 있는 위치로 판단하고, 다시 실행해도 결과가 같다.
  Function HanulReplaceRestore
    Push $1
    Push $2
    Push $3
    Push $4
    StrCpy $0 "$hanulReplaceLive.old\hanul-replacing"
    StrCpy $hanulReplaceOk 0
    ClearErrors
    FileOpen $4 $0 r
    ${IfNot} ${Errors}
      FileReadUTF16LE $4 $2
      FileReadUTF16LE $4 $2
      ${Do}
        StrCpy $hanulReplaceOk 0
        ClearErrors
        FileReadUTF16LE $4 $2
        ${If} ${Errors}
          ${ExitDo}
        ${EndIf}
        ${If} $2 == "E$\r$\n"
          StrCpy $hanulReplaceOk 1
          ${ExitDo}
        ${EndIf}
        StrCpy $3 $2 1
        StrCpy $2 $2 -2 2
        StrCpy $hanulReplaceOk 1
        # 새 파일은 .new에 없고 설치 폴더에 있을 때만 옮겨진 것이다.
        ${If} $3 == "R"
        ${AndIf} ${FileExists} "$hanulReplaceLive\$2"
        ${AndIfNot} ${FileExists} "$hanulReplaceLive.new\$2"
          StrCpy $0 "$hanulReplaceLive\$2"
          StrCpy $1 "$hanulReplaceLive.new\$2"
          Call HanulReplaceMove
        ${EndIf}
        ${If} $hanulReplaceOk == 1
        ${AndIf} ${FileExists} "$hanulReplaceLive.old\$2"
          StrCpy $0 "$hanulReplaceLive.old\$2"
          StrCpy $1 "$hanulReplaceLive\$2"
          Call HanulReplaceMove
        ${EndIf}
        ${If} $hanulReplaceOk != 1
          ${ExitDo}
        ${EndIf}
      ${Loop}
      FileClose $4
    ${EndIf}
    ClearErrors
    Pop $4
    Pop $3
    Pop $2
    Pop $1
  FunctionEnd

  # RunOnce는 260자까지 받는다. 복구 인자는 상태 파일 옆에 따로 둔다.
  Function HanulReplaceSaveRecovery
    StrCpy $hanulReplaceOk 0
    ClearErrors
    FileOpen $0 "$hanulReplaceState.recovery" w
    ${IfNot} ${Errors}
      FileWriteUTF16LE $0 "$hanulReplaceLive$\r$\n$hanulReplaceVersion$\r$\n$hanulReplaceKey$\r$\n$hanulReplaceRestart$\r$\n"
      FileClose $0
      ${IfNot} ${Errors}
        StrCpy $hanulReplaceOk 1
      ${EndIf}
    ${EndIf}
  FunctionEnd

  Function HanulReplaceReadRecovery
    StrCpy $hanulReplaceOk 0
    ClearErrors
    FileOpen $0 "$hanulReplaceState.recovery" r
    ${IfNot} ${Errors}
      FileReadUTF16LE $0 $hanulReplaceLive
      FileReadUTF16LE $0 $hanulReplaceVersion
      FileReadUTF16LE $0 $hanulReplaceKey
      FileReadUTF16LE $0 $hanulReplaceRestart
      FileClose $0
      ${IfNot} ${Errors}
        StrCpy $hanulReplaceLive $hanulReplaceLive -2
        StrCpy $hanulReplaceVersion $hanulReplaceVersion -2
        StrCpy $hanulReplaceKey $hanulReplaceKey -2
        StrCpy $hanulReplaceRestart $hanulReplaceRestart -2
        StrCpy $hanulReplaceOk 1
      ${EndIf}
    ${EndIf}
  FunctionEnd

  Function HanulReplaceRegisterRecovery
    Exch $0
    StrCpy $hanulReplaceOk 0
    StrCpy $1 '"$EXEPATH" /S --replace-staged="$hanulReplaceState" --recover=$0'
    ${If} $hanulReplaceProbe == 1
      StrCpy $1 "$1 --probe"
    ${EndIf}
    StrLen $2 $1
    ${If} $2 <= 260
      ClearErrors
      ${If} $hanulReplaceProbe != 1
        ${If} $0 == 1
          WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\RunOnce" "!HanulStagedRecovery" $1
        ${Else}
          WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\RunOnce" "!HanulStagedRecoveryPending" $1
        ${EndIf}
      ${EndIf}
      ${IfNot} ${Errors}
        StrCpy $hanulReplaceOk 1
        ${hanulReplaceLog} "recovery registered: $1"
      ${EndIf}
    ${EndIf}
    Pop $0
  FunctionEnd

  Function HanulReplaceClearRecovery
    Delete "$hanulReplaceState.recovery"
    ${If} $hanulReplaceProbe != 1
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\RunOnce" "!HanulStagedRecovery"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\RunOnce" "!HanulStagedRecoveryPending"
      ClearErrors
    ${EndIf}
  FunctionEnd

  Function HanulReplaceQuit
    Exch $0
    ${If} $hanulReplaceOwned == 1
      System::Call 'kernel32::ReleaseMutex(p $hanulReplaceMutex)'
    ${EndIf}
    ${If} $hanulReplaceMutex != 0
      System::Call 'kernel32::CloseHandle(p $hanulReplaceMutex)'
    ${EndIf}
    ${hanulReplaceLog} "replacement finished: exit=$0"
    SetErrorLevel $0
    Quit
  FunctionEnd

  Function HanulReplaceStaged
    System::Call 'kernel32::GetTickCount64() l .s'
    Pop $hanulReplaceStart
    StrCpy $hanulReplaceMutex 0
    StrCpy $hanulReplaceOwned 0
    StrCpy $hanulReplaceOldVersion ""
    StrCpy $hanulReplaceReason ""
    StrCpy $hanulReplaceHolders ""
    ${GetParameters} $R0
    ${GetOptions} $R0 "--replace-staged=" $hanulReplaceState
    ${GetParent} $hanulReplaceState $R9
    StrCpy $hanulReplaceLog "$R9\replace-install.log"
    ${GetOptions} $R0 "--install-dir=" $hanulReplaceLive
    ${GetOptions} $R0 "--version=" $hanulReplaceVersion
    ${GetOptions} $R0 "--uninstall-key=" $hanulReplaceKey
    ${GetOptions} $R0 "--initiator=" $R1
    ${GetOptions} $R0 "--installer-pid=" $R2
    ${GetOptions} $R0 "--recover=" $hanulReplaceRecover
    StrCpy $hanulReplaceRestart 0
    ClearErrors
    ${GetOptions} $R0 "--restart" $0
    ${IfNot} ${Errors}
      StrCpy $hanulReplaceRestart 1
    ${EndIf}
    StrCpy $hanulReplaceProbe 0
    ClearErrors
    ${GetOptions} $R0 "--probe" $0
    ${IfNot} ${Errors}
      StrCpy $hanulReplaceProbe 1
    ${EndIf}
    ${hanulReplaceLog} "replacement started: version=$hanulReplaceVersion restart=$hanulReplaceRestart recover=$hanulReplaceRecover probe=$hanulReplaceProbe installer=$EXEPATH"
    # 앱·이전 도우미와 같은 이름의 mutex로 상태 파일 쓰기를 막는다. 앱이 실행한 경우 앱이 놓을 때까지 핸들로 기다린다.
    StrCpy $0 "Local\HanulStagedUpdate"
    ${If} $hanulReplaceProbe == 1
      ${GetFileName} $R9 $1
      StrCpy $0 "$0-$1"
    ${EndIf}
    System::Call 'kernel32::CreateMutexW(p 0, i 0, w r0) p.r1 ?e'
    Pop $2
    ${If} $1 == 0
      ${hanulReplaceLog} "state mutex creation failed: win32=$2"
      Push 1
      Call HanulReplaceQuit
    ${EndIf}
    StrCpy $hanulReplaceMutex $1
    StrCpy $3 -1
    ${If} $hanulReplaceRecover != ""
      StrCpy $3 0
    ${EndIf}
    System::Call 'kernel32::WaitForSingleObject(p r1, i r3) i.r4'
    ${If} $4 == 258
      ${hanulReplaceLog} "state is in use by another updater"
      Push 0
      Call HanulReplaceQuit
    ${ElseIf} $4 != 0
    ${AndIf} $4 != 128
      ${hanulReplaceLog} "state mutex wait failed: result=$4"
      Push 1
      Call HanulReplaceQuit
    ${EndIf}
    StrCpy $hanulReplaceOwned 1
    ${hanulReplaceLog} "state mutex acquired"

    ${If} $hanulReplaceRecover != ""
    ${AndIf} $hanulReplaceLive == ""
      Call HanulReplaceReadRecovery
      ${If} $hanulReplaceOk != 1
        ${hanulReplaceLog} "recovery arguments read failed"
        Push 1
        Call HanulReplaceQuit
      ${EndIf}
    ${EndIf}
    ${If} $hanulReplaceLive == ""
    ${OrIf} $hanulReplaceVersion == ""
    ${OrIf} $hanulReplaceKey == ""
      ${hanulReplaceLog} "replacement arguments missing"
      Push 1
      Call HanulReplaceQuit
    ${EndIf}
    ${If} $R1 != ""
      StrCpy $0 $R1
      StrCpy $1 "$hanulReplaceLive\${APP_EXECUTABLE_FILENAME}"
      Call HanulReplaceWaitProcess
      ${hanulReplaceLog} "initiator exited"
    ${EndIf}
    ${If} $R2 != ""
      StrCpy $0 $R2
      StrCpy $1 $EXEPATH
      Call HanulReplaceWaitProcess
      ${hanulReplaceLog} "staging installer exited"
    ${EndIf}

    ${If} $hanulReplaceRecover != ""
      Call HanulReplaceFindRunning
      ${If} $hanulReplaceFound != 0
        # 시작 중인 한울이 다음 실행 경로에서 교체를 이어서 맡는다.
        ${hanulReplaceLog} "recovery handed to starting Han-ul: pid=$hanulReplaceFound"
        Push 0
        Call HanulReplaceQuit
      ${EndIf}
    ${EndIf}

    # 진행 단계는 .old의 목록과 등록 정보로 판단한다(상태 파일을 읽지 않음).
    ${If} ${FileExists} "$hanulReplaceLive.old\*.*"
      StrCpy $hanulReplaceBackup ""
      ${If} ${FileExists} "$hanulReplaceLive.old\hanul-replacing"
        ClearErrors
        FileOpen $0 "$hanulReplaceLive.old\hanul-replacing" r
        ${IfNot} ${Errors}
          FileReadUTF16LE $0 $hanulReplaceBackup
          FileClose $0
          StrCpy $hanulReplaceBackup $hanulReplaceBackup -2
        ${EndIf}
        ${If} ${Errors}
        ${OrIf} $hanulReplaceBackup == ""
          StrCpy $hanulReplaceReason "Reading the replacement list failed"
          Goto replaceRollbackFailed
        ${EndIf}
      ${EndIf}
      ReadRegStr $1 HKCU $hanulReplaceKey "DisplayVersion"
      ${If} $hanulReplaceBackup == $hanulReplaceVersion
        ClearErrors
        FileOpen $0 "$hanulReplaceLive.old\hanul-old-version" r
        ${IfNot} ${Errors}
          FileReadUTF16LE $0 $hanulReplaceOldVersion
          FileClose $0
        ${EndIf}
        ${If} ${Errors}
        ${OrIf} $hanulReplaceOldVersion == ""
          StrCpy $hanulReplaceReason "Reading the previous version failed"
          Goto replaceRollbackFailed
        ${EndIf}
        ${If} $1 == $hanulReplaceVersion
          ${hanulReplaceLog} "interrupted replacement was committed"
          StrCpy $hanulReplacePhase "committed"
          Call HanulReplaceSave
          Goto replaceCommitted
        ${EndIf}
        StrCpy $hanulReplaceReason "Interrupted replacement"
        Goto replaceRollback
      ${EndIf}
      # 목록이 없거나 이미 끝난 교체의 .old는 지우다 남은 것이다. 설치본이 있을 때만 지운다.
      ${If} ${FileExists} "$hanulReplaceLive\${APP_EXECUTABLE_FILENAME}"
        ${If} $hanulReplaceBackup == ""
        ${OrIf} $hanulReplaceBackup == $1
          RMDir /r "$hanulReplaceLive.old"
          ${hanulReplaceLog} "previous backup removed: version=$hanulReplaceBackup"
        ${EndIf}
      ${EndIf}
      ${If} ${FileExists} "$hanulReplaceLive.old\*.*"
        StrCpy $hanulReplaceReason "Previous backup already exists"
        Goto replaceFailedBeforeMove
      ${EndIf}
      ClearErrors
    ${EndIf}
    ${If} $hanulReplaceRecover != ""
      ${hanulReplaceLog} "nothing to recover"
      Call HanulReplaceClearRecovery
      Push 0
      Call HanulReplaceQuit
    ${EndIf}

    ${IfNot} ${FileExists} "$hanulReplaceLive.new\${APP_EXECUTABLE_FILENAME}"
    ${OrIfNot} ${FileExists} "$hanulReplaceLive.new\${UNINSTALL_FILENAME}"
      StrCpy $hanulReplaceReason "Staged installation is incomplete"
      Goto replaceFailedBeforeMove
    ${EndIf}
    ReadRegStr $0 HKCU $hanulReplaceKey "UninstallString"
    ${If} $0 != '"$hanulReplaceLive\${UNINSTALL_FILENAME}" /currentuser'
      StrCpy $hanulReplaceReason "Current-user uninstall registration does not match installation"
      Goto replaceFailedBeforeMove
    ${EndIf}
    ReadRegStr $hanulReplaceOldVersion HKCU $hanulReplaceKey "DisplayVersion"
    ${If} $hanulReplaceOldVersion == ""
      StrCpy $hanulReplaceReason "Reading the previous version failed"
      Goto replaceFailedBeforeMove
    ${EndIf}
    ${If} $hanulReplaceProbe != 1
      StrLen $2 '"$hanulReplaceLive\${APP_EXECUTABLE_FILENAME}"'
      ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
      StrCpy $1 $0 $2
      ${If} $0 != ""
      ${AndIf} $1 != '"$hanulReplaceLive\${APP_EXECUTABLE_FILENAME}"'
        StrCpy $hanulReplaceReason "Startup registration points to another installation"
        Goto replaceFailedBeforeMove
      ${EndIf}
      !insertmacro hanulReplaceCheckCommand "Han-ul.File\shell\open\command"
      !insertmacro hanulReplaceCheckCommand "*\shell\Han-ul\command"
      !insertmacro hanulReplaceCheckCommand "Directory\shell\Han-ul\command"
      !insertmacro hanulReplaceCheckCommand "Directory\Background\shell\Han-ul\command"
    ${EndIf}
    ${hanulReplaceLog} "registration check complete"

    Call HanulReplaceFindRunning
    ${hanulReplaceLog} "process scan complete: found=$hanulReplaceFound"
    ${If} $hanulReplaceFound != 0
      StrCpy $hanulReplaceReason "Han-ul or the Han-ul tool connector is still running (pid $hanulReplaceFound)"
      Goto replaceFailedBeforeMove
    ${EndIf}
    StrCpy $hanulChangesNew "$hanulReplaceLive.new"
    StrCpy $hanulChangesLive $hanulReplaceLive
    Call HanulCheckChanges
    ${If} $hanulReplaceOk != 1
      ${hanulReplaceLog} "change list missing or outdated, comparing files"
      Call HanulBuildChanges
      ${If} $hanulReplaceOk != 1
        StrCpy $hanulReplaceReason "Writing the change list failed"
        Goto replaceFailedBeforeMove
      ${EndIf}
    ${EndIf}
    ${hanulReplaceLog} "changes: replace=$hanulChangesReplace delete=$hanulChangesDelete"

    ClearErrors
    CreateDirectory "$hanulReplaceLive.old"
    FileOpen $0 "$hanulReplaceLive.old\hanul-old-version" w
    ${IfNot} ${Errors}
      FileWriteUTF16LE $0 $hanulReplaceOldVersion
      FileClose $0
    ${EndIf}
    ${If} ${Errors}
      StrCpy $hanulReplaceReason "Saving the previous version failed"
      Goto replaceFailedBeforeMove
    ${EndIf}
    Call HanulReplaceSaveRecovery
    ${If} $hanulReplaceOk != 1
      StrCpy $hanulReplaceReason "Saving recovery arguments failed"
      Goto replaceFailedBeforeMove
    ${EndIf}
    Push 1
    Call HanulReplaceRegisterRecovery
    ${If} $hanulReplaceOk != 1
      StrCpy $hanulReplaceReason "Registering recovery failed"
      Goto replaceFailedBeforeMove
    ${EndIf}
    StrCpy $hanulReplacePhase "replacing"
    Call HanulReplaceSave
    ${If} $hanulReplaceOk != 1
      StrCpy $hanulReplaceReason "State save failed"
      Goto replaceRollback
    ${EndIf}
    # 목록이 .old에 있으면 교체를 시작한 것이다.
    StrCpy $0 "$hanulReplaceLive.new\hanul-stage-changes"
    StrCpy $1 "$hanulReplaceLive.old\hanul-replacing"
    Call HanulReplaceMove
    ${If} $hanulReplaceOk == 1
      Call HanulReplaceApply
    ${EndIf}
    ${If} $hanulReplaceOk != 1
      StrCpy $1 $hanulReplaceMoveError
      Call HanulReplaceFindHolders
      StrCpy $hanulReplaceReason "Moving $0 failed (win32=$1); $R0"
      Goto replaceRollback
    ${EndIf}
    ${hanulReplaceLog} "files replaced"
    StrCpy $hanulReplacePhase "registering"
    Call HanulReplaceSave
    ${GetSize} "$hanulReplaceLive" "/S=0K" $0 $1 $2
    ${hanulReplaceLog} "installation size: $0 KB"
    ReadRegStr $1 HKCU $hanulReplaceKey "DisplayName"
    ClearErrors
    WriteRegDWORD HKCU $hanulReplaceKey "EstimatedSize" $0
    ${If} $1 == "${PRODUCT_NAME} $hanulReplaceOldVersion"
      WriteRegStr HKCU $hanulReplaceKey "DisplayName" "${PRODUCT_NAME} $hanulReplaceVersion"
    ${EndIf}
    ${If} ${Errors}
      StrCpy $hanulReplaceReason "Updating the uninstall registration failed"
      Goto replaceRollback
    ${EndIf}
    # DisplayVersion을 마지막에 써서 교체 완료 표시로 쓴다.
    WriteRegStr HKCU $hanulReplaceKey "DisplayVersion" $hanulReplaceVersion
    ${If} ${Errors}
      StrCpy $hanulReplaceReason "Updating the uninstall registration failed"
      Goto replaceRollback
    ${EndIf}
    StrCpy $hanulReplacePhase "committed"
    Call HanulReplaceSave

    replaceCommitted:
    ${If} $hanulReplaceRestart == 1
      SetOutPath $hanulReplaceLive
      ClearErrors
      ExecShell "" "$hanulReplaceLive\${APP_EXECUTABLE_FILENAME}" "--updated"
      ${If} ${Errors}
        SetOutPath $EXEDIR
        StrCpy $hanulReplaceReason "Starting the new version failed"
        Goto replaceRollback
      ${EndIf}
      SetOutPath $EXEDIR
      ${hanulReplaceLog} "launch complete"
    ${EndIf}
    ClearErrors
    # 지우지 못해도 교체는 끝났다. 남은 .old는 다음 교체가, .new는 다음 미리 설치가 지운다.
    # 시작 표시(목록)부터 지운다. 표시가 남은 채 .old의 일부만 지워지면 다음 실행이 끝난 교체를 복구하려 한다.
    Delete "$hanulReplaceLive.old\hanul-replacing"
    ${If} ${Errors}
      SetErrors # 확인하면 지워지므로 아래 기록을 위해 다시 켠다.
    ${Else}
      RMDir /r "$hanulReplaceLive.old"
      RMDir /r "$hanulReplaceLive.new"
    ${EndIf}
    ${If} ${Errors}
      ${hanulReplaceLog} "backup cleanup incomplete"
    ${Else}
      ${hanulReplaceLog} "backup cleanup complete"
    ${EndIf}
    StrCpy $hanulReplacePhase "complete"
    Call HanulReplaceSave
    Call HanulReplaceClearRecovery
    Push 0
    Call HanulReplaceQuit

    replaceFailedBeforeMove:
    ${hanulReplaceLog} "replacement failed: $hanulReplaceReason"
    StrCpy $hanulReplacePhase "failed"
    Call HanulReplaceSave
    Call HanulReplaceClearRecovery
    Goto replaceStartPrevious

    replaceRollback:
    ${hanulReplaceLog} "replacement failed: $hanulReplaceReason"
    ${If} ${FileExists} "$hanulReplaceLive.old\hanul-replacing"
      # 되돌리다 끊겨도 교체 완료로 보지 않도록 완료 표시(DisplayVersion)부터 되돌린다.
      ReadRegStr $0 HKCU $hanulReplaceKey "DisplayVersion"
      ${If} $0 == $hanulReplaceVersion
      ${AndIf} $hanulReplaceOldVersion != ""
        ClearErrors
        WriteRegStr HKCU $hanulReplaceKey "DisplayVersion" $hanulReplaceOldVersion
        ${If} ${Errors}
          StrCpy $hanulReplaceReason "Restoring DisplayVersion failed"
          Goto replaceRollbackFailed
        ${EndIf}
      ${EndIf}
      Call HanulReplaceRestore
      ${If} $hanulReplaceOk != 1
        StrCpy $hanulReplaceReason "$hanulReplaceReason; restoring $0 failed (win32=$hanulReplaceMoveError)"
        Goto replaceRollbackFailed
      ${EndIf}
      ${hanulReplaceLog} "previous installation restored"
      ReadRegStr $0 HKCU $hanulReplaceKey "DisplayVersion"
      ReadRegStr $4 HKCU $hanulReplaceKey "DisplayName"
      ${GetSize} "$hanulReplaceLive" "/S=0K" $1 $2 $3
      ClearErrors
      ${If} $4 == "${PRODUCT_NAME} $hanulReplaceVersion"
        WriteRegStr HKCU $hanulReplaceKey "DisplayName" "${PRODUCT_NAME} $0"
      ${EndIf}
      WriteRegDWORD HKCU $hanulReplaceKey "EstimatedSize" $1
      ${If} ${Errors}
        StrCpy $hanulReplaceReason "$hanulReplaceReason; restoring the uninstall registration failed"
        Goto replaceRollbackFailed
      ${EndIf}
      ${hanulReplaceLog} "registration restored: version=$0 size=$1 KB"
      Delete "$hanulReplaceLive.old\hanul-replacing"
      ${IfNot} ${Errors}
        RMDir /r "$hanulReplaceLive.old"
      ${EndIf}
      ClearErrors
    ${EndIf}
    StrCpy $hanulReplacePhase "failed"
    Call HanulReplaceSave
    Call HanulReplaceClearRecovery

    replaceStartPrevious:
    ${If} $hanulReplaceRestart == 1
      ${If} $hanulReplaceProbe != 1
        ExecShell "" "$hanulReplaceLive\${APP_EXECUTABLE_FILENAME}"
      ${EndIf}
      ${hanulReplaceLog} "previous version launch requested"
    ${Else}
      ${hanulReplaceLog} "previous version launch skipped"
    ${EndIf}
    Push 1
    Call HanulReplaceQuit

    replaceRollbackFailed:
    ${hanulReplaceLog} "rollback failed: $hanulReplaceReason"
    StrCpy $hanulReplacePhase "recovery"
    Call HanulReplaceSave
    ${If} $hanulReplaceRecover == 2
      Push 1
    ${Else}
      Push 2
    ${EndIf}
    Call HanulReplaceRegisterRecovery
    Push 1
    Call HanulReplaceQuit
  FunctionEnd
!macroend

!macro hanulReplaceCheckCommand KEY
  ReadRegStr $0 HKCU "Software\Classes\${KEY}" ""
  StrCpy $1 $0 $2
  ${If} $0 != ""
  ${AndIf} $1 != '"$hanulReplaceLive\${APP_EXECUTABLE_FILENAME}"'
    StrCpy $hanulReplaceReason "Association path mismatch: ${KEY}"
    Goto replaceFailedBeforeMove
  ${EndIf}
!macroend
