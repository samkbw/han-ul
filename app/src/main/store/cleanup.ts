import { t } from '../../shared/i18n'
import { lstatSync, readdirSync, unlinkSync, existsSync } from 'node:fs'
import path from 'node:path'
import type { DB } from './db'
import { logOpSync } from '../log'
import { events } from '../events'

export interface CleanupItem { sessionId: string; conversationId: string; title: string; file: string; bytes: number }
function files(root: string): string[] {
  if (!existsSync(root) || lstatSync(root).isSymbolicLink()) return []
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink()) return []
    const file = path.join(root, entry.name)
    return entry.isDirectory() ? files(file) : entry.isFile() ? [file] : []
  })
}
export function cleanupPreview(db: DB): CleanupItem[] {
  return logOpSync('cleanup', 'preview', () => {
    // sessions에는 워커 세션만 있다(리드 세션 번호는 DB에 두지 않음). 이름은 그 세션이 맡은 작업 제목
    const rows = db.prepare(`SELECT s.id, s.conversation_id AS conversationId, s.provider_session_id AS providerId, a.provider, a.home,
      COALESCE((SELECT t.title FROM tasks t WHERE t.session_id=s.id LIMIT 1), '') AS title
      FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.cleaned_at IS NULL`).all() as
      { id: string; conversationId: string; providerId: string; provider: string; home: string; title: string }[]
    const catalog = new Map<string, string[]>()
    return rows.flatMap(row => {
      if (!/^[a-f0-9-]{36}$/i.test(row.providerId)) return []
      const root = path.join(row.home, row.provider === 'claude' ? 'projects' : 'sessions')
      if (!catalog.has(root)) catalog.set(root, files(root))
      return catalog.get(root)!.filter(file => row.provider === 'claude'
        ? path.basename(file) === `${row.providerId}.jsonl`
        : path.basename(file).startsWith('rollout-') && path.basename(file).endsWith(`-${row.providerId}.jsonl`))
        .map(file => ({ sessionId: row.id, conversationId: row.conversationId, title: row.title, file, bytes: lstatSync(file).size }))
    })
  })
}
export function cleanupSessions(db: DB, preview: CleanupItem[]): void {
  logOpSync('cleanup', 'delete confirmed sessions', () => {
    const current = cleanupPreview(db)
    const allowed = new Set(current.map(item => `${item.sessionId}\0${item.file}`))
    for (const item of preview) {
      if (!allowed.has(`${item.sessionId}\0${item.file}`)) throw new Error(t('main:cleanupChanged'))
      unlinkSync(item.file)
    }
    for (const id of new Set(preview.map(item => item.sessionId))) db.prepare('UPDATE sessions SET cleaned_at=? WHERE id=?').run(Date.now(), id)
    events.emit('sessions.cleaned', { sessionIds: [...new Set(preview.map(item => item.sessionId))] })
  })
}
