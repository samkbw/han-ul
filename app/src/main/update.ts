import { t } from '../shared/i18n'
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { errMsg, log } from './log'
import { updateErrorText } from './updateError'
import { isNoticeWindow, showNotice } from './notify/popup'
import { discardReadyStage, keepComparisonInstaller, launchReplacement, markFailureNotified, stageUpdate } from './updateWindows/staged'
import { newerVersion, type StageState } from './updateWindows/stageState'
import { checkForUpdates } from './updateCheck'
import { githubReleaseNotes } from './help'
import { readSetting, saveSetting } from './store/settings'
import type { DB } from './store/db'
import { closeUpdateProgress, showUpdateProgress } from './updateWindows/windows'
import {
  UPDATE_STATE_CHANNEL, UPDATE_STATE_EVENT, UPDATE_CHECK_CHANNEL, UPDATE_DEFER_CHANNEL,
  UPDATE_RELEASE_CHANNEL, UPDATE_RESTART_CHANNEL, UPDATE_CLOSE_CHANNEL, UPDATE_SETTINGS_CHANNEL,
  normalizeUpdateSettings, quietUpdate, type UpdateSettings, type UpdateReleaseNotes, type UpdateState
} from '../shared/update'

const FIRST_CHECK_DELAY = 30 * 1000
const CHECK_INTERVAL = 60 * 60 * 1000
// VS Code와 같게: 재시작 직전 확인이 이 안에 끝나지 않으면 준비된 버전으로 재시작한다.
const RESTART_CHECK_WAIT = 2000

// Installer logs are written next to the pending installer, including the elevated pass.
export function importInstallLog(): void {
  if (!process.env.LOCALAPPDATA) return
  const file = join(process.env.LOCALAPPDATA, 'han-ul-updater', 'pending', 'hanul-install.log')
  try {
    const contents = readFileSync(file, 'utf16le')
    let startTick: number | undefined
    for (const line of contents.trim().split(/\r?\n/)) {
      if (!line.trim()) continue
      const entry = /^(\d+) ms \| (?:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) \| )?(.+)$/.exec(line)
      if (entry) {
        const tick = Number(entry[1])
        if (entry[3].startsWith('installer start (')) startTick = tick
        if (startTick !== undefined && tick >= startTick) {
          log.info('update-install', `${tick - startTick} ms | ${entry[2] ? `${entry[2]} | ` : ''}${entry[3]}`)
          continue
        }
      }
      log.info('update-install', line)
    }
    unlinkSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('update', `설치 로그 읽기 오류: ${errMsg(error)}`)
  }
}

function updaterLog(message: unknown): string {
  // HTTP errors can include response headers and signed redirect URLs.
  return String(message).split(/\r?\n/, 1)[0].replace(/(https?:\/\/[^\s"'?]+)\?[^\s"']+/g, '$1?[redacted]')
}

export let resumeUpdates = () => {}
let quitNormally = () => app.quit()
export function quitWithUpdate(): void { quitNormally() }

export function readUpdateSettings(db: DB): UpdateSettings {
  try { return normalizeUpdateSettings(JSON.parse(readSetting(db, 'update.settings') ?? 'null')) }
  catch { return normalizeUpdateSettings() }
}

// 교체 모드가 남긴 실패 기록을 알림 문구로 만든다(파일을 사용 중이던 프로세스가 있으면 앞에 보인다).
export const failureNotice = (failed: StageState): string =>
  (failed.holders ? t('update:inUse', { process: failed.holders }) : failed.reason + ' ') +
  t('update:installerAvailable')

export function pendingReleaseNotes(db: DB, version: string, enabled: boolean, updated: boolean): UpdateReleaseNotes | undefined {
  const lastVersion = readSetting(db, 'update.lastVersion')
  saveSetting(db, 'update.lastVersion', version)
  const pending = JSON.parse(readSetting(db, 'update.releaseNotes') ?? 'null') as UpdateReleaseNotes | null
  if (!enabled || readSetting(db, 'update.releaseShown.' + version)) {
    if (pending?.version === version) saveSetting(db, 'update.releaseNotes', 'null')
    return
  }
  if (pending?.version === version) return pending
  if (lastVersion ? lastVersion !== version : updated) {
    const notes = { version, notes: '' }
    saveSetting(db, 'update.releaseNotes', JSON.stringify(notes))
    return notes
  }
}

export function markReleaseShown(db: DB, version: string): void {
  saveSetting(db, 'update.releaseShown.' + version, '1')
  const pending = JSON.parse(readSetting(db, 'update.releaseNotes') ?? 'null') as UpdateReleaseNotes | null
  if (pending?.version === version) saveSetting(db, 'update.releaseNotes', 'null')
}

export function startUpdates(icon: string, isAppWindow: (id: number) => boolean, db: DB, previousStage: StageState | undefined, prepareExit: () => Promise<boolean>, resumeEditing: () => void): void {
  let settings = readUpdateSettings(db)
  let state: UpdateState = { currentVersion: app.getVersion(), status: 'idle', settings }
  let releaseNotes: UpdateReleaseNotes | undefined
  let releaseOwner: number | undefined
  let releaseLoading = false
  if (app.isPackaged) {
    try {
      releaseNotes = pendingReleaseNotes(db, state.currentVersion, settings.showReleaseNotes, process.argv.includes('--updated'))
    } catch (error) { log.warn('update', `변경 내용 읽기 오류: ${errMsg(error)}`) }
  }
  let downloadedFile: string | undefined
  let stagingFailed = false
  let staged = previousStage?.phase === 'ready'
  if (staged && previousStage) state = { ...state, status: 'ready', version: previousStage.version }
  // 지난 교체 실패: 알림은 한 번만 띄우고, 같은 버전을 처음 받으면 설치 파일로 업데이트를 고르게 한다.
  let failedStage = previousStage?.phase === 'failed' ? previousStage : undefined
  if (failedStage) {
    state = { ...state, status: 'error', message: failedStage.reason }
    log.error('update', '지난 교체 실패 ' + failedStage.version + ': ' + failedStage.reason)
    if (!failedStage.notified) {
      showNotice({ title: t('update:failed'), body: failureNotice(failedStage) }, () => app.emit('activate'))
      markFailureNotified(failedStage)
    }
  }
  let started = 0
  const elapsed = () => Math.round(performance.now() - started)
  let downloadStarted = 0
  let transferred: number | undefined
  let quitStarted: number | undefined
  let checkTimer: ReturnType<typeof setTimeout> | undefined
  let checking: Promise<void> | undefined
  let installing: 'restart' | 'quiet' | undefined
  let sessionEnding = false
  let quitting = false

  const popupWindows = new Set<number>()
  let popupOwner: number | undefined
  const stateFor = (id: number): UpdateState => ({ ...state, popup: popupOwner === id, releaseNotes: releaseOwner === id ? releaseNotes : undefined })
  const publish = (next: Partial<UpdateState>) => {
    state = { ...state, ...next }
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && isAppWindow(win.webContents.id)) {
        win.webContents.send(UPDATE_STATE_EVENT, stateFor(win.webContents.id))
      }
    }
  }
  const openPopup = (id: number) => {
    popupOwner = id
    publish({})
    log.info('update', `popup window=${id}`)
  }
  const openReady = () => {
    if (quitting || sessionEnding || installing !== undefined || releaseOwner !== undefined) return
    const windows = BrowserWindow.getAllWindows().filter(win => !win.isDestroyed() &&
      isAppWindow(win.webContents.id) && popupWindows.has(win.webContents.id) && win.isVisible() && !win.isMinimized())
    const owner = windows.find(win => win.webContents.id === popupOwner)
      ?? windows.find(win => win.isFocused()) ?? windows[0]
    if (!owner) return
    if (releaseNotes && !releaseLoading && settings.showReleaseNotes && popupOwner === undefined) {
      releaseOwner = owner.webContents.id
      publish({})
      try { markReleaseShown(db, releaseNotes.version) }
      catch (error) { log.warn('update', `변경 내용 확인 기록 오류: ${errMsg(error)}`) }
      log.info('update', `변경 내용 표시 ${releaseNotes.version}`)
      return
    }
    if (settings.mode !== 'none' && ((state.status === 'ready' && !quietUpdate(settings)) || stagingFailed) && !state.deferred) openPopup(owner.webContents.id)
  }
  const dismiss = (id: number) => {
    if (releaseOwner === id) {
      releaseOwner = undefined
      releaseNotes = undefined
      publish({})
      openReady()
      return
    }
    if (popupOwner !== id || installing !== undefined) return
    popupOwner = undefined
    publish(state.status === 'ready' ? { deferred: true } : {})
    openReady()
  }
  const releasePopup = (id: number) => {
    if (releaseOwner === id) { releaseOwner = undefined; releaseNotes = undefined }
    else if (popupOwner === id) popupOwner = undefined
    else return
    publish({})
    openReady()
  }
  // 다시 미리 설치가 또 실패하면 이미 알린 실패라 알림을 다시 띄우지 않는다.
  let retrying = false
  // 미리 설치 실패 뒤의 확인은 정상 흐름처럼 최신 버전을 찾고, 받은 버전으로 처음부터 다시 미리 설치한다(stageUpdate가 failed·.new 정리).
  const retryStaging = () => stagingFailed && !!downloadedFile && settings.enableWindowsBackgroundUpdates
  // electron-updater는 진행 중인 확인을 함께 쓰므로, 확인 이벤트는 온 시점에 준비된 버전이 있는지로 처리한다.
  // 있으면 준비 상태를 그대로 두고(더 새 버전은 findNewer가 찾는다), 없으면 바로 받는다.
  const hasReady = () => staged || !!downloadedFile
  const startDownload = (version: string) => {
    downloadStarted = performance.now()
    transferred = undefined
    publish({ status: 'downloading', version, percent: 0, message: undefined, installerFallback: false, preparing: false })
    // 실패는 autoUpdater의 error 이벤트가 처리한다.
    void autoUpdater.downloadUpdate().catch(() => {})
  }
  // 준비된 버전이 있을 때의 확인. 화면의 준비 상태는 그대로 두고 더 새 버전만 찾는다(VS Code의 overwrite 확인).
  let newerCheck: Promise<string | undefined> | undefined
  const findNewer = () => newerCheck ??= (async () => {
    const ready = state.version
    log.info('update', `준비된 ${ready ?? '?'}보다 새 버전 확인 시작`)
    try {
      const checked = await autoUpdater.checkForUpdates()
      const found = checked?.isUpdateAvailable && ready && newerVersion(checked.updateInfo.version, ready) ? checked.updateInfo.version : undefined
      log.info('update', `준비된 ${ready ?? '?'}보다 새 버전 ${found ?? '없음'} ${elapsed()}ms`)
      return found
    } catch { return undefined } // 오류는 autoUpdater의 error 이벤트가 기록한다.
  })().finally(() => { newerCheck = undefined })
  // 준비된 버전을 버리고 더 새 버전을 받는다. 받기 시작하면 pending이 비워져 준비된 버전은 더 설치할 수 없다.
  const replaceReady = (version: string): boolean => {
    if (staged && !discardReadyStage()) return false
    log.info('update', `준비된 ${state.version} 대신 ${version} 받기`)
    staged = false
    downloadedFile = undefined
    stagingFailed = false
    startDownload(version)
    return true
  }
  const check = () => {
    if (settings.mode === 'none' || installing !== undefined || quitting || state.status === 'downloading' || state.status === 'staging') return Promise.resolve()
    if (checking) return checking
    if (hasReady() && !retryStaging()) {
      checking = findNewer().then(version => {
        if (version && installing === undefined && !quitting && !sessionEnding && settings.mode !== 'none' && state.status === 'ready') replaceReady(version)
      }).finally(() => { checking = undefined })
      return checking
    }
    if (retryStaging()) {
      log.info('update', '업데이트 확인: 실패한 미리 설치 뒤 최신 버전 다시 확인')
      downloadedFile = undefined
      stagingFailed = false
      retrying = true
    }
    checking = (async () => {
      publish({ status: 'checking', version: undefined, message: undefined, percent: undefined, installerFallback: false })
      const result = await checkForUpdates()
      if (result.status === 'development') publish({ status: 'development' })
      else if (result.status === 'error') publish({ status: 'error', message: result.message })
    })().finally(() => { checking = undefined })
    return checking
  }
  const offerInstallerFallback = (error: unknown, version = state.version, notify = !retrying) => {
    staged = false
    stagingFailed = true
    publish({ status: 'ready', version, installerFallback: true, message: errMsg(error), deferred: false, preparing: false })
    retrying = false
    if (notify) showNotice({ title: t('update:failed'), body: t('update:chooseInstaller') }, () => app.emit('activate'))
    openReady()
    // 다음 업데이트 확인(주기·수동) 때 남은 실패 기록과 .new를 정리하고 처음부터 다시 미리 설치한다.
    schedule(CHECK_INTERVAL)
  }
  // 설치할 다운로드본이 없으면 설치 파일로 업데이트할 수 없으므로 처음부터 다시 받는다.
  const redownload = async () => {
    installing = undefined
    staged = false
    publish({ status: 'idle', version: undefined, preparing: false })
    schedule()
    await check()
  }
  let checkedBeforeRestart = false
  let installRequested = false // 이 뒤의 error 이벤트는 새 버전 확인이 아니라 설치 실패다
  const install = async (restart: boolean, requestedAt = performance.now()) => {
    if (installing !== undefined || quitting || sessionEnding) return
    if (settings.mode === 'none' || (!downloadedFile && !staged) || state.status === 'staging' || (!restart && (!settings.enableWindowsBackgroundUpdates || stagingFailed))) {
      if (restart) throw new Error(t('update:noUpdate'))
      app.quit()
      return
    }
    installing = restart ? 'restart' : 'quiet'
    if (restart) publish({ preparing: true })
    if (restart && !checkedBeforeRestart) {
      checkedBeforeRestart = true
      const newer = await Promise.race([findNewer(), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), RESTART_CHECK_WAIT))])
      if (quitting || sessionEnding) { installing = undefined; publish({ preparing: false }); return }
      if (newer && replaceReady(newer)) { installing = undefined; return }
    }
    if (!await prepareExit()) {
      installing = undefined
      publish({ preparing: false })
      return
    }
    const t0 = performance.now()
    try {
      if (restart && !staged) await showUpdateProgress('preparing', icon, requestedAt)
      if (installing === undefined) return
      if (sessionEnding || quitting) { resumeEditing(); closeUpdateProgress(); installing = undefined; publish({ preparing: false }); return }
      if (staged) {
        if (await launchReplacement(restart, restart || !!downloadedFile)) {
          app.quit()
          return
        }
        staged = false
        if (!downloadedFile) {
          if (restart) {
            resumeEditing()
            await redownload()
          } else app.quit()
          return
        }
        if (restart) await showUpdateProgress('preparing', icon, requestedAt)
        if (installing === undefined) return
        if (sessionEnding || quitting) { resumeEditing(); closeUpdateProgress(); installing = undefined; publish({ preparing: false }); return }
      }
      // Both install paths wait for this initiating process to exit before replacing files.
      if (!downloadedFile) throw new Error(t('update:missingInstaller'))
      writeFileSync(downloadedFile + '.hanul-exit', String(process.pid), 'utf8')
      log.info('update', `${restart ? '다시 시작' : '일반 종료'} 설치 요청 ${Math.round(performance.now() - t0)}ms`)
      installRequested = true
      autoUpdater.quitAndInstall(true, restart)
    } catch (error) {
      installing = undefined
      closeUpdateProgress()
      log.error('update', `설치 요청 오류 ${Math.round(performance.now() - t0)}ms: ${errMsg(error)}`)
      if (staged && !downloadedFile) {
        if (!restart) { app.quit(); return }
        resumeEditing()
        await redownload()
        throw error
      }
      if (restart || staged) resumeEditing()
      if (staged) {
        offerInstallerFallback(error)
        if (restart) throw error
        return
      }
      if (restart) { publish({ status: 'ready', deferred: false, preparing: false, message: errMsg(error) }); openReady(); throw error }
      app.quit()
    }
  }
  const allowed = (event: Electron.IpcMainInvokeEvent) => {
    if (!isAppWindow(event.sender.id)) throw new Error(t('update:invalidWindow'))
  }
  ipcMain.handle(UPDATE_STATE_CHANNEL, (event, popupHost?: boolean) => {
    allowed(event)
    if (popupHost === true) {
      popupWindows.add(event.sender.id)
      if (popupOwner === undefined) openReady()
    } else if (popupHost === false) {
      popupWindows.delete(event.sender.id)
      releasePopup(event.sender.id)
    }
    return stateFor(event.sender.id)
  })
  ipcMain.handle(UPDATE_CHECK_CHANNEL, event => {
    allowed(event)
    if (settings.mode === 'none' || installing !== undefined || quitting || releaseOwner === event.sender.id) return
    openPopup(event.sender.id)
    void check()
  })
  const cancelScheduledCheck = () => {
    clearTimeout(checkTimer)
    checkTimer = undefined
  }
  const schedule = (delay = FIRST_CHECK_DELAY) => {
    cancelScheduledCheck()
    if (!app.isPackaged || quitting || (settings.mode !== 'default' && settings.mode !== 'start')) return
    const timer = setTimeout(async () => {
      try { await check() }
      catch (error) { log.error('update', `예약 확인 오류: ${errMsg(error)}`) }
      if (checkTimer !== timer) return
      checkTimer = undefined
      if (settings.mode === 'default') schedule(CHECK_INTERVAL)
    }, delay)
    checkTimer = timer
  }
  ipcMain.handle(UPDATE_SETTINGS_CHANNEL, (event, patch: Partial<UpdateSettings>) => {
    allowed(event)
    if (installing !== undefined || quitting) throw new Error(t('update:lockedSettings'))
    const previous = settings
    const next = normalizeUpdateSettings({ ...settings, ...patch })
    saveSetting(db, 'update.settings', JSON.stringify(next))
    settings = next
    log.info('update', `설정 변경 ${JSON.stringify(settings)}`)
    if (!settings.showReleaseNotes) {
      releaseNotes = undefined
      releaseOwner = undefined
      try {
        const pending = JSON.parse(readSetting(db, 'update.releaseNotes') ?? 'null') as UpdateReleaseNotes | null
        if (pending?.version === state.currentVersion) saveSetting(db, 'update.releaseNotes', 'null')
      } catch (error) { log.warn('update', `변경 내용 기록 오류: ${errMsg(error)}`) }
    }
    if (settings.mode === 'none' || (quietUpdate(settings) && state.status === 'ready')) popupOwner = undefined
    publish({ settings })
    if (previous.mode !== settings.mode) schedule()
    openReady()
    if (app.isPackaged && (!previous.enableWindowsBackgroundUpdates || previous.mode === 'none') &&
        settings.enableWindowsBackgroundUpdates && settings.mode !== 'none' &&
        state.status === 'ready' && state.version && downloadedFile && !staged && !stagingFailed) {
      void prepareDownloadedUpdate(downloadedFile, state.version)
    }
  })
  ipcMain.handle(UPDATE_CLOSE_CHANNEL, event => { allowed(event); dismiss(event.sender.id) })
  ipcMain.handle(UPDATE_DEFER_CHANNEL, event => { allowed(event); dismiss(event.sender.id) })
  ipcMain.handle(UPDATE_RELEASE_CHANNEL, async event => {
    allowed(event)
    const version = releaseOwner === event.sender.id ? releaseNotes?.version : state.version
    if (!version) throw new Error(t('update:noVersion'))
    await shell.openExternal('https://github.com/samkbw/han-ul/releases/tag/v' + encodeURIComponent(version))
  })
  ipcMain.handle(UPDATE_RESTART_CHANNEL, event => { const requestedAt = performance.now(); allowed(event); return install(true, requestedAt) })
  quitNormally = () => { void install(false) }

  // Windows reports session shutdown via windows, including tray-only prewarmed windows.
  const watchSession = (win: BrowserWindow) => {
    const id = win.webContents.id
    const reconsider = () => { if (popupOwner === undefined) openReady() }
    win.on('show', reconsider)
    win.on('restore', reconsider)
    win.on('focus', reconsider)
    const hidden = () => {
      if (installing === undefined) releasePopup(id)
    }
    win.on('hide', hidden)
    win.on('minimize', hidden)
    win.on('closed', () => {
      popupWindows.delete(id)
      releasePopup(id)
    })
    win.on('session-end', () => {
      if (sessionEnding) return
      sessionEnding = true
      log.info('update', 'Windows 세션 종료')
      if (staged && settings.mode !== 'none' && settings.enableWindowsBackgroundUpdates && installing === undefined) {
        installing = 'quiet'
        void launchReplacement(false, !!downloadedFile).then(launched => {
          if (launched) return
          staged = false
          installing = undefined
        }).catch(error => {
          installing = undefined
          log.error('update', errMsg(error))
          if (downloadedFile) offerInstallerFallback(error)
          else { staged = false; publish({ status: 'idle', version: undefined }); schedule() }
        })
      }
    })
  }
  for (const win of BrowserWindow.getAllWindows()) watchSession(win)
  app.on('browser-window-created', (_event, win) => watchSession(win))
  if (!app.isPackaged) return

  importInstallLog()
  // 준비된 버전을 버린 뒤에만 받아야 하므로 받기는 startDownload가 직접 시작한다.
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.logger = {
    info: message => log.info('updater', updaterLog(message)),
    warn: message => log.warn('updater', updaterLog(message)),
    error: message => log.error('updater', updaterLog(message))
  }
  autoUpdater.on('checking-for-update', () => {
    autoUpdater.allowPrerelease = settings.allowPrerelease
    started = performance.now()
    if (hasReady()) return
    publish({ status: 'checking' })
    log.info('update', '확인 시작')
  })
  autoUpdater.on('update-available', info => {
    if (hasReady()) return
    if (settings.mode === 'none') { publish({ status: 'idle' }); return }
    log.info('update', `새 버전 ${info.version} 확인 ${elapsed()}ms`)
    startDownload(info.version)
  })
  autoUpdater.on('download-progress', progress => {
    transferred = progress.transferred
    publish({ percent: progress.percent })
  })
  autoUpdater.on('update-not-available', () => {
    if (hasReady()) return
    publish({ status: 'latest', version: undefined })
    log.info('update', `최신 버전 ${elapsed()}ms`)
  })
  async function prepareDownloadedUpdate(file: string | undefined, version: string): Promise<void> {
    if (file && failedStage?.version === version && settings.enableWindowsBackgroundUpdates && settings.mode !== 'none') {
      // 시작할 때 이미 알린 실패라 알림 없이 설치 파일로 업데이트를 고르게 한다.
      const failed = failedStage
      failedStage = undefined
      offerInstallerFallback(failed.reason, version, false)
      return
    }
    failedStage = undefined
    if (file && settings.enableWindowsBackgroundUpdates && settings.mode !== 'none') {
      publish({ status: 'staging', version, percent: 100 })
      try { staged = await stageUpdate(file, version) }
      catch (error) {
        log.error('update', '미리 설치 실패: ' + errMsg(error))
        offerInstallerFallback(error, version)
        return
      }
    }
    retrying = false
    if (settings.mode === 'none') popupOwner = undefined
    publish({ status: 'ready', version, percent: 100, deferred: false, installerFallback: false, message: undefined })
    if (!quitting && !sessionEnding && settings.mode !== 'none' && !quietUpdate(settings)) {
      openReady()
      if (popupOwner === undefined && BrowserWindow.getAllWindows().some(win => isNoticeWindow(win) && win.isVisible())) {
        showNotice({ title: t('update:ready'), body: t('update:restartHint'), action: t('common:viewInApp') }, () => {
          if (state.deferred || quitting || installing !== undefined) return
          const win = BrowserWindow.getAllWindows().find(win => popupWindows.has(win.webContents.id))
          if (win) {
            if (win.isMinimized()) win.restore()
            win.show()
            win.focus()
            openReady()
          } else app.emit('activate')
        })
      }
    }
  }
  autoUpdater.on('update-downloaded', async info => {
    if (state.settings?.mode === 'none') {
      publish({ status: 'idle', version: undefined, percent: undefined })
      return
    }
    log.info('update', `다운로드 완료 ${info.version} ${Math.round(performance.now() - downloadStarted)}ms (확인 포함 ${elapsed()}ms, 전송 ${transferred ?? '캐시 또는 미집계'} bytes)`)
    const notes = typeof info.releaseNotes === 'string' ? info.releaseNotes : info.releaseNotes?.map(entry => entry.note ?? '').join('\n\n') ?? ''
    try { saveSetting(db, 'update.releaseNotes', JSON.stringify({ version: info.version, notes })) }
    catch (error) { log.warn('update', `변경 내용 저장 오류: ${errMsg(error)}`) }
    await keepComparisonInstaller(info.downloadedFile)
    downloadedFile = info.downloadedFile
    await prepareDownloadedUpdate(info.downloadedFile, info.version)
  })
  autoUpdater.on('error', error => {
    log.error('update', `오류 ${elapsed()}ms: ${updaterLog(error)}`)
    if (hasReady() && !installRequested) return
    installRequested = false
    if (installing !== undefined && !quitting) {
      const quiet = installing === 'quiet'
      installing = undefined
      if (quiet) { app.quit(); return }
      resumeEditing()
      closeUpdateProgress()
      publish({ status: 'ready', deferred: false, preparing: false, message: errMsg(error) })
      openReady()
    } else if (!hasReady()) publish({ status: 'error', message: updateErrorText(error) })
  })
  resumeUpdates = () => {
    quitting = false
    quitStarted = undefined
    schedule()
  }
  schedule()
  app.on('before-quit', () => {
    quitting = true
    cancelScheduledCheck()
    if (quitStarted === undefined) {
      quitStarted = performance.now()
      log.info('update', '앱 종료 시작')
    }
  })
  app.on('quit', () => {
    if (quitStarted !== undefined) log.info('update', `앱 종료 완료 ${Math.round(performance.now() - quitStarted)}ms`)
  })
  log.info('update', `시작 설정 ${JSON.stringify(settings)}`)
  if (releaseNotes && !releaseNotes.notes) {
    const pending = releaseNotes
    const started = performance.now()
    releaseLoading = true
    log.info('update', `GitHub 변경 내용 확인 시작 ${pending.version}`)
    void githubReleaseNotes(pending.version).then(notes => {
      if (releaseNotes === pending) releaseNotes = { ...pending, notes }
      log.info('update', `GitHub 변경 내용 확인 완료 ${Math.round(performance.now() - started)}ms`)
    }).catch(error => log.warn('update', `GitHub 변경 내용 확인 오류 ${Math.round(performance.now() - started)}ms: ${errMsg(error)}`))
      .finally(() => { releaseLoading = false; openReady() })
  }
}
