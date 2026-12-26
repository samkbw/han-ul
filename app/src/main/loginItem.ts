// Windows 시작 시 실행: Electron 공식 app.setLoginItemSettings. 설치본에서만 건다(개발 실행 파일이 시작 프로그램에 남지 않게).
// 인자 LOGIN_FLAG로 시작 시 실행임을 알려 트레이와 미니 창만 연다
import { app } from 'electron'
import { log } from './log'
import { LOGIN_FLAG } from './window'

export function applyLoginItem(open: boolean): void {
  if (!app.isPackaged) { log.info('window', `login item skipped (dev) open=${open}`); return }
  try { app.setLoginItemSettings({ openAtLogin: open, path: process.execPath, args: [LOGIN_FLAG] }); log.info('window', `login item open=${open}`) }
  catch (e) { log.error('window', `login item: ${String(e)}`) }
}
