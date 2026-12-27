import { t } from '../../shared/i18n'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { Project } from '../../shared/ipc-types'
import type { DB } from './db'

interface Row { id: string; name: string; path: string; created_at: number; last_opened_at: number }

const toProject = (r: Row): Project => ({
  id: r.id, name: r.name, path: r.path, missing: !existsSync(r.path), createdAt: r.created_at, lastOpenedAt: r.last_opened_at
})

export function listProjects(db: DB): Project[] {
  return (db.prepare('SELECT * FROM projects WHERE removed_at IS NULL AND hidden = 0 ORDER BY last_opened_at DESC').all() as Row[]).map(toProject)
}

export function getProject(db: DB, id: string): Project | null {
  const r = db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined
  return r ? toProject(r) : null
}

/** 같은 경로가 이미 있으면 그 프로젝트를 최근으로 올려 돌려준다(기본 모드 작업 폴더였어도 사용자가 직접 열었으면 최근 목록에 보인다) */
export function addProject(db: DB, name: string, path: string): Project {
  const now = Date.now()
  const existing = db.prepare('SELECT * FROM projects WHERE path = ? COLLATE NOCASE').get(path) as Row | undefined
  if (existing) {
    db.prepare('UPDATE projects SET removed_at = NULL, hidden = 0 WHERE id = ?').run(existing.id)
    return touchProject(db, existing.id)
  }
  const id = randomUUID()
  db.prepare('INSERT INTO projects (id, name, path, created_at, last_opened_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, path, now, now)
  return getProject(db, id)!
}

/** 목록에서만 숨긴다. 폴더·파일·대화 기록은 그대로 둔다 */
export function removeProject(db: DB, id: string): void {
  db.prepare('UPDATE projects SET removed_at = ? WHERE id = ?').run(Date.now(), id)
}

export function relocateProject(db: DB, id: string, folder: string): Project {
  const other = db.prepare('SELECT id FROM projects WHERE path=? COLLATE NOCASE AND id<>?').get(folder, id)
  if (other) throw new Error(t('main:duplicateFolder'))
  db.prepare('UPDATE projects SET path=? WHERE id=?').run(folder, id)
  return getProject(db, id)!
}

export function touchProject(db: DB, id: string): Project {
  const r = db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run(Date.now(), id)
  if (r.changes === 0) throw new Error(t('main:missingProject'))
  return getProject(db, id)!
}
