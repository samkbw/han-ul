// 프로젝트 다루기 설정: 고급 모드 마지막 프로젝트, 기본 모드 작업 폴더(숨은 프로젝트), 마지막에 쓴 총괄 AI.
import { t } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { BasicWorkspace, LastLead, Project, Provider } from '../../shared/ipc-types'
import type { DB } from './db'
import { getProject } from './projects'
import { readSetting, saveSetting } from './settings'
import { log } from '../log'

const LAST_PROJECT = 'project.last', WORKSPACE = 'basic.workspace', LAST_LEAD = 'lead.last'

export function saveLastProject(db: DB, id: string): void { saveSetting(db, LAST_PROJECT, id) }
/** 최근 목록에 남아 있는(빼지 않은·숨지 않은) 마지막 프로젝트만 돌려준다 */
export function lastProject(db: DB): Project | null {
  const id = readSetting(db, LAST_PROJECT)
  if (!id) return null
  const row = db.prepare('SELECT id FROM projects WHERE id = ? AND removed_at IS NULL AND hidden = 0').get(id)
  return row ? getProject(db, id) : null
}

export function workspacePath(db: DB, home: string): string { return readSetting(db, WORKSPACE) ?? home }

/** 작업 폴더의 프로젝트를 재사용하고, 새로 등록할 때는 최근 목록에서 숨긴다. */
function workspaceProject(db: DB, dir: string): BasicWorkspace {
  const row = db.prepare('SELECT id FROM projects WHERE path = ? COLLATE NOCASE').get(dir) as { id: string } | undefined
  if (row) return { path: dir, projectId: row.id }
  const id = randomUUID(), now = Date.now()
  db.prepare('INSERT INTO projects (id, name, path, created_at, last_opened_at, hidden) VALUES (?, ?, ?, ?, ?, 1)').run(id, path.basename(dir) || dir, dir, now, now)
  log.info('workspace', `workspace project created ${id}`)
  return { path: dir, projectId: id }
}
export function ensureHomeWorkspace(db: DB, home: string): BasicWorkspace {
  return workspaceProject(db, home)
}

export function ensureWorkspace(db: DB, home: string, mkdir: (dir: string) => void = dir => mkdirSync(dir, { recursive: true })): BasicWorkspace {
  const dir = workspacePath(db, home)
  if (dir !== home) mkdir(dir)
  return workspaceProject(db, dir)
}

export function setWorkspace(db: DB, dir: string, home: string, mkdir?: (dir: string) => void): BasicWorkspace {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error(t('main:invalidFolder'))
  saveSetting(db, WORKSPACE, path.resolve(dir))
  return ensureWorkspace(db, home, mkdir)
}

export function saveLastLead(db: DB, provider: Provider, model: string): void { saveSetting(db, LAST_LEAD, JSON.stringify({ provider })) }
/** 마지막에 쓴 총괄(저장된 값이 없으면 null) */
export function lastLead(db: DB): LastLead | null {
  const saved = readSetting(db, LAST_LEAD)
  if (saved) {
    try { const v = JSON.parse(saved) as LastLead; if ((v.provider === 'claude' || v.provider === 'codex') ) return { provider: v.provider, model: 'default' } } catch { /* 깨진 값은 무시 */ }
  }
  return null
}

// 고급 모드: 프로젝트마다 마지막으로 연 대화(다시 열 때 이어서 연다). 값 = 공식 리드 세션 id와 그 계정
const LAST_CONV = 'conversation.last.'
export interface LastConversation { id: string; accountId: string | null; provider: Provider | null }
export function saveLastConversation(db: DB, projectId: string, last: LastConversation | null): void {
  if (last?.id) saveSetting(db, LAST_CONV + projectId, JSON.stringify({ id: last.id, accountId: last.accountId, provider: last.provider }))
  else db.prepare('DELETE FROM settings WHERE key=?').run(LAST_CONV + projectId)
}
/** 지운(보관한) 대화·번호가 바뀐 대화를 가리키던 값을 고친다. to가 없으면 지운다 */
export function replaceLastConversation(db: DB, from: string, to: LastConversation | null): void {
  const rows = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'conversation.last.%'").all() as { key: string; value: string }[]
  for (const row of rows) {
    if (readLast(row.value)?.id !== from) continue
    if (to) saveSetting(db, row.key, JSON.stringify(to)); else db.prepare('DELETE FROM settings WHERE key=?').run(row.key)
  }
}
function readLast(value: string | null): LastConversation | null {
  if (!value) return null
  try {
    const v = JSON.parse(value)
    if (v && typeof v.id === 'string' && v.id) return { id: v.id, accountId: typeof v.accountId === 'string' ? v.accountId : null, provider: v.provider === 'claude' || v.provider === 'codex' ? v.provider : null }
  } catch { /* 깨진 값 */ }
  log.warn('workspace', 'last conversation value unreadable, ignored')
  return null
}
export function lastConversation(db: DB, projectId: string): LastConversation | null { return readLast(readSetting(db, LAST_CONV + projectId) ?? null) }
