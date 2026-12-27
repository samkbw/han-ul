import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkTemplate, changedFiles, checkLocalChanges } from '../scripts/check-nsis-template.mjs'

test('설치된 NSIS 원본 버전과 파일별 SHA-256이 저장된 기준과 같다', () => {
  assert.ok(checkTemplate() > 0)
})

test('변경·추가·삭제된 원본의 이름을 모두 찾는다', () => {
  assert.deepEqual(changedFiles({ same: 'a', changed: 'b', removed: 'c' },
    { same: 'a', changed: 'd', added: 'e' }), ['added', 'changed', 'removed'])
})

test('복사본 변경은 사유가 있는 파일 목록과 일치해야 한다', () => {
  const original = { changed: 'a', same: 'b' }
  const local = { changed: 'c', same: 'b', added: 'd' }
  assert.equal(checkLocalChanges(original, local, { changed: '수정', added: '추가' }), 2)
  assert.throws(() => checkLocalChanges(original, local, { changed: '수정' }), /added/)
  assert.throws(() => checkLocalChanges(original, local, { changed: '수정', added: '추가', same: '불필요' }), /same/)
  assert.throws(() => checkLocalChanges(original, { changed: 'a' }, { same: '삭제' }), /same/)
})

test('설치 범위는 현재 사용자부터 표시하고 영어·한국어 설명과 기존 선택 복원을 제공한다', () => {
  const ui = readFileSync('build/nsis/multiUserUi.nsh', 'utf8')
  const messages = readFileSync('build/nsis/installScopeMessages.nsh', 'utf8')
  assert.match(ui, /NSD_CreateRadioButton\} 10u 22u 280u 16u "\$9"[\s\S]*?\$\(hanulScopeCurrentDetail\)[\s\S]*?NSD_CreateRadioButton\} 10u 64u 280u 16u "\$8"[\s\S]*?\$\(hanulScopeAllDetail\)/)
  assert.match(ui, /StrCpy \$8 "\$\(hanulScopeAll\)"\s+StrCpy \$9 "\$\(hanulScopeCurrent\)"/)
  assert.match(messages, /hanulScopeCurrent 1033 "Only for me \(recommended\)"\s+LangString hanulScopeCurrent 1042 "나만 사용 \(권장\)"/)
  assert.match(messages, /이 PC의 모든 사용자/)
  assert.match(messages, /관리자 권한 없이 설치되고, 업데이트도 묻지 않고 자동으로 됩니다\./)
  assert.match(messages, /관리자 권한이 필요하고, 업데이트할 때마다 권한 확인 창이 뜹니다\./)
  assert.match(ui, /\$installMode == "all"[\s\S]*?AllUsers \$\{BM_SETCHECK\}[\s\S]*?\$\{else\}[\s\S]*?CurrentUser \$\{BM_SETCHECK\}/)
  assert.match(ui, /SendMessage \$0 \$\{BCM_SETSHIELD\} 0 1/)
  assert.match(ui, /\$\{OrIf\} \$\{isForAllUsers\}[\s\S]*?Abort[\s\S]*?\$\{OrIf\} \$\{isForCurrentUser\}[\s\S]*?Abort/)
})

test('설치기 문구는 영어와 한국어가 모두 있고 우클릭 메뉴도 설치 언어로 등록한다', () => {
  const include = readFileSync('build/installer.nsh', 'utf8')
  const scope = readFileSync('build/nsis/installScopeMessages.nsh', 'utf8')
  const strings = [...`${include}\n${scope}`.matchAll(/^\s*LangString (\w+) (\S+) "(.+)"\r?$/gm)].map(([, name, language, text]) => ({ name, language, text }))
  const names = (...languages: string[]) => strings.filter(item => languages.includes(item.language)).map(item => item.name)
  const english = names('${LANG_ENGLISH}', '1033')
  assert.ok(english.length > 0)
  assert.deepEqual(names('${LANG_KOREAN}', '1042'), english)
  assert.equal(new Set(english).size, english.length)
  for (const item of strings) assert.equal(/[가-힣]/.test(item.text), ['${LANG_KOREAN}', '1042'].includes(item.language), item.name)
  // 주석과 LangString 밖에는 한국어 문구가 없고, 쓰는 이름은 모두 정의되어 있다.
  assert.doesNotMatch(include.replace(/^\s*(?:#|LangString ).*$/gm, ''), /"[^"\r\n]*[가-힣]/)
  for (const [, name] of include.matchAll(/\$\((hanul\w+)\)/g)) assert.ok(english.includes(name), name)
  assert.match(include, /!macro customHeader\s+LangString/)
  assert.match(include, /\\shell\\Han-ul" "" "\$\(hanulOpenWith\)"/)
  assert.match(include, /\$\{HANUL_PROGID\}" "" "\$\(hanulTextFile\)"/)
  assert.match(include, /hanulOpenWith \$\{LANG_KOREAN\} "한울로 열기"/)
})

test('한울 설치기는 복사본을 사용하고 같은 이름의 제거기를 생성한다', () => {
  const config = readFileSync('electron-builder.yml', 'utf8')
  const installer = readFileSync('build/nsis/installer.nsi', 'utf8')
  const install = readFileSync('build/nsis/include/installer.nsh', 'utf8')
  const uninstall = readFileSync('build/nsis/uninstaller.nsh', 'utf8')
  assert.match(config, /script: build\/nsis\/installer\.nsi/)
  assert.match(installer, /!define BUILD_UNINSTALLER\s+!include "\$\{BUILD_RESOURCES_DIR\}\\nsis\\uninstaller.nsh"/)
  assert.match(install, /WriteUninstaller "\$INSTDIR\\\$\{UNINSTALL_FILENAME\}"/)
  assert.match(install, /UninstallString '"\$2" \$0'/)
  assert.match(uninstall, /!insertmacro customUnInstall/)
  assert.match(uninstall, /!insertmacro CHECK_APP_RUNNING/)
})

test('stage mode bypasses normal installation registration and checks', () => {
  const installer = readFileSync('build/nsis/installer.nsi', 'utf8')
  const section = readFileSync('build/nsis/installSection.nsh', 'utf8')
  assert.match(installer, /VIAddVersionKey.*"Han-ul staged update protocol 2"/)
  assert.match(installer, /GetParameter.*"stage"[\s\S]*?Return[\s\S]*?initMultiUser/)
  assert.match(section, /Goto stageExtract[\s\S]*?uninstallOldVersion[\s\S]*?stageExtract:/)
  assert.match(section, /installApplicationFiles[\s\S]*?Quit[\s\S]*?registryAddInstallInfo/)
})

test('replacement mode runs before normal initialization and has no PowerShell helper', () => {
  const installer = readFileSync('build/nsis/installer.nsi', 'utf8')
  const include = readFileSync('build/installer.nsh', 'utf8')
  const config = readFileSync('electron-builder.yml', 'utf8')
  assert.match(installer, /!insertmacro hanulReplaceStagedFunctions\s+Function \.onInit[\s\S]*?GetOptions\} \$0 "--replace-staged="[\s\S]*?SetSilent silent[\s\S]*?Call HanulReplaceStaged[\s\S]*?initMultiUser/)
  assert.match(include, /Function HanulReplaceStaged[\s\S]*?CreateMutexW[\s\S]*?HanulReplaceWaitProcess[\s\S]*?HanulReplaceFindRunning[\s\S]*?Call HanulCheckChanges[\s\S]*?replacing[\s\S]*?Call HanulReplaceApply[\s\S]*?registering[\s\S]*?committed/)
  // 옮기지 못한 파일을 잡은 프로세스는 Restart Manager로 기록만 한다(종료 없음).
  assert.match(include, /Function HanulReplaceFindHolders[\s\S]*?RmStartSession[\s\S]*?RmRegisterResources[\s\S]*?RmGetList[\s\S]*?RmEndSession/)
  assert.doesNotMatch(include, /RmShutdown|RmRestart/)
  assert.match(include, /Call HanulReplaceApply[\s\S]*?Call HanulReplaceFindHolders\s*StrCpy \$hanulReplaceReason "Moving \$0 failed/)
  // 파일이 잡혀 있으면 5초 뒤 한 번만 다시 시도한다.
  const move = /Function HanulReplaceMove\r?\n[\s\S]*?FunctionEnd/.exec(include)![0]
  assert.equal(move.match(/MoveFileExW/g)?.length, 2)
  assert.deepEqual(move.match(/Sleep \d+/g), ['Sleep 5000'])
  assert.match(include, /Push \$hanulReplaceHolders\s*Call HanulJsonEscape\s*Pop \$6[\s\S]*?"holders":"\$6"/)
  assert.doesNotMatch(include, /replace-install\.ps1/)
  assert.doesNotMatch(config, /replace-install\.ps1|to: check-install-files\.ps1/)
})

test('item write failures survive later successful writes and the end marker', () => {
  const include = readFileSync('build/installer.nsh', 'utf8')
  for (const kind of ['R', 'D']) {
    const item = include.split('FileWriteUTF16LE $hanulChangesHandle "' + kind + '|')[1]
    assert.match(item, /^[^\n]*\s+\$\{If\} \$\{Errors\}\s+StrCpy \$hanulChangesFailed 1/)
  }
  assert.match(include, /Function HanulBuildChanges[\s\S]*?StrCpy \$hanulChangesFailed 0[\s\S]*?"E\$\\r\$\\n"[\s\S]*?\$hanulChangesFailed == 0\s+StrCpy \$hanulReplaceOk 1/)
})

test('registration failures stop before the next irreversible step', () => {
  const include = readFileSync('build/installer.nsh', 'utf8')
  assert.match(include, /WriteRegDWORD HKCU \$hanulReplaceKey "EstimatedSize"[\s\S]*?WriteRegStr HKCU \$hanulReplaceKey "DisplayName"[\s\S]*?\$\{If\} \$\{Errors\}[\s\S]*?Goto replaceRollback[\s\S]*?WriteRegStr HKCU \$hanulReplaceKey "DisplayVersion" \$hanulReplaceVersion/)
  assert.match(include, /WriteRegStr HKCU \$hanulReplaceKey "DisplayVersion" \$hanulReplaceOldVersion\s+\$\{If\} \$\{Errors\}[\s\S]*?Goto replaceRollbackFailed[\s\S]*?Call HanulReplaceRestore/)
  assert.match(include, /Call HanulReplaceRegisterRecovery\s+\$\{If\} \$hanulReplaceOk != 1[\s\S]*?Goto replaceFailedBeforeMove[\s\S]*?Call HanulReplaceApply/)
})
