import { BrowserWindow } from 'electron'
import { join } from 'node:path'
import { errMsg, log } from '../log'
import { traceUpdateWindow } from './timing'
import { activeLanguage, i18n } from '../../shared/i18n'

export function isUpdateWindow(win: BrowserWindow): boolean {
  return win === progress
}

let progress: BrowserWindow | undefined

export async function showUpdateProgress(view: 'starting' | 'preparing', icon: string, requestedAt = performance.now()): Promise<void> {
  const message = view === 'starting' ? '한울 시작 중…' : '업데이트 준비 중…'
  const timing = traceUpdateWindow(message, requestedAt)
  const started = performance.now()
  const win = new BrowserWindow({
    width: 340, height: 122, frame: false, resizable: false, movable: false,
    skipTaskbar: true, alwaysOnTop: true, show: false, icon, backgroundColor: '#ffffff',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  timing.attach(win)
  progress = win
  log.info('update-window', `${message} created ${Math.round(performance.now() - started)}ms`)
  win.on('show', () => log.info('update-window', `${message} visible`))
  win.on('hide', () => log.info('update-window', `${message} hidden`))
  win.on('closed', () => log.info('update-window', `${message} closed ${Math.round(performance.now() - started)}ms`))
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const shown = new Promise<void>(resolve => {
    win.once('ready-to-show', () => {
      if (win.isDestroyed() || progress !== win) { resolve(); return }
      timing.mark('show-call')
      win.show()
      log.info('update-window', `${message} shown ${Math.round(performance.now() - started)}ms`)
      resolve()
    })
    win.once('closed', resolve)
  })
  win.webContents.on('will-navigate', event => event.preventDefault())
  const pack = activeLanguage().packs[i18n.language]?.update
  const query = { lang: i18n.language, update: view, ...(pack && { pack: JSON.stringify({ update: pack }) }) }
  const devUrl = process.env.ELECTRON_RENDERER_URL
  try {
    timing.mark('load-call')
    if (devUrl) await win.loadURL(new URL('update.html?' + new URLSearchParams(query), devUrl).href)
    else await win.loadFile(join(__dirname, '../renderer/update.html'), { query })
    log.info('update-window', `${message} loaded ${Math.round(performance.now() - started)}ms`)
    await shown
  } catch (error) {
    log.error('update-window', `${message} load: ${errMsg(error)}`)
    if (progress === win) closeUpdateProgress()
  }
}

export function closeUpdateProgress(): void {
  const win = progress
  progress = undefined
  if (win && !win.isDestroyed()) win.destroy()
}
