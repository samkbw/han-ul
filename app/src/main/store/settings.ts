// 앱 설정(키-값).
import { t } from '../../shared/i18n'
import type { DB } from './db'
import type { PaneWidths, TerminalLayout } from '../../shared/ipc-types'
import { clampTerminal } from '../../shared/terminalLayout'
import { clampPanes } from '../../shared/panes'

export function getDisplayLanguage(db: DB): string {
  return readSetting(db, 'displayLanguage') ?? 'system'
}
export function setDisplayLanguage(db: DB, setting: string): void {
  saveSetting(db, 'displayLanguage', setting)
}

export function getNotificationsEnabled(db: DB): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key='notifications'").get() as { value: string } | undefined
  return row ? row.value === '1' : true
}
export function setNotificationsEnabled(db: DB, enabled: boolean): void {
  db.prepare("INSERT INTO settings(key,value) VALUES('notifications',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(enabled ? '1' : '0')
}

/** 대화 밖에서 온 안내는 표시한 것으로 기록하지 않는다. */
export function showSandboxNotice(db: DB, accountId: string, conversationId: string | undefined, show: () => void): void {
  if (!conversationId) return
  const key = `codexSandboxNotice:${accountId}`
  if (db.prepare('SELECT value FROM settings WHERE key=?').get(key)) return
  show()
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(key, '1')
}

export function readSetting(db: DB, key: string): string | undefined {
  return (db.prepare('SELECT value FROM settings WHERE key=?').get(key) as { value: string } | undefined)?.value
}
export function saveSetting(db: DB, key: string, value: string): void {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value)
}

/** 고급 모드 칸 폭. 저장된 값이 이상하면 기본값으로 */
export function getPaneWidths(db: DB): PaneWidths {
  try { return clampPanes(JSON.parse(readSetting(db, 'paneWidths') ?? 'null')) } catch { return clampPanes(null) }
}
export function setPaneWidths(db: DB, widths: PaneWidths): PaneWidths {
  if (!widths || typeof widths !== 'object') throw new Error(t('main:invalidWidth'))
  const clamped = clampPanes(widths)
  saveSetting(db, 'paneWidths', JSON.stringify(clamped))
  return clamped
}

/** 터미널 패널 위치·크기. 저장된 값이 이상하면 기본값(아래쪽) */
export function getTerminalLayout(db: DB): TerminalLayout {
  try { return clampTerminal(JSON.parse(readSetting(db, 'terminal.layout') ?? 'null')) } catch { return clampTerminal(null) }
}
export function setTerminalLayout(db: DB, layout: TerminalLayout): TerminalLayout {
  if (!layout || typeof layout !== 'object') throw new Error(t('main:invalidTerminal'))
  const clamped = clampTerminal(layout)
  saveSetting(db, 'terminal.layout', JSON.stringify(clamped))
  return clamped
}
