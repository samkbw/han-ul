import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const config = readFileSync('electron-builder.yml', 'utf8')
const installer = readFileSync('build/installer.nsh', 'utf8')
const preflight = readFileSync('build/check-install-files.ps1', 'utf8')
const login = readFileSync('src/main/loginItem.ts', 'utf8')

test('assisted installer defaults to per-user and retains machine-wide selection', () => {
  assert.match(config, /oneClick: false/)
  assert.match(config, /perMachine: false/)
  assert.match(config, /allowElevation: true/)
  assert.match(config, /selectPerMachineByDefault: false/)
})

test('legacy machine installation migrates before the silent installer selects scope', () => {
  const init = /!macro customInit([\s\S]*?)!macroend/.exec(installer)![1]
  const migration = /Function HanulMigrateMachineInstall\s([\s\S]*?)FunctionEnd/.exec(installer)![1]
  const mode = /!macro customInstallMode([\s\S]*?)!macroend/.exec(installer)![1]
  // 백그라운드 업데이트는 customInit에서, 진행 창이 보이는 업데이트는 설치 범위 페이지(원래 사용자 권한)에서 진행 창을 띄운 뒤 이전한다.
  assert.match(init, /ReadRegStr \$0 HKLM.*"HanulInstallScope"[\s\S]*?\$0 != "all"[\s\S]*?\$\{If\} \$\{Silent\}\s+Call HanulMigrateMachineInstall/)
  assert.ok(init.indexOf('SetSilent normal') < init.indexOf('Call HanulMigrateMachineInstall'))
  assert.match(mode, /\$\{IfNot\} \$\{Silent\}\s+\$\{AndIf\} \$hasPerMachineInstallation == "1"[\s\S]*?\$0 != "all"\s+Call HanulShowUpdateProgress\s+Call HanulMigrateMachineInstall[\s\S]*?isForceMachineInstall/)
  assert.match(migration, /-MigrateMachineInstall[\s\S]*?ReadRegStr \$R2 HKLM[\s\S]*?ReadRegStr \$R3 HKLM[\s\S]*?SetErrorLevel 1\s+Quit/)
  assert.match(migration, /StrCpy \$hasPerMachineInstallation "0"[\s\S]*?!insertmacro setInstallModePerUser/)
  assert.match(migration, /SetOutPath \$PLUGINSDIR[\s\S]*?nsExec::ExecToStack[^\r\n]*-MigrateMachineInstall/)
  assert.match(preflight, /\$temporaryUninstaller = Join-Path \$PSScriptRoot 'old-uninstaller\.exe'\s+Copy-Item -LiteralPath \$expected -Destination \$temporaryUninstaller/)
  assert.match(preflight, /Start-Process -FilePath \$temporaryUninstaller -ArgumentList "\/allusers \/S \/KEEP_APP_DATA _\?=\$oldDir" -WorkingDirectory \$PSScriptRoot -Verb RunAs -PassThru -Wait/)
  assert.match(preflight, /if \(Test-Path -LiteralPath \$oldDir\) \{\s+Write-Output 'legacy installation directory removal failed'\s+\} else \{\s+Write-Output 'legacy installation directory removal complete'\s+\}/)
  assert.match(installer, /WriteRegStr HKLM.*"HanulInstallScope" "all"/)
})

test('installation validates its version and registers associations in the selected scope', () => {
  assert.match(installer, /ReadRegStr \$0 SHCTX.*"DisplayVersion"[\s\S]*?\$0 != "\$\{VERSION\}"[\s\S]*?SetErrorLevel 1/)
  assert.match(installer, /WriteRegStr SHCTX "Software\\Classes\\\.\$\{EXT\}\\OpenWithProgids"/)
  assert.match(installer, /DeleteRegValue SHCTX "Software\\Classes\\\.\$\{EXT\}\\OpenWithProgids"/)
  // 업데이트(--updated) 제거기는 등록을 지우지 않아 교체 실패 복구 때도 남는다. 범위 이전 제거기는 --updated 없이 돌아 예전 HKLM 등록만 지운다.
  assert.match(installer, /!macro customUnInstall\s+[\s\S]*?\$\{IfNot\} \$\{isUpdated\}\s+!insertmacro hanulUnregisterOpenWith\s+\$\{EndIf\}\s+!macroend/)
  assert.doesNotMatch(preflight, /--updated/)
})

test('OpenWith migrates suggestions while keeping the previous default handler until uninstall', () => {
  const add = installer.split('!macro hanulOpenWithAdd ')[1].split('!macroend')[0]
  const remove = installer.split('!macro hanulOpenWithRemove ')[1].split('!macroend')[0]
  const suggestions = 'SHCTX "Software\\Classes\\.${EXT}\\OpenWithProgids" '
  assert.ok(add.includes('WriteRegStr ' + suggestions + '"Han-ul.${EXT}" ""'))
  assert.ok(add.includes('DeleteRegValue ' + suggestions + '"${HANUL_PROGID}"'))
  assert.ok(installer.includes('!define HANUL_PROGID "Han-ul.File"'))
  assert.ok(installer.includes('!insertmacro hanulWriteOpenCommand "${HANUL_PROGID}"'))
  const handler = installer.split('!macro hanulWriteOpenCommand ')[1].split('!macroend')[0]
  assert.ok(handler.includes('${ID}\\DefaultIcon" "" "$INSTDIR\\${APP_EXECUTABLE_FILENAME},0"'))
  assert.ok(handler.includes('${ID}\\shell\\open\\command" "" \'"$INSTDIR\\${APP_EXECUTABLE_FILENAME}" "%1"\''))
  for (const id of ['Han-ul.${EXT}', '${HANUL_PROGID}']) {
    assert.ok(remove.includes('DeleteRegValue ' + suggestions + '"' + id + '"'))
  }
  assert.ok(remove.includes('DeleteRegKey SHCTX "Software\\Classes\\Han-ul.${EXT}"'))
  assert.match(installer, /!macro hanulUnregisterOpenWith\s+!insertmacro hanulFileTypes hanulOpenWithRemove\s+DeleteRegKey SHCTX "Software\\Classes\\\$\{HANUL_PROGID\}"/)
})

test('staged replacement checks both handler paths and refreshes user associations after successful launch', () => {
  assert.ok(installer.includes('!insertmacro hanulReplaceCheckCommand "Han-ul.${EXT}\\shell\\open\\command"'))
  assert.match(installer, /hanulFileTypes hanulCheckFileType\s+!insertmacro hanulReplaceCheckCommand "\$\{HANUL_PROGID\}\\shell\\open\\command"/)
  assert.match(installer, /"launch complete"\s+\$\{EndIf\}\s+\$\{If\} \$hanulReplaceProbe != 1\s+SetShellVarContext current\s+StrCpy \$INSTDIR \$hanulReplaceLive\s+!insertmacro hanulRegisterOpenWith\s+\$\{EndIf\}/)
})

test('the existing Electron startup entry is refreshed in place', () => {
  assert.match(installer, /WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "\$\{APP_ID\}" '"\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}" --hanul-login'/)
  assert.match(login, /const item = \{ path: process\.execPath, args: \[LOGIN_FLAG\] \}[\s\S]*?app\.getLoginItemSettings\(item\)\.openAtLogin !== open\) applyLoginItem\(open\)[\s\S]*?app\.setLoginItemSettings\(\{ openAtLogin: open, \.\.\.item \}\)\s*const registered = app\.getLoginItemSettings\(item\)\.openAtLogin[\s\S]*?if \(registered !== open\) throw/)
})
