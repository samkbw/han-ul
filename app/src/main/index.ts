// 앱 시작·종료, 창 만들기(여러 창)
import { t } from '../shared/i18n'
import { app, BrowserWindow, ipcMain, nativeImage, nativeTheme, shell, screen, dialog, powerMonitor } from 'electron'
import { join } from 'node:path'
import { editorSessions, WindowRoles, FRAME_OPTIONS, launchRole, restartArgs, trayToggle, windowToBring, closeDecision, type WindowKind } from './window'
import { registerIpc, registerLanguageIpc } from './ipc'
import { initAppLanguage, initStartupLanguage } from './i18n'
import { readStage, launchReplacement } from './updateWindows/staged'
import { startUpdates, resumeUpdates, quitWithUpdate, readUpdateSettings } from './update'
import { closeUpdateProgress, isUpdateWindow, showUpdateProgress } from './updateWindows/windows'
import { errMsg, initLog, log, logOpSync } from './log'
import { protocolOf, webUrl } from './browser/url'
import { stopWatch } from './projects/watcher'
import { openDb, type DB } from './store/db'
import { closeChildren } from './adapters/process'
import { claimSingleInstance, launchQueue } from './singleInstance'
import { classifyPaths, pathsFromArgv, queueOpenPath } from './openPaths'
import { addProject } from './store/projects'
import { WindowRegistry } from './windowRegistry'
import { SparePool, WindowAssignments, profileOf, type SpareProfile } from './windows/prewarm'
import { WINDOW_FRAME_EVENT, PERMISSION_EVENT, OPEN_PATHS_EVENT, WINDOW_ASSIGNMENT_CHANNEL, WINDOW_RENDERED_CHANNEL, type IpcChannels, type WindowRole } from '../shared/ipc-types'
import { readSetting, saveSetting } from './store/settings'
import { createTray } from './tray'
import { syncLoginItem, willLaunchAtLogin } from './loginItem'
import { saveLastProject } from './store/workspace'
import { startSpawnThreads, stopSpawnThreads } from './spawnThreads/client'
import { showScheduleNotification } from './schedule/notifications'
import { closeNotices, initNotices, isNoticeWindow } from './notify/popup'
import { badgeText, badgeImages, isBadgeWindow } from './notify/badge'
/** 앱 창만(알림·배지 생성용 창, 미리 만들어 둔 예비 창 제외) */
const appWindows = () => BrowserWindow.getAllWindows().filter(w => !isNoticeWindow(w) && !isBadgeWindow(w) && !isUpdateWindow(w) && !spares.has(w))
import { START_SCHEDULE_EVENT } from '../shared/channels'
import { OPEN_SCHEDULE_NOTICE_EVENT, type ScheduleNotice } from '../shared/schedule'
import { OPEN_MESSENGER_ROOM_EVENT, ROOM_WINDOWS_EVENT, roomOpenTarget } from '../shared/messenger'

const startupStarted = performance.now()
const updatedLaunch = app.isPackaged && process.argv.includes('--updated')
let loopTick = performance.now()
let maxLoopLag = 0
let loggedLoopLag = 0
let loopFinished = false
function finishLoopMonitor(): void {
  if (loopFinished) return
  loopFinished = true
  clearInterval(loopMonitor)
  log.info('startup', `main-loop max lag=${Math.round(maxLoopLag)}ms final`)
}
const loopMonitor = setInterval(() => {
  const now = performance.now()
  maxLoopLag = Math.max(maxLoopLag, now - loopTick - 50)
  loopTick = now
  if (Math.round(maxLoopLag) > loggedLoopLag) {
    log.info('startup', `main-loop max lag=${Math.round(maxLoopLag)}ms`)
    loggedLoopLag = Math.round(maxLoopLag)
  }
}, 50)
loopMonitor.unref()

// 개발·설치본 모두 같은 데이터 폴더(%APPDATA%/han-ul)를 쓴다
// 작업표시줄 ID: 개발 앱은 다른 ID를 써서 설치본 아이콘과 섞이지 않게 한다
app.setAppUserModelId(app.isPackaged ? 'com.han-ul.desktop' : 'com.han-ul.desktop.dev')
app.setPath('userData', !app.isPackaged && process.env.HANUL_TEST_USER_DATA || join(app.getPath('appData'), 'han-ul'))
if (!app.isPackaged && process.env.HANUL_TEST_USER_DATA) app.setPath('home', process.env.HANUL_TEST_USER_DATA)
initLog(join(app.getPath('userData'), 'logs'))
log.info('app', `starting v${app.getVersion()} electron ${process.versions.electron} userData=${app.getPath('userData')}`)

process.on('uncaughtException', (e) => log.error('app', `uncaught: ${e.stack ?? errMsg(e)}`))
process.on('unhandledRejection', (e) => log.error('app', `unhandled rejection: ${errMsg(e)}`))

let db: DB | null = null
let services: ReturnType<typeof registerIpc> | undefined
let exiting = false
let prepared = false
let preparing: Promise<boolean> | undefined
function prepareExit(): Promise<boolean> {
  if (prepared) return Promise.resolve(true)
  if (!preparing) {
    preparing = editorSessions.prepareAll()
      .then(ok => prepared = ok, error => { log.error('app', `prepare exit: ${errMsg(error)}`); return false })
      .finally(() => { preparing = undefined })
  }
  return preparing
}
function resumeEditing() {
  prepared = false
  editorSessions.notify('resume')
}
let windows: WindowRoles
let mainsOpened = 0
let backgroundStarted = false
let settingsWindow: BrowserWindow | undefined
let settingsTeamTarget: Parameters<IpcChannels['team.mode']>[0] | undefined
const roomWindows = new Map<string, BrowserWindow>()
// 창 여러 개: 미니 창(하나)·본창(여러 개, 창마다 프로젝트 하나)·메신저 방 창·설정 창
const registry = new WindowRegistry<BrowserWindow>(win => revealPrewarmed(win))
const miniWindow = (): BrowserWindow | undefined => registry.all().find(w => windows.kindOf(w) === 'mini')
// 미리 만들어 둔 창(예비 창): 본창용·방 창용 하나씩. 창 종류·방은 꺼낼 때 window.assignment로 알려 준다
const spares = new SparePool<BrowserWindow>(profile => newAppWindow(profile))
const assignments = new WindowAssignments()
/** 숨긴 채 만들어 둔 미니 창: 누가 열 때까지 준비돼도 보이지 않는다 */
const hiddenUntilAsked = new WeakSet<BrowserWindow>()
/** 숨긴 채 만들어 둔 창을 처음 보인다. 아직 준비 중이면 배정 화면의 렌더링 신호를 받을 때 뜬다 */
function revealPrewarmed(win: BrowserWindow): boolean {
  const hidden = hiddenUntilAsked.delete(win)
  if (assignments.pending(win.webContents.id)) { log.info('window', `window ${win.id} waiting for assigned screen`); return true }
  if (!hidden) return false
  windows.show(win)
  if (win === miniWindow() && unreadTotal) void updateBadge(unreadTotal)
  log.info('window', `prewarmed window ${win.id} shown`)
  return true
}
const recentMains = (): BrowserWindow[] => registry.recent().filter(w => windows.kindOf(w) === 'main')
// Before anything opens the DB: a second instance quits at once; this one shows its existing window.
const primary = claimSingleInstance(app, (argv, workingDirectory) => {
  if (exiting) { log.info('app', 'second instance while quitting: no window'); return }
  launches.request(argv, workingDirectory)
}, message => log.info('app', message))
const launches = launchQueue((argv, workingDirectory) => {
  // '한울로 열기'·연결 프로그램: 받은 파일·폴더를 연다. 경로가 없으면 '실행할 때 열 창'을 앞으로(없거나 숨었으면 다시 띄움)
  const paths = pathsFromArgv(argv.slice(app.isPackaged ? 1 : 2), workingDirectory || process.cwd())
  if (paths.length) openPaths(paths, 'second instance')
  else bringWindow(windows.openOnLaunch(), 'second instance')
}, message => log.info('app', message))

/**
 * '한울로 열기'(VS Code 방식): 파일은 가장 최근 본창(고급 모드) 편집기 탭에, 폴더는 이미 연 창이 있으면 그 창, 없으면 새 본창에 연다.
 * launchWindow: 시작하면서 연 경우 처음 만든 본창(새 창을 또 만들지 않는다)
 */
function openPaths(paths: readonly string[], via: string, launchWindow?: BrowserWindow): void {
  if (!db) return
  const store = db
  const started = performance.now()
  try {
    const { files, folders, missing } = classifyPaths(paths)
    log.info('app', `open paths start (${via}) files=${files.length} folders=${folders.length} missing=${missing.length}`)
    const notify = (win: BrowserWindow) => { if (!win.isDestroyed() && !win.webContents.isLoadingMainFrame()) win.webContents.send(OPEN_PATHS_EVENT) }
    let first = launchWindow
    for (const folder of folders) {
      const project = addProject(store, folder.name, folder.path)
      const open = registry.windowsFor(project.id)[0]
      if (open) { registry.focus(open); log.info('app', `folder already open in window ${open.id}`); continue }
      const win = first ?? createWindow('main')
      first = undefined
      queueOpenPath(win.id, { kind: 'folder', project })
      notify(win)
    }
    if (files.length) {
      const win = launchWindow ?? bringWindow('main', via)
      for (const path of files) queueOpenPath(win.id, { kind: 'file', path })
      registry.focus(win)
      notify(win)
    }
    log.info('app', `open paths done ${Math.round(performance.now() - started)}ms`)
  } catch (e) { log.error('app', `open paths error ${Math.round(performance.now() - started)}ms: ${errMsg(e)}`) }
}

const ICON = app.isPackaged ? join(process.resourcesPath, 'icon.ico') : join(__dirname, '../../build/icon.ico')
let tray: ReturnType<typeof createTray> | undefined

/** 미니 창 또는 가장 최근 본창을 앞으로, 없으면 새로 만든다(다른 창은 그대로) */
function bringWindow(role: WindowRole, via: string): BrowserWindow {
  return logOpSync('window', `bring ${role} (${via})`, () => {
    const win = windowToBring(role, miniWindow(), recentMains())
    if (!win) return createWindow(role)
    if (revealPrewarmed(win)) return win
    // 아직 첫 화면을 준비 중인 창은 준비되면 스스로 뜬다
    if (!win.isVisible() && !win.isMinimized() && win.webContents.isLoadingMainFrame()) log.info('window', `window ${win.id} still loading`)
    else registry.focus(win)
    return win
  })
}

/** 머리줄의 열기 요청은 대상 창이 표시되거나 표시 실패를 알리면 끝난다. */
async function openFromHeader(role: WindowRole): Promise<void> {
  if (exiting) throw new Error(t('main:exiting'))
  const win = bringWindow(role, 'header')
  if (win.isVisible()) return
  const contents = win.webContents
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      win.removeListener('show', shown)
      win.removeListener('closed', closed)
      win.removeListener('unresponsive', unresponsive)
      contents.removeListener('did-fail-load', failed)
      contents.removeListener('render-process-gone', crashed)
      if (error) reject(error)
      else resolve()
    }
    const shown = () => finish()
    const closed = () => finish(new Error(t('main:closedEarly')))
    const unresponsive = () => {
      log.warn('window', `header ${role} window ${win.id} unresponsive before show`)
      finish(new Error(t('main:unresponsive')))
    }
    const failed = (_event: unknown, _code: number, description: string, _url: string, isMainFrame: boolean) => {
      if (isMainFrame) finish(new Error(description))
    }
    const crashed = () => finish(new Error(t('main:cannotShow')))
    win.once('show', shown)
    win.once('closed', closed)
    win.once('unresponsive', unresponsive)
    contents.on('did-fail-load', failed)
    contents.once('render-process-gone', crashed)
  })
}

/** 일정 알림 카드: 미니 창에서 그 알림의 메신저 방(방이 없으면 일정 탭)을 연다 */
function openScheduleNotice(key: string, roomId?: string, start?: [string, string]): void {
  if (exiting) return
  logOpSync('schedule', `일정 알림에서 미니 창 열기 key=${key} room=${roomId ?? '-'}`, () => {
    // 그 방이 따로 창으로 열려 있으면 그 창을 앞으로
    const roomWin = roomId ? roomWindows.get(roomId) : undefined
    if (roomId && roomWin && !roomWin.isDestroyed() && roomOpenTarget(roomId, [...roomWindows.keys()]) === 'window') { registry.focus(roomWin); log.info('messenger', `알림 카드에서 방 창 앞으로 room=${roomId}`); return }
    const win = bringWindow('mini', 'schedule notice')
    const reveal = () => {
      if (start) return registry.send([win], START_SCHEDULE_EVENT, start)
      if (roomId) {
        registry.send([win], OPEN_MESSENGER_ROOM_EVENT, roomId)
        log.info('messenger', `알림 카드에서 방 열기 전달 room=${roomId} window=${win.id}`)
        return
      }
      registry.send([win], OPEN_SCHEDULE_NOTICE_EVENT, key)
      log.info('schedule', `일정 알림 펼침 전달 key=${key} window=${win.id}`)
    }
    if (assignments.pending(win.webContents.id)) win.once('show', reveal)
    else if (win.webContents.isLoadingMainFrame()) win.webContents.once('did-finish-load', reveal)
    else reveal()
  })
}

/** 일정 알림은 한울 알림 카드로만 알린다(창을 저절로 열지 않음). 그 방을 포커스된 창에서 보고 있으면 카드를 띄우지 않는다 */
function notifySchedule(notices: ScheduleNotice[], rooms: Map<string, string>, seen: (roomId: string) => boolean): void {
  if (exiting) return
  for (const notice of notices) {
    const roomId = rooms.get(notice.key)
    if (roomId && seen(roomId)) { log.info('schedule', `보고 있는 방이라 알림 카드 생략 key=${notice.key} room=${roomId}`); continue }
    showScheduleNotification(notice, key => openScheduleNotice(key, rooms.get(key)))
  }
}

let unreadTotal = 0
let badgeRevision = 0
/** 안 읽음 배지: 트레이 아이콘(빨간 숫자)·툴팁, 미니 창 작업표시줄 버튼(overlay). 0이면 지운다 */
async function updateBadge(total: number): Promise<void> {
  unreadTotal = total
  const revision = ++badgeRevision
  const t0 = performance.now()
  try {
    const text = badgeText(total)
    const images = text ? await badgeImages(ICON, text) : undefined
    if (exiting || revision !== badgeRevision) return
    if (tray) {
      tray.setImage(images?.tray ?? nativeImage.createFromPath(ICON))
      tray.setToolTip(text ? t('common:trayUnread', { count: total }) : t('common:appName'))
    }
    const mini = miniWindow()
    if (mini && process.platform === 'win32') mini.setOverlayIcon(images?.overlay ?? null, text ? t('common:unread', { count: total }) : '')
    log.info('notify', `안 읽음 배지 ${total} ${Math.round(performance.now() - t0)}ms`)
  } catch (e) { log.error('notify', `안 읽음 배지 오류 ${Math.round(performance.now() - t0)}ms: ${errMsg(e)}`) }
}

/** 모든 창이 닫히거나 숨으면 처음 한 번만 트레이에서 계속 실행 중이라고 알린다 */
function trayNotice(): void {
  if (!db || readSetting(db, 'window.trayNoticeShown') === '1') return
  saveSetting(db, 'window.trayNoticeShown', '1')
  try { tray?.displayBalloon({ title: t('common:appName'), content: t('main:trayHint') }) } catch (err) { log.warn('tray', `notice: ${errMsg(err)}`) }
}

/** 창 주소: 같은 화면을 쓰고 query로 설정 창·방 창을 고른다 */
function loadRenderer(win: BrowserWindow, query: Record<string, string> = {}, page = 'index.html'): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const search = new URLSearchParams(query).toString()
  if (devUrl) {
    const url = new URL(page, devUrl)
    url.search = search
    void win.loadURL(url.href)
  } else void win.loadFile(join(__dirname, '../renderer', page), { query })
}

const WEB_PREFERENCES = {
  preload: join(__dirname, '../preload/index.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true
} as const

/** 모든 창 공통: ✕ 처리, 정리, 이동 막기, 화면 로그 */
function wireWindow(win: BrowserWindow): void {
  const id = win.id
  // ✕: 미니 창은 숨기고 나머지는 그 창만 닫는다. 한울 끄기 설정이면 마지막으로 보이는 창을 닫을 때 끈다
  let closeRequested = false
  win.on('query-session-end', () => editorSessions.notify('session'))
  win.on('close', e => {
    // 끄는 중에는 그대로 닫는다. 멈춘 화면도 ✕로 닫아 종료를 이어 갈 수 있다
    if (exiting || prepared || preparing) { closeRequested = true; return }
    const othersVisible = appWindows().some(w => w !== win && !w.isDestroyed() && w.isVisible())
    const decision = closeDecision(windows.kindOf(win), othersVisible, windows.state().closeAction, exiting)
    // 저장할 것이 있으면 화면이 beforeunload로 닫기를 보류한다. 응답 없는 화면은 Chromium이 그대로 닫는다
    if (decision === 'close') closeRequested = true
    else e.preventDefault()
    if (decision === 'quit') { log.info('window', `window ${id} close -> quit`); quitWithUpdate(); return }
    if (decision === 'hide') { win.hide(); log.info('window', `window ${id} (mini) hidden`); if (!othersVisible) trayNotice() }
  })
  win.webContents.on('will-prevent-unload', e => {
    if (exiting) { e.preventDefault(); return }
    const close = closeRequested
    closeRequested = false
    void editorSessions.closing(async () => {
      const ask = close && !preparing && appWindows().some(w => w !== win && !w.isDestroyed() && w.isVisible())
      if (ask && editorSessions.dirty(id)) registry.focus(win)
      if (!await editorSessions.prepare(id, ask) || win.isDestroyed()) return
      if (close) win.close()
      else win.webContents.reload()
    })
  })
  win.on('closed', () => {
    log.info('window', `window ${id} close`)
    if (!exiting && !prepared && !preparing && !appWindows().some(w => w !== win && !w.isDestroyed() && w.isVisible())) trayNotice()
    services?.windowReset(id, 'window closed', true)
    registry.remove(id)
  })
  // 다시 읽기·화면 프로세스 종료는 이 창 것만 정리한다(다른 창의 권한 창·터미널은 그대로)
  win.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) {
      registry.setProject(win, null, false)
      services?.windowReset(id, 'renderer reload', false)
    }
  })
  win.webContents.on('render-process-gone', () => services?.windowReset(id, 'renderer gone', false))
  // 새 창·외부 이동은 막고, 링크는 기본 브라우저로 연다
  win.webContents.setWindowOpenHandler(({ url }) => {
    try { void shell.openExternal(webUrl(url)) } catch { log.warn('app', `window open blocked: ${protocolOf(url)}`) }
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault()
  })
  win.webContents.on('render-process-gone', (_e, d) => log.error('app', `renderer gone (window ${id}): ${d.reason}`))
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') log.error('renderer', e.message)
    // 진단 로그: 렌더러의 console.info('[진단] ...')만 앱 로그에 남긴다
    else if (e.message.startsWith('[진단]')) log.info('renderer', e.message)
    else if (e.message.startsWith('[일정]')) log.info('schedule', e.message)
    else if (e.message.startsWith('[애드온]')) log.info('addons', e.message)
    else if (e.message.startsWith('[따라보기]')) log.info('follow', e.message)
    else if (e.message.startsWith('[창]')) log.info('window', e.message)
  })
}

function openScheduleDetail(id: string, date: string): void {
  if (exiting) return
  const started = performance.now()
  const win = new BrowserWindow({ width: 440, height: 260, minWidth: 280, minHeight: 120,
    title: t('schedule:detail'), icon: ICON, autoHideMenuBar: true, ...FRAME_OPTIONS, show: false, webPreferences: WEB_PREFERENCES })
  registry.add(win, false, true)
  wireWindow(win)
  win.webContents.ipc.handle('schedule.fitDetail', (event, height: unknown) => {
    if (event.senderFrame !== win.webContents.mainFrame || typeof height !== 'number' ||
      !Number.isSafeInteger(height) || height <= 0) return { ok: false, error: t('schedule:invalidHeight') }
    if (!win.isMaximized() && !win.isFullScreen()) {
      const bounds = win.getBounds()
      const [width, currentHeight] = win.getContentSize()
      const workArea = screen.getDisplayMatching(bounds).workArea
      const maxHeight = Math.min(640, workArea.height - (bounds.height - currentHeight))
      const nextHeight = Math.max(120, Math.min(height, maxHeight))
      if (nextHeight !== currentHeight) win.setContentSize(width, nextHeight)
    }
    return { ok: true }
  })
  win.once('ready-to-show', () => {
    win.show()
    log.info('schedule', `상세 창 열림 ${Math.round(performance.now() - started)}ms`)
  })
  loadRenderer(win, { id, date }, 'schedule-detail.html')
}

/** 설정 창(하나): 미니 창의 ⚙·트레이 "설정". 이미 열려 있으면 앞으로 */
function openSettingsWindow(target?: Parameters<IpcChannels['team.mode']>[0]): void {
  if (exiting) return
  if (target) settingsTeamTarget = target
  if (settingsWindow && !settingsWindow.isDestroyed()) { registry.focus(settingsWindow); log.info('window', `settings window ${settingsWindow.id} brought to front`); return }
  const t0 = performance.now()
  const win = new BrowserWindow({ width: 900, height: 680, minWidth: 560, minHeight: 480, title: t('main:settingsTitle'), icon: ICON, autoHideMenuBar: true, ...FRAME_OPTIONS, show: false, webPreferences: WEB_PREFERENCES })
  settingsWindow = win
  registry.add(win, false, true)
  win.once('ready-to-show', () => { win.show(); log.info('window', `settings window ${win.id} shown ${Math.round(performance.now() - t0)}ms`) })
  win.on('closed', () => {
    if (settingsWindow !== win) return
    settingsWindow = undefined
    settingsTeamTarget = undefined
  })
  wireWindow(win)
  loadRenderer(win, { view: 'settings' })
}

/** 방 창이 열리거나 닫히면 모든 창에 열린 방 목록을 알린다(미니 목록의 "다른 창에서 열려 있음" 표시) */
function roomWindowsChanged(): void {
  const ids = [...roomWindows.keys()]
  log.info('window', `room windows ${ids.length}`)
  registry.broadcast(ROOM_WINDOWS_EVENT, ids)
}

/** 메신저 방 하나만 보이는 작은 창. 같은 방 창이 있으면 앞으로 */
function openRoomWindow(roomId: string): void {
  if (exiting) return
  const open = roomWindows.get(roomId)
  if (open && !open.isDestroyed()) { registry.focus(open); log.info('window', `room ${roomId} window ${open.id} brought to front`); return }
  const win = createWindow('room', roomId)
  roomWindows.set(roomId, win)
  roomWindowsChanged()
  win.on('closed', () => { if (roomWindows.get(roomId) === win) { roomWindows.delete(roomId); roomWindowsChanged() } })
}

/** 미니·본창·방 창이 될 빈 창: 화면까지 불러 두고 배정(종류·방)을 받으면 그린다. webview는 본창용에만 켠다 */
function newAppWindow(profile: SpareProfile): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    title: t('common:appName'),
    icon: ICON,
    autoHideMenuBar: true,
    ...FRAME_OPTIONS,
    show: false,
    webPreferences: {
      ...WEB_PREFERENCES,
      // 작업 영역 브라우저 탭(<webview>). 보안 설정은 browser/index.ts의 will-attach-webview에서 강제한다.
      webviewTag: profile === 'main'
    }
  })
  const contentsId = win.webContents.id
  win.on('closed', () => assignments.forget(contentsId))
  // 기다리는 동안 화면 프로세스가 죽은 예비 창은 버린다(다음 prewarm에서 새로 만듦)
  win.webContents.on('render-process-gone', () => { if (spares.has(win)) { log.warn('window', `spare window ${win.id} renderer gone: discarded`); win.destroy() } })
  wireWindow(win)
  loadRenderer(win)
  return win
}

/** 예비 창 채우기(본창용·방 창용)와 숨긴 미니 창 만들기(✕가 숨김이라 처음 열기도 바로 뜨게) */
function prewarm(): void {
  if (exiting) return
  if (!miniWindow()) createWindow('mini', undefined, true)
  spares.fill('main')
  spares.fill('basic')
}

/** 미니 창(하나)·본창·메신저 방 창. 창 종류는 만들 때 정하고 바꾸지 않는다. 예비 창이 있으면 꺼내 쓴다. hidden: 미니 창을 숨긴 채 만들어 둔다 */
function createWindow(kind: WindowKind, roomId?: string, hidden = false): BrowserWindow {
  const t0 = performance.now()
  if (kind === 'mini') { const existing = miniWindow(); if (existing) { log.warn('window', `mini window ${existing.id} already open`); return existing } }
  const spare = hidden ? undefined : spares.take(profileOf(kind))
  const win = spare?.win ?? newAppWindow(profileOf(kind))
  const id = win.id
  if (hidden) hiddenUntilAsked.add(win)
  // 첫 본창만 마지막 프로젝트를 다시 연다
  registry.add(win, kind === 'main' && mainsOpened++ === 0, false, !hidden)
  windows.attach(win, kind)
  const shown = (): void => {
    if (hiddenUntilAsked.has(win)) { log.info('window', `${kind} window ${id} prewarmed hidden ${Math.round(performance.now() - t0)}ms`); return }
    windows.show(win)
    if (!backgroundStarted) closeUpdateProgress()
    if (kind === 'mini' && unreadTotal) updateBadge(unreadTotal)
    const first = !backgroundStarted
    log.info('window', `${kind} window ${id} shown ${Math.round(performance.now() - (first ? startupStarted : t0))}ms (create ${Math.round(performance.now() - t0)}ms${spare ? `, spare ${spare.ready ? 'ready' : 'loading'}` : ', new'})`)
    if (first) {
      backgroundStarted = true
      startSpawnThreads()
      services?.startBackground()
    }
    prewarm()
  }
  if (kind === 'mini') win.on('show', () => {
    if (services) win.webContents.send(PERMISSION_EVENT, services.permissions.current(id))
  })
  win.on('focus', () => {
    registry.markFocused(win)
    // 다음 실행에는 마지막으로 포커스된 창의 프로젝트를 다시 연다
    const project = registry.ownedProject(win)
    if (project && db) try { saveLastProject(db, project) } catch (e) { log.warn('window', `save last project: ${errMsg(e)}`) }
  })
  // 최대화 상태가 바뀌면 이 창 머리줄 버튼 아이콘을 갱신
  const sendMaximized = (): void => { const max = win.isMaximized(); log.info('window', `window ${id} ${max ? 'maximized' : 'restored'}`); if (!win.isDestroyed()) win.webContents.send(WINDOW_FRAME_EVENT, max) }
  win.on('maximize', sendMaximized); win.on('unmaximize', sendMaximized)
  assignments.assign(win.webContents.id, roomId ? { kind, room: roomId } : { kind }, shown)
  log.info('window', `create ${kind} window ${id}${roomId ? ` room=${roomId}` : ''}${spare ? ' from spare' : ''}${hidden ? ' hidden' : ''}`)
  return win
}

app.whenReady().then(async () => {
  if (!primary) return
  nativeTheme.themeSource = 'system'
  await initStartupLanguage()
  db = openDb(join(app.getPath('userData'), 'han-ul.db'))
  log.info('i18n', 'initializing')
  await initAppLanguage(db)
  registerLanguageIpc()
  let showingStartupProgress = false
  const showStartupProgress = () => {
    if (showingStartupProgress) return
    showingStartupProgress = true
    void showUpdateProgress('starting', ICON)
  }
  if (updatedLaunch) showStartupProgress()
  let stagedUpdate = await readStage(showStartupProgress)
  const updateSettings = readUpdateSettings(db)
  if (!updatedLaunch && stagedUpdate && (stagedUpdate.phase !== 'ready' ||
      (updateSettings.mode !== 'none' && updateSettings.enableWindowsBackgroundUpdates)) &&
      !['failed', 'complete', 'staging'].includes(stagedUpdate.phase)) {
    try {
      if (await launchReplacement(true)) {
        app.quit()
        return
      }
      stagedUpdate = undefined
    } catch (error) {
      log.error('update', errMsg(error))
      dialog.showErrorBox(t('update:failed'), errMsg(error))
      stagedUpdate = await readStage(showStartupProgress)
    }
  }
  initNotices(db)
  windows = new WindowRoles(db, () => screen.getAllDisplays().map(display => display.workArea),
    bounds => screen.getDisplayMatching(bounds).workArea, willLaunchAtLogin)
  services = registerIpc(db, registry, windows, {
    newMain: () => { if (!exiting) createWindow('main') },
    openMain: () => openFromHeader('main'),
    openMini: () => openFromHeader('mini'),
    openSettings: openSettingsWindow,
    restart: async () => {
      if (exiting) { log.info('app', 'restart ignored: already quitting'); return }
      log.info('app', 'restart requested')
      if (!await prepareExit()) return
      try { app.relaunch({ args: restartArgs(process.argv, app.isPackaged) }) }
      catch (error) { resumeEditing(); throw error }
      app.quit()
    },
    openScheduleDetail,
    settingsTeamTarget: () => settingsTeamTarget,
    settingsWindow: () => settingsWindow,
    openRoom: openRoomWindow,
    roomWindows: () => [...roomWindows.keys()],
    unreadChanged: updateBadge,
    spareWindows: () => spares.all(),
    mainForNotice: () => bringWindow('main', 'notice'),
    startSchedule: (id, date, roomId) => openScheduleNotice('-', roomId, [id, date]),
    openMessengerRoom: roomId => openScheduleNotice('-', roomId)
  }, notifySchedule)
  ipcMain.handle(WINDOW_ASSIGNMENT_CHANNEL, e => assignments.wait(e.sender.id))
  ipcMain.handle(WINDOW_RENDERED_CHANNEL, e => { if (e.senderFrame === e.sender.mainFrame) assignments.rendered(e.sender.id) })
  powerMonitor.on('resume', () => services?.scheduleScheduler.refresh())
  const statusChanged = services.conversations.onStatusChanged
  services.conversations.onStatusChanged = status => {
    statusChanged(status)
    if (services?.conversations.status().every(state => !state.checking)) finishLoopMonitor()
  }
  // Windows 시작 시 실행이면 트레이만(설정을 켰으면 미니 창도), 아니면 '실행할 때 열 창'
  // '한울로 열기'로 시작했으면 본창(고급 모드)으로 시작해 그 파일·폴더를 연다
  const launchPaths = pathsFromArgv(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd())
  const role = launchPaths.length ? 'main' : launchRole(process.argv, windows.openOnLaunch(), windows.state().loginShowMini)
  log.info('app', `launch window ${role ?? 'none (tray only)'} (open on launch ${windows.openOnLaunch()}, paths ${launchPaths.length})`)
  if (role) {
    const win = createWindow(role)
    if (launchPaths.length) openPaths(launchPaths, 'launch', win)
  }
  else { closeUpdateProgress(); backgroundStarted = true; startSpawnThreads(); services.startBackground(); prewarm() }
  try { syncLoginItem(windows.state().launchAtLogin) } catch (e) { log.error('window', `login item: ${errMsg(e)}`) }
  try {
    tray = createTray(ICON, {
      // 트레이 = 미니의 창구: 아이콘은 미니 창 보이기/숨기기(없으면 만듦)
      toggle: () => {
        const mini = miniWindow(), action = trayToggle(mini)
        log.info('tray', `toggle mini: ${action}`)
        if (action === 'create') createWindow('mini')
        else if (action === 'hide') mini!.hide()
        else if (revealPrewarmed(mini!)) return
        // 아직 첫 화면을 준비 중인 창은 준비되면 스스로 뜬다(빈 화면 깜빡임 방지)
        else if (!mini!.isVisible() && !mini!.isMinimized() && mini!.webContents.isLoadingMainFrame()) log.info('tray', `mini ${mini!.id} still loading`)
        else registry.focus(mini!)
      },
      mini: () => bringWindow('mini', 'tray'),
      main: () => bringWindow('main', 'tray'),
      settings: openSettingsWindow,
      quit: quitWithUpdate
    })
  } catch (e) {
    // 트레이는 한울의 창구라 없으면 실행할 수 없다
    log.error('tray', `create failed, quitting: ${errMsg(e)}`)
    dialog.showErrorBox(t('main:startupFailed'), t('main:trayFailed', { error: errMsg(e) }))
    closeUpdateProgress()
    app.quit()
    return
  }
  try { updateBadge(services.unreadTotal()) } catch (e) { log.warn('notify', `시작 배지: ${errMsg(e)}`) }
  startUpdates(ICON, id => registry.all().some(w => w.webContents.id === id), db, stagedUpdate, prepareExit, resumeEditing)
  log.info('app', 'ready')
  launches.ready()
  app.on('activate', () => {
    if (appWindows().length === 0) bringWindow(windows.openOnLaunch(), 'activate')
  })
}).catch(e => {
  // 시작 중 오류: 창 없이 프로세스만 남지 않게 알리고 끝낸다
  log.error('app', `startup failed, quitting: ${e instanceof Error && e.stack ? e.stack : errMsg(e)}`)
  closeUpdateProgress()
  dialog.showErrorBox(t('main:startupFailed'), errMsg(e))
  exiting = true
  app.exit(1)
})

// 창이 모두 닫혀도 트레이에 남는다(끄기는 트레이 "한울 끄기"나 ✕의 한울 끄기 설정)
app.on('window-all-closed', () => { log.info('app', 'all windows closed: staying in tray') })

let shutdownComplete = false
app.on('before-quit', (event) => {
  if (shutdownComplete) return
  event.preventDefault()
  if (exiting) return
  if (!prepared) {
    void prepareExit().then(ok => {
      if (ok) app.quit()
      else resumeUpdates()
    })
    return
  }
  const drained = services?.reads.close()
  exiting = true
  closeNotices()
  services?.scheduleScheduler.stop()
  services?.permissions.denyAll('app quit')
  void (async () => {
    await services?.terminals.closeAll()
    await services?.clones.close()
    await services?.conversations.close()
    await services?.mcp.close()
    await services?.codexPlugins.close()
    await services?.codexConnections.close()
    await closeChildren()
    await stopSpawnThreads()
    await stopWatch()
  })().catch(e => log.error('app', `shutdown: ${errMsg(e)}`)).then(async () => {
    await drained
    shutdownComplete = true
    app.quit()
  })
})

app.on('will-quit', () => {
  tray?.destroy()
  try {
    db?.close()
  } catch (e) {
    log.error('app', `DB close failed: ${errMsg(e)}`)
  }
  log.info('app', 'quit')
})
