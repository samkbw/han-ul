// 한울 자체 알림 창: 오른쪽 아래(작업 영역 안)에 최대 3개까지 쌓아 보이고, 알림 창이 포커스를 가져가지 않는다.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { BrowserWindow, ipcMain, screen } from 'electron'
import { NOTICE_CLICK, NOTICE_CLOSE, NOTICE_HEIGHT, NOTICE_ITEMS, NOTICE_MAX, NOTICE_READY, NOTICE_THEME, NOTICE_WIDTH, type NoticeItem } from '../../shared/notice'
import { errMsg, log } from '../log'
import type { DB } from '../store/db'
import { effectiveTheme } from '../display'
import { recordWindowsNotice } from './windowsHistory'

const MARGIN = 12
let win: BrowserWindow | null = null
let quitting = false
let ready = false
let items: (NoticeItem & { onClick: () => void })[] = []
let readTheme: () => string = () => 'sky'

const send = () => {
  if (!win || win.isDestroyed() || !ready) return
  // 테마도 함께 보내 설정을 바꾼 뒤의 알림에도 맞는 색을 쓴다
  const theme = readTheme()
  win.webContents.send(NOTICE_ITEMS, items.map(({ onClick: _, ...item }) => item), theme)
  log.info('notify', `알림 창에 보냄 ${items.length}건 theme=${theme}`)
  if (!items.length) win.hide()
}

function place(height: number): void {
  if (!win || win.isDestroyed()) return
  if (!items.length || height <= 0) { win.hide(); return }
  // Windows 알림처럼 주 모니터 오른쪽 아래에 띄운다(마우스가 다른 모니터에 있어도)
  const { workArea } = screen.getPrimaryDisplay()
  const h = Math.min(Math.ceil(height), workArea.height - MARGIN * 2)
  win.setBounds({ x: workArea.x + workArea.width - NOTICE_WIDTH - MARGIN, y: workArea.y + workArea.height - h - MARGIN, width: NOTICE_WIDTH, height: h })
  if (!win.isVisible()) win.showInactive()
  win.setAlwaysOnTop(true, 'pop-up-menu')
  log.info('notify', `알림 창 위치 ${JSON.stringify(win.getBounds())} visible=${win.isVisible()}`)
}

function create(): BrowserWindow {
  ready = false
  const w = new BrowserWindow({
    width: NOTICE_WIDTH, height: 10, show: false, frame: false, transparent: true, resizable: false, movable: false,
    minimizable: false, maximizable: false, skipTaskbar: true, alwaysOnTop: true, focusable: false, hasShadow: false,
    webPreferences: { preload: join(__dirname, '../preload/notice.js'), contextIsolation: true, sandbox: false }
  })
  const discard = () => {
    if (win !== w) return
    win = null
    ready = false
    items = []
  }
  w.on('closed', discard)
  // 알림 화면의 [알림] 로그를 앱 로그에 남긴다(테마 적용 확인 등)
  w.webContents.on('console-message', e => { if (e.message.startsWith('[알림]')) log.info('notify', e.message) })
  // 화면이 죽으면 창을 버리고 다음 알림 때 새로 만든다
  w.webContents.on('render-process-gone', (_e, d) => {
    log.error('notify', `알림 창 종료: ${d.reason}`)
    discard()
    if (!w.isDestroyed()) w.destroy()
  })
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void w.loadURL(`${devUrl}/notice.html`)
  else void w.loadFile(join(__dirname, '../renderer/notice.html'))
  return w
}

/** 앱 시작 때 한 번: 알림 창이 보내는 요청을 받는다 */
export function initNotices(db: DB): void {
  readTheme = () => effectiveTheme(db)
  ipcMain.handle(NOTICE_THEME, e => (win && e.sender === win.webContents ? readTheme() : 'sky'))
  ipcMain.on(NOTICE_READY, e => { if (win && e.sender === win.webContents) { ready = true; send() } })
  ipcMain.on(NOTICE_HEIGHT, (e, height: number) => { if (win && e.sender === win.webContents) place(Number(height) || 0) })
  ipcMain.on(NOTICE_CLOSE, (e, id: string) => {
    if (!win || e.sender !== win.webContents) return
    items = items.filter(item => item.id !== id)
    log.info('notify', `한울 알림 닫힘 ${id} 남은 ${items.length}`)
    send()
  })
  ipcMain.on(NOTICE_CLICK, (e, id: string) => {
    if (!win || e.sender !== win.webContents) return
    const item = items.find(entry => entry.id === id)
    items = items.filter(entry => entry.id !== id)
    send()
    log.info('notify', `한울 알림 클릭 ${id} found=${!!item}`)
    try { item?.onClick() } catch (error) { log.error('notify', `알림 클릭 처리 오류: ${errMsg(error)}`) }
  })
}

/** 한울 알림을 띄우고 Windows 알림 기록에도 남긴다(배너 없음) */
export function showNotice(note: { title: string; body: string; urgent?: boolean; action?: string }, onClick: () => void): boolean {
  try {
    // 창이 없어도(트레이만) 띄운다. 끄는 중에만 생략
    if (quitting) { log.info('notify', `끄는 중, 알림 생략 "${note.title}"`); return false }
    const item = { id: randomUUID(), ...note, onClick }
    items = [...items, item].slice(-NOTICE_MAX)
    if (!win || win.isDestroyed()) win = create()
    send()
    log.info('notify', `한울 알림 표시 ${item.id} "${note.title}" 쌓인 ${items.length}`)
    recordWindowsNotice(note.title, note.body)
    return true
  } catch (e) {
    log.error('notify', `한울 알림 오류: ${errMsg(e)}`)
    return false
  }
}

/** 알림 창인지(창 목록을 셀 때 빼기 위해) */
export const isNoticeWindow = (w: BrowserWindow): boolean => !!win && w === win

/** 한울을 끌 때 알림 창을 닫고 이후 알림은 띄우지 않는다 */
export function closeNotices(): void {
  quitting = true
  items = []
  if (win && !win.isDestroyed()) win.destroy()
  win = null
}
