import { test } from 'node:test'
import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Database from 'better-sqlite3'
import { pendingReleaseNotes, markReleaseShown } from '../src/main/update'
import { saveSetting } from '../src/main/store/settings'
import { progressMessage } from '../src/renderer/src/updateWindow/progressMessage'
import { initI18n } from '../src/shared/i18n'
import { updateErrorText } from '../src/main/updateError'
import { normalizeUpdateSettings, quietUpdate, releaseNotesFor, updateMenuLabel, type UpdateState } from '../src/shared/update'

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

test('a deferred ready update remains available from the help menu', () => {
  const state: UpdateState = { currentVersion: '1.0.0', version: '2.0.0', status: 'ready', deferred: true }
  assert.equal(updateMenuLabel(state), '다시 시작하여 업데이트')
  assert.equal(updateMenuLabel({ ...state, status: 'downloading' }), '업데이트 다운로드 중…')
  assert.equal(updateMenuLabel({ ...state, status: 'staging' }), '업데이트 미리 설치 중…')
})

test('update settings default to automatic and quiet, and none disables the ready menu', () => {
  const defaults = normalizeUpdateSettings()
  assert.deepEqual(defaults, { mode: 'default', allowPrerelease: false, enableWindowsBackgroundUpdates: true, showReleaseNotes: true })
  assert.equal(quietUpdate(defaults), true)
  for (const mode of ['start', 'manual', 'none'] as const) assert.equal(quietUpdate({ ...defaults, mode }), false)
  assert.equal(quietUpdate({ ...defaults, enableWindowsBackgroundUpdates: false }), false)
  assert.equal(updateMenuLabel({ currentVersion: '1', status: 'ready', settings: { ...defaults, mode: 'none' } }), '업데이트 확인…')
  const main = source('main/update.ts')
  assert.match(main, /settings.mode === 'none' \|\| \(!downloadedFile && !staged\)/)
  assert.match(main, /info.releaseNotes/)
  assert.match(main, /pending\?\.version === state.currentVersion/)
})

test('automatic release notes remember each shown version across upgrades and downgrades', t => {
  const db = new Database(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)')
  const start = (version: string) => pendingReleaseNotes(db, version, true, false)
  const download = (version: string) => saveSetting(db, 'update.releaseNotes', JSON.stringify({ version, notes: 'new' }))
  download('0.2.0')
  assert.equal(start('0.2.0')?.notes, 'new')
  markReleaseShown(db, '0.2.0')
  assert.equal(start('0.3.0')?.version, '0.3.0')
  markReleaseShown(db, '0.3.0')
  assert.equal(start('0.2.0'), undefined)
  download('0.3.0')
  assert.equal(start('0.3.0'), undefined)
})

test('waiting for a window or disabling notes does not mark the version shown', t => {
  const db = new Database(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)')
  const start = (version: string, enabled = true) => pendingReleaseNotes(db, version, enabled, false)
  assert.equal(start('0.2.0'), undefined)
  assert.equal(start('0.3.0')?.version, '0.3.0')
  assert.equal(start('0.3.0')?.version, '0.3.0')
  assert.equal(start('0.3.0', false), undefined)
  assert.equal(start('0.2.0', false), undefined)
  assert.equal(start('0.3.0')?.version, '0.3.0')
})

test('prerelease opt-in defaults off and applies when the next update check starts', () => {
  assert.equal(normalizeUpdateSettings({ mode: 'manual' }).allowPrerelease, false)
  assert.equal(normalizeUpdateSettings({ allowPrerelease: true }).allowPrerelease, true)
  assert.equal(normalizeUpdateSettings({ allowPrerelease: false }).allowPrerelease, false)
  const main = source('main/update.ts')
  assert.match(main, /autoUpdater.on\('checking-for-update', \(\) => \{\s*autoUpdater.allowPrerelease = settings.allowPrerelease/)
  assert.equal((main.match(/autoUpdater\.allowPrerelease\s*=/g) ?? []).length, 1)
})

test('automatic checks start after 30 seconds and repeat one hour after completion', () => {
  const main = source('main/update.ts')
  assert.match(main, /const FIRST_CHECK_DELAY = 30 \* 1000/)
  assert.match(main, /const CHECK_INTERVAL = 60 \* 60 \* 1000/)
  assert.match(main, /const schedule = \(delay = FIRST_CHECK_DELAY\) => \{\s*cancelScheduledCheck\(\)/)
  assert.match(main, /!app.isPackaged \|\| \(downloadedFile && !retryStaging\(\)\) \|\| staged \|\| quitting \|\| \(settings.mode !== 'default' && settings.mode !== 'start'\)\) return/)
  assert.match(main, /setTimeout\(async \(\) => \{\s*try \{ await check\(\) \}[\s\S]*?if \(checkTimer !== timer\) return\s*checkTimer = undefined\s*if \(settings.mode === 'default'\) schedule\(CHECK_INTERVAL\)\s*\}, delay\)/)
  assert.match(main, /if \(previous.mode !== settings.mode\) schedule\(\)/)
  assert.match(main, /downloadedFile = info.downloadedFile\s*cancelScheduledCheck\(\)/)
  assert.match(main, /\n  schedule\(\)\s*app.on\('before-quit', \(\) => \{\s*quitting = true\s*cancelScheduledCheck\(\)/)
})

test('staged replacement and normal installation use the appropriate exit paths', () => {
  const update = source('main/update.ts')
  assert.match(update, /autoUpdater.autoInstallOnAppQuit = false/)
  assert.match(update, /autoUpdater.quitAndInstall\(true, restart\)/)
  assert.match(update, /if \(sessionEnding \|\| quitting\)/)
  assert.match(update, /if \(quiet\) \{ app.quit\(\); return \}/)
  assert.match(update, /win.on\('session-end'/)
  assert.match(update, /if \(file && settings.enableWindowsBackgroundUpdates && settings.mode !== 'none'\)[\s\S]*?await stageUpdate\(file, version\)/)
  assert.match(update, /!restart && \(!settings.enableWindowsBackgroundUpdates \|\| stagingFailed\)/)
  assert.match(update, /let staged = previousStage\?\.phase === 'ready'/)
  assert.match(update, /staged && settings.mode !== 'none' && settings.enableWindowsBackgroundUpdates/)
  assert.match(update, /if \(await launchReplacement\(restart\)\) \{\s*app.quit\(\)\s*return\s*\}\s*staged = false/)
  assert.match(update, /installerFallback: true/)
  assert.match(update, /if \(staged\) \{\s*offerInstallerFallback\(error\)\s*if \(restart\) throw error\s*return/)
  assert.match(update, /const offerInstallerFallback = [\s\S]*?staged = false\s*stagingFailed = true\s*publish\(\{[^}]*installerFallback: true[^}]*preparing: false/)
  const index = source('main/index.ts')
  assert.match(index, /if \(await launchReplacement\(true\)\) \{\s*app.quit\(\)\s*return\s*\}\s*stagedUpdate = undefined\s*\} catch \(error\) \{[^}]*dialog.showErrorBox[^}]*\}\s*\}\s*initNotices\(db\)/)
  assert.match(index, /stagedUpdate.phase !== 'ready' \|\|\s*\(updateSettings.mode !== 'none' && updateSettings.enableWindowsBackgroundUpdates\)/)
  assert.match(index, /quit: quitWithUpdate/)
})

test('startup progress is tied to updated launch and first app window ready', () => {
  const index = source('main/index.ts')
  assert.match(index, /app.isPackaged && process.argv.includes\('--updated'\)/)
  assert.match(index, /void showUpdateProgress\('starting', ICON\)\s*\}\s*if \(updatedLaunch\) showStartupProgress\(\)/)
  assert.match(index, /let stagedUpdate = await readStage\(showStartupProgress\)/)
  assert.match(index, /const shown = \(\): void => \{[\s\S]*?windows.show\(win\)\s*if \(!backgroundStarted\) closeUpdateProgress\(\)/)
  assert.match(index, /assignments.assign\(win.webContents.id, [^\n]*, shown\)/)
  assert.match(source('main/update.ts'), /await showUpdateProgress\('preparing'/)
})

test('only transition progress uses a separate sandboxed window', async () => {
  const config = readFileSync(new URL('../electron.vite.config.ts', import.meta.url), 'utf8')
  const windows = source('main/updateWindows/windows.ts')
  assert.match(config, /update: resolve\('src\/renderer\/update.html'\)/)
  assert.doesNotMatch(config, /src\/preload\/update.ts/)
  assert.match(windows, /sandbox: true, contextIsolation: true, nodeIntegration: false/)
  assert.equal((windows.match(/new BrowserWindow/g) ?? []).length, 1)
  assert.doesNotMatch(windows, /openUpdateWindow|renderer\/index\.html|data:text\/html/)
  const entry = source('renderer/src/updateWindow/main.tsx')
  assert.match(windows, /lang: i18n.language/)
  assert.match(entry, /textContent = progressMessage\(view\)/)
  await initI18n('ko')
  assert.equal(progressMessage('starting'), '한울 시작 중…')
  assert.equal(progressMessage('preparing'), '업데이트 준비 중…')
  assert.doesNotMatch(entry, /import\('\.\/notice'\)/)
})

test('an open check window stays for the ready update and the ready menu opens it instead of restarting', () => {
  const main = source('main/update.ts')
  assert.match(main, /if \(settings.mode === 'none'\) popupOwner = undefined\s*publish\(\{ status: 'ready'/)
  const check = /ipcMain.handle\(UPDATE_CHECK_CHANNEL[\s\S]*?\n  \}\)/.exec(main)?.[0] ?? ''
  assert.match(check, /openPopup\(event.sender.id\)/)
  assert.doesNotMatch(check, /install\(/)
  const popup = source('renderer/src/update/UpdateNotice.tsx')
  assert.match(popup, /ready \? <>[\s\S]*?t\('update:restartStops'\)[\s\S]*?<\/> : <>/)
})

test('update popup belongs to one renderer and waits for a visible window', () => {
  const main = source('main/update.ts')
  assert.match(main, /popup: popupOwner === id/)
  assert.match(main, /openPopup\(event.sender.id\)/)
  assert.match(main, /win.isVisible\(\) && !win.isMinimized\(\)/)
  assert.match(main, /windows.find\(win => win.isFocused\(\)\)/)
  assert.match(main, /win.on\('show', reconsider\)/)
  assert.match(main, /win.on\('minimize', hidden\)/)
  assert.match(main, /popupOwner === undefined && BrowserWindow.getAllWindows/)
  assert.match(main, /showNotice\(/)
  assert.match(source('renderer/src/App.tsx'), /<UpdateWindow \/>/)
  const popup = source('renderer/src/update/UpdateNotice.tsx')
  assert.match(popup, /state\?\.popup/)
  assert.match(popup, /showModal\(\)/)
  assert.match(popup, /useBackdropDismiss\(/)
  assert.match(popup, /t\('update:preparing'\)/)
  assert.match(popup, /restartRequested \|\| state.preparing === true/)
  assert.match(main, /status: 'ready', deferred: false, preparing: false/)
})

test('transition progress records creation, loading, readiness and show with loop lag', () => {
  const timing = source('main/updateWindows/timing.ts')
  const windows = source('main/updateWindows/windows.ts')
  for (const stage of ['request', 'created', 'did-start-loading', 'dom-ready', 'did-finish-load', 'ready-to-show', 'first-setImmediate', 'main-loop-delay']) {
    assert.ok(timing.includes(stage), stage)
  }
  assert.equal((windows.match(/timing\.attach\(win\)/g) ?? []).length, 1)
  assert.equal((windows.match(/timing\.mark\('show-call'\)/g) ?? []).length, 1)
  assert.match(timing, /clearInterval\(timer\)/)
})

test('a replacement failure is announced once and the next update check restages from scratch', () => {
  const update = source('main/update.ts')
  const staged = source('main/updateWindows/staged.ts')
  // 시작할 때 남은 실패는 한 번만 알리고 알림 표시를 남긴다.
  assert.match(update, /if \(!failedStage.notified\) \{\s*showNotice\(\{ title: t\('update:failed'\), body: failureNotice\(failedStage\) \}[\s\S]*?markFailureNotified\(failedStage\)/)
  // 같은 버전을 받으면 다시 알리지 않고 설치 파일로 업데이트를 고르게 한다.
  assert.match(update, /failedStage\?\.version === version[\s\S]*?offerInstallerFallback\(failed.reason, version, false\)\s*return/)
  assert.match(update, /if \(notify\) showNotice/)
  assert.match(update, /notify = !retrying/)
  // 그 뒤 주기·수동 확인은 처음부터 다시 미리 설치한다.
  assert.match(update, /offerInstallerFallback = [\s\S]*?schedule\(CHECK_INTERVAL\)/)
  // 확인은 항상 최신 버전을 찾고, 받은 버전(update-downloaded)으로 다시 미리 설치한다.
  assert.doesNotMatch(update, /restage/)
  assert.match(update, /if \(retryStaging\(\)\) \{[\s\S]*?downloadedFile = undefined\s*stagingFailed = false\s*retrying = true\s*\}\s*checking = \(async \(\) => \{\s*publish\(\{ status: 'checking'[^}]*installerFallback: false \}\)\s*const result = await checkForUpdates\(\)/)
  assert.match(update, /if \(\(!downloadedFile \|\| retryStaging\(\)\) && !staged && state.status !== 'downloading'\) void check\(\)/)
  assert.match(update, /downloadedFile = info.downloadedFile[\s\S]*?await prepareDownloadedUpdate\(info.downloadedFile, info.version\)/)
  // 미리 설치는 남은 실패 기록을 이유로 바로 실패하지 않고 .new를 지운 뒤 다시 시작한다.
  assert.doesNotMatch(staged, /state\?\.phase === 'failed' && state\.version === version\) throw/)
  const preparation = source('main/updateWindows/stagePreparation.ts')
  assert.match(staged, /await prepareStage\(stateFile\(\), pending, app.getVersion\(\)/)
  assert.match(preparation, /existsSync\(live \+ '\.old'\)[\s\S]*?throw new Error\('Interrupted replacement requires recovery'\)[\s\S]*?removeStage\(next\)[\s\S]*?unlinkSync\(file\)[\s\S]*?return start\(\)/)
  assert.match(staged, /if \(phase === 'failed'\) pending.notified = true/)
  // 알림은 Restart Manager가 찾은 프로세스를 앞에 보인다.
  assert.match(update, /failed.holders \? t\('update:inUse', \{ process: failed.holders \}\)/)
})

test('public updates keep signed URL queries out of the log', () => {
  const update = source('main/update.ts')
  assert.doesNotMatch(update, /GH_TOKEN|GITHUB_TOKEN/)
  assert.match(update, /function updaterLog[\s\S]*?\.replace\(.*'\$1\?\[redacted\]'\)/)
  const builder = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  assert.doesNotMatch(builder, /private:\s*true/)
})

test('업데이트 오류는 원문 대신 쉬운 문구로 보여 준다', () => {
  const missing = Object.assign(new Error('Cannot find latest.yml: HttpError: 404 Headers: {}'), { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' })
  assert.match(updateErrorText(missing), /아직 올라오지 않았습니다/)
  assert.match(updateErrorText(new Error('net::ERR_INTERNET_DISCONNECTED')), /인터넷 연결/)
  for (const error of [missing, new Error('HttpError: 500 Headers'), undefined]) assert.doesNotMatch(updateErrorText(error), /Http|Headers|undefined/)
})

test('릴리스 노트는 Windows 언어에 맞는 하나만 보여 준다', () => {
  const markdown = '## English\n- New\n\n## 한국어\n- 새 기능\n\n## Links\n[Code signing policy](https://example.com)'
  assert.equal(releaseNotesFor(markdown, 'ko-KR'), '- 새 기능')
  assert.equal(releaseNotesFor(markdown, 'en-US'), '- New')
  assert.equal(releaseNotesFor(markdown, 'ja'), '- New')
  assert.equal(releaseNotesFor('\nEnglish\n\nNew\n\n한국어\n\n새 기능\n', 'ko'), '새 기능')
  assert.equal(releaseNotesFor('English is one word here', 'ko'), 'English is one word here')
})
