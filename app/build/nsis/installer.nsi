VIAddVersionKey /LANG=1033 "Comments" "Han-ul staged update protocol 2"
# Han-ul: compile the installer and uninstaller together using the vendored templates.
!cd "${BUILD_RESOURCES_DIR}\nsis"
!addincludedir "${BUILD_RESOURCES_DIR}\nsis\include"
Var newStartMenuLink
Var oldStartMenuLink
Var newDesktopLink
Var oldDesktopLink
Var oldShortcutName
Var oldMenuDirectory

!include "${BUILD_RESOURCES_DIR}\nsis\common.nsh"
!include "MUI2.nsh"
!include "${BUILD_RESOURCES_DIR}\nsis\multiUser.nsh"
!include "${BUILD_RESOURCES_DIR}\nsis\include\allowOnlyOneInstallerInstance.nsh"


!ifdef INSTALL_MODE_PER_ALL_USERS
  !ifdef BUILD_UNINSTALLER
    RequestExecutionLevel user
  !else
    RequestExecutionLevel admin
  !endif
!else
  RequestExecutionLevel user
!endif

ShowUninstDetails nevershow
Var appExe
Var launchLink
Var stageDir

!ifdef ONE_CLICK
  !include "${BUILD_RESOURCES_DIR}\nsis\oneClick.nsh"
!else
  !include "${BUILD_RESOURCES_DIR}\nsis\assistedInstaller.nsh"
!endif

!define BUILD_UNINSTALLER
!ifmacrodef customUnInstallSection
  !define MUI_COMPONENTSPAGE_NODESC
  !insertmacro MUI_UNPAGE_COMPONENTS
!endif
!insertmacro hanulUninstallerPages
!undef BUILD_UNINSTALLER

!insertmacro addLangs

!ifmacrodef customHeader
  !insertmacro customHeader
!endif

!insertmacro hanulReplaceStagedFunctions

Function .onInit
  Call setInstallSectionSpaceRequired

  # Han-ul: replace the installation with the staged .new folder, without UI.
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "--replace-staged=" $1
  ${IfNot} ${Errors}
    SetSilent silent
    SetShellVarContext current
    !insertmacro check64BitAndSetRegView
    Call HanulReplaceStaged
  ${EndIf}

  ${StdUtils.GetParameter} $stageDir "stage" ""
  ${If} $stageDir != ""
    SetSilent silent
    StrCpy $0 $stageDir 4 -4
    ${If} $0 != ".new"
      SetErrorLevel 1
      Quit
    ${EndIf}
    ${If} ${FileExists} "$stageDir\*.*"
      SetErrorLevel 1
      Quit
    ${EndIf}
    StrCpy $INSTDIR $stageDir
    SetShellVarContext current
    !insertmacro check64BitAndSetRegView
    Return
  ${EndIf}
  SetOutPath $INSTDIR
  ${LogSet} on

  !ifmacrodef preInit
    !insertmacro preInit
  !endif

  !ifdef DISPLAY_LANG_SELECTOR
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

    !insertmacro check64BitAndSetRegView

    !ifdef ONE_CLICK
      !insertmacro ALLOW_ONLY_ONE_INSTALLER_INSTANCE
    !else
      ${IfNot} ${UAC_IsInnerInstance}
        !insertmacro ALLOW_ONLY_ONE_INSTALLER_INSTANCE
      ${EndIf}
    !endif

    !insertmacro initMultiUser

    !ifmacrodef customInit
      !insertmacro customInit
    !endif

    !ifmacrodef addLicenseFiles
      InitPluginsDir
      !insertmacro addLicenseFiles
    !endif
FunctionEnd

!ifndef BUILD_UNINSTALLER
  !include "${BUILD_RESOURCES_DIR}\nsis\include\installUtil.nsh"
!endif

Section "install" INSTALL_SECTION_ID
  !ifndef BUILD_UNINSTALLER
    # If we're running a silent upgrade of a per-machine installation, elevate so extracting the new app will succeed.
    # For a non-silent install, the elevation will be triggered when the install mode is selected in the UI,
    # but that won't be executed when silent.
    !ifndef INSTALL_MODE_PER_ALL_USERS
      !ifndef ONE_CLICK
          ${if} $stageDir == ""
          ${andIf} $hasPerMachineInstallation == "1" # set in onInit by initMultiUser
          ${andIf} ${Silent}
            ${ifNot} ${UAC_IsAdmin}
              ShowWindow $HWNDPARENT ${SW_HIDE}
              !insertmacro UAC_RunElevated
              ${Switch} $0
                ${Case} 0
                  ${Break}
                ${Case} 1223 ;user aborted
                  ${Break}
                ${Default}
                  MessageBox mb_IconStop|mb_TopMost|mb_SetForeground "Unable to elevate, error $0"
                  ${Break}
              ${EndSwitch}
              Quit
            ${else}
              !insertmacro setInstallModePerAllUsers
            ${endIf}
          ${endIf}
      !endif
    !endif
    !include "${BUILD_RESOURCES_DIR}\nsis\installSection.nsh"
  !endif
SectionEnd

Function setInstallSectionSpaceRequired
  !insertmacro setSpaceRequired ${INSTALL_SECTION_ID}
FunctionEnd

!define BUILD_UNINSTALLER
!include "${BUILD_RESOURCES_DIR}\nsis\uninstaller.nsh"
!undef BUILD_UNINSTALLER