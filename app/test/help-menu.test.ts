import './helpers/i18n'
import { test } from 'node:test'
import { t } from '../src/shared/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { formatHanulInfo, updateCheckMessage } from '../src/shared/help'
import { updateMenuLabel } from '../src/shared/update'

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

test('도움말 메뉴 항목 순서 및 파일 메뉴의 단축키', () => {
  const menu = source('renderer/src/components/MenuBar.tsx')
  assert.match(menu, /MENUS = \['file', 'view', 'terminal', 'help'\]/)
  assert.deepEqual([t('menu:file'), t('menu:view'), t('menu:terminal'), t('menu:help')], ['파일', '보기', '터미널', '도움말'])
  assert.deepEqual([t('menu:shortcuts'), t('menu:settings'), t('menu:github'), t('menu:reportIssue'), t('menu:openLogs'), t('menu:licenses'), t('menu:about')],
    ['단축키…', '설정…', 'GitHub 페이지', '문제 신고…', '로그 폴더 열기', '오픈소스 라이선스', '한울 정보'])
  assert.match(menu, /file: \(\) => <>[\s\S]*item\(t\('menu:shortcuts'\), 'shortcuts'\)\}\s*\{item\(t\('menu:settings'\), 'settings'\)/)
  assert.match(menu, /help: \(\) => <>\s*<Item label=\{t\('menu:github'\)\}[^\n]*openGithub\('home'\)[^\n]*\n\s*<Item label=\{t\('menu:reportIssue'\)\}[^\n]*openGithub\('issue'\)[^\n]*\n\s*<Item label=\{t\('menu:openLogs'\)\}[^\n]*\n\s*\{separator\}\s*<Item label=\{updateMenuLabel\(update\)\}[^\n]*\n\s*<Item label=\{t\('menu:licenses'\)\}[^\n]*\n\s*<Item label=\{t\('menu:about'\)\}[^\n]*\n\s*<\/>/)
  assert.equal(updateMenuLabel(undefined), '업데이트 확인…')
  assert.equal(updateMenuLabel({ currentVersion: '1.2.3', status: 'ready', version: '2.0.0', deferred: true }), '다시 시작하여 업데이트')
  assert.match(menu, /name === 'help' && update\?\.status === 'ready' && update.settings\?\.mode !== 'none' && <span className="update-menu-dot"/)
  assert.match(menu, /update\?\.settings\?\.mode === 'none' \? undefined/)
  assert.equal(menu.match(/item\(t\('menu:shortcuts'\), 'shortcuts'\)/g)?.length, 1)
})

test('업데이트 확인 결과는 현재 버전과 새 버전을 구별한다', () => {
  assert.equal(updateCheckMessage({ status: 'development' }), '개발 실행에서는 업데이트를 확인하지 않습니다')
  assert.equal(updateCheckMessage({ status: 'latest', version: '1.2.3' }), '최신 버전을 사용 중입니다')
  assert.equal(updateCheckMessage({ status: 'downloading', version: '2.0.0' }), '새 버전 2.0.0를 받는 중입니다')
  assert.equal(updateCheckMessage({ status: 'error', message: 'network error' }), 'network error')
  const actions = source('renderer/src/help/actions.ts')
  assert.match(actions, /await api.checkForUpdate\(\)/)
  const check = actions.slice(0, actions.indexOf('export async function openGithub'))
  assert.doesNotMatch(check, /alert\(|confirmDialog/)
  const window = source('renderer/src/update/UpdateNotice.tsx')
  assert.match(window, /t\('update:current', \{ version: state\?\.currentVersion/)
  assert.match(window, /t\('update:newVersion', \{ version: state.version \}\)/)
  assert.match(window, /t\('update:latest'\)/)
  assert.match(window, /<progress max=\{100\} value=\{state.percent\}/)
  assert.match(window, /\{state.message\}/)
  assert.match(window, /t\('update:ready'\)/)
  assert.match(window, /t\('update:version', \{ current: state.currentVersion, next: state.version/)
  assert.match(window, /t\('update:restartHint'\)/)
  assert.match(window, /openUpdateRelease\)\}>\{t\('update:changes'\)\}/)
  assert.match(window, /deferUpdate\)\}>\{t\('update:later'\)\}/)
  assert.match(window, /onClick=\{restart\}>\{state.installerFallback \? t\('update:installer'\) : t\('update:restart'\)\}/)
  assert.deepEqual([t('update:current', { version: '1.2.3' }), t('update:newVersion', { version: '2.0.0' }), t('update:version', { current: '1.2.3', next: '2.0.0' })],
    ['현재 버전 1.2.3', '새 버전 2.0.0', '버전 1.2.3 → 2.0.0'])
  assert.deepEqual([t('update:latest'), t('update:ready'), t('update:restartHint'), t('update:changes'), t('update:later'), t('update:installer'), t('update:restart')],
    ['최신 버전을 사용 중입니다', '한울 업데이트 준비 완료', '한울을 다시 시작하면 새 버전이 설치됩니다.', '변경 내용 보기', '나중에', '설치 파일로 업데이트', '지금 다시 시작'])
  assert.match(window, /api.restartForUpdate\(\)/)
})

test('한울 정보 복사 및 미니 설정의 공용 업데이트 확인', () => {
  assert.equal(formatHanulInfo({ name: '한울', version: '1.2.3', electron: '45', chromium: '150', node: '24', license: 'MIT', copyright: '© 2026 samkbw' }),
    '한울 1.2.3\nElectron: 45\nChromium: 150\nNode: 24\n© 2026 samkbw\n라이선스: MIT')
  const main = source('main/help.ts')
  assert.match(main, /version: app.getVersion\(\)/)
  assert.match(main, /shell.openPath\(join\(app.getPath\('appData'\), 'han-ul', 'logs'\)\)/)
  assert.match(main, /home: 'https:\/\/github\.com\/samkbw\/han-ul',\s*issue: 'https:\/\/github\.com\/samkbw\/han-ul\/issues\/new'/)
  const about = source('renderer/src/help/AboutDialog.tsx')
  assert.match(about, /useBackdropDismiss\(onClose/)
  assert.match(about, /navigator.clipboard.writeText\(versionText\)/)
  assert.match(source('renderer/src/components/AccountsSettings.tsx'), /page === 'general' && <VersionSettings/)
  assert.match(source('renderer/src/help/VersionSettings.tsx'), /t\('settings:version', \{ version \}\)[\s\S]*checkUpdates\(\)[\s\S]*updateMenuLabel\(update\)/)
  assert.equal(t('settings:version', { version: '1.2.3' }), '버전 1.2.3')
  const ipc = source('main/ipc.ts')
  for (const channel of ['help.info', 'help.openLogs', 'help.openGithub', 'help.checkUpdates', 'help.hanulLicense', 'help.openSourceLicenses', 'help.openElectronLicense']) {
    assert.ok(ipc.includes(`'${channel}':`))
    assert.ok(source('shared/ipc-types.ts').includes(`'${channel}':`))
  }
})

test('GitHub release notes use the public API without credentials', () => {
  const help = source('main/help.ts')
  assert.match(help, /https:\/\/api\.github\.com\/repos\/samkbw\/han-ul\/releases\/tags\/v/)
  assert.doesNotMatch(help, /Authorization|GH_TOKEN|GITHUB_TOKEN/)
})

test('the update menu item and the settings button show the spinner while an update is prepared', () => {
  const menu = source('renderer/src/components/MenuBar.tsx')
  assert.match(menu, /<Item label=\{updateMenuLabel\(update\)\} busy=\{updateInProgress\(update\)\}/)
  assert.match(menu, /\{label\}\{busy && <span className="spinner update-menu-progress"/)
  assert.match(source('renderer/src/help/VersionSettings.tsx'), /updateMenuLabel\(update\)\}\{updateInProgress\(update\) && <span className="spinner update-menu-progress"/)
})
