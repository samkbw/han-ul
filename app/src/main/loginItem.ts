// Windows 시작 시 실행: Electron 공식 app.setLoginItemSettings. 설치본에서만 건다(개발 실행 파일이 시작 프로그램에 남지 않게).
// 인자 LOGIN_FLAG로 시작 시 실행임을 알려 트레이와 미니 창만 연다
import { app } from 'electron'
import { t } from '../shared/i18n'
import { log } from './log'
import { LOGIN_FLAG } from './window'

const item = { path: process.execPath, args: [LOGIN_FLAG] }

export function willLaunchAtLogin(): boolean {
  return !app.isPackaged || app.getLoginItemSettings(item).executableWillLaunchAtLogin === true
}

export function syncLoginItem(open: boolean): void {
  if (app.isPackaged && app.getLoginItemSettings(item).openAtLogin !== open) applyLoginItem(open)
}

/** Electron은 등록에 실패해도 오류를 내지 않으므로 다시 읽어 확인하고, 다르면 오류를 낸다 */
export function applyLoginItem(open: boolean): void {
  if (!app.isPackaged) { log.info('window', `login item skipped (dev) open=${open}`); return }
  app.setLoginItemSettings({ openAtLogin: open, ...item })
  const registered = app.getLoginItemSettings(item).openAtLogin
  log[registered === open ? 'info' : 'error']('window', `login item open=${open} registered=${registered}`)
  if (registered !== open) throw new Error(t(open ? 'main:loginItemFailed' : 'main:loginItemRemoveFailed'))
}
