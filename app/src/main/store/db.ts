// SQLite 열기 + 버전별 마이그레이션 (schema_version 표)
import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { pruneBackups } from './backups'
import { log, logOpSync } from '../log'
import { migrations } from './migrations'
import { tagExistingOfficial, type TagExisting, type LegacyLead } from './tag-migration'

export type DB = Database.Database

export function openDb(file: string, tagExisting: TagExisting = tagExistingOfficial): DB {
  return logOpSync('store', `open ${file}`, () => {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
    const db = new Database(file)
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    try { migrate(db, tagExisting); return db }
    catch (error) { db.close(); throw error }
  })
}

export function currentVersion(db: DB): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL, applied_at INTEGER NOT NULL)')
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null }
  return row.v ?? 0
}

/**
 * 옮기기 전 DB 파일 사본을 옆에 남긴다(`<파일>.v<from>-<시각>.bak`). 새 DB(버전 0)·메모리 DB는 남기지 않는다.
 * VACUUM INTO: WAL까지 포함한 한 시점의 일관된 사본. 실패하면 옮기지 않는다(원본을 지킨다).
 */
export function backupBefore(db: DB, from: number, to: number): string | null {
  if (from === 0 || !db.name || db.name === ':memory:' || db.memory) return null
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const target = `${db.name}.v${from}-${stamp}.bak`
  logOpSync('store', `backup before migration ${from} -> ${to}: ${target}`, () => { db.prepare('VACUUM INTO ?').run(target) })
  const prefix = basename(db.name) + '.v'
  pruneBackups(dirname(db.name), n => n.startsWith(prefix) && /^\d+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.bak$/.test(n.slice(prefix.length)), 'store')
  return target
}

export function migrate(db: DB, tagExisting?: TagExisting): number {
  const from = currentVersion(db)
  const pending = migrations.filter((m) => m.version > from).sort((a, b) => a.version - b.version)
  if (pending.length === 0) {
    log.info('store', `schema up to date (version ${from})`)
    return from
  }
  backupBefore(db, from, pending[pending.length - 1].version)
  for (const m of pending) {
    logOpSync('store', `migration ${m.version} (${m.name})`, () => {
      // Backed up above; tag before removing the only old references. Failure leaves the old schema intact.
      let failed: LegacyLead[] = []
      if (m.version === 16 && tagExisting) {
        const leads = db.prepare(`SELECT a.home, l.session_id AS sessionId, p.path AS cwd
          FROM lead_sessions l JOIN accounts a ON a.id=l.account_id JOIN conversations c ON c.id=l.conversation_id JOIN projects p ON p.id=c.project_id
          WHERE l.provider='claude'
          UNION SELECT a.home, s.provider_session_id, p.path FROM sessions s JOIN accounts a ON a.id=s.account_id
          JOIN conversations c ON c.id=s.conversation_id JOIN projects p ON p.id=c.project_id WHERE s.role='lead' AND a.provider='claude' AND s.provider_session_id<>''`).all() as LegacyLead[]
        if (leads.length) {
          try { failed = tagExisting(leads) ?? [] }
          catch (error) { failed = leads; log.warn('store', `tagging existing leads failed, ${leads.length} left in pending_tags for retry: ${error}`) }
          if (failed.length) log.warn('store', `${failed.length}/${leads.length} existing leads not tagged; kept in pending_tags for retry`)
        }
      }
      db.transaction(() => {
        db.exec(m.sql)
        // Keep only failed leads in pending_tags (migration SQL filled it); the normal retry tags them later.
        if (m.version === 16 && tagExisting) {
          const keep = new Set(failed.map(l => `${l.home}|${l.sessionId}`))
          const rows = db.prepare("SELECT home, session_id AS sessionId FROM pending_tags WHERE provider='claude'").all() as { home: string; sessionId: string }[]
          const del = db.prepare("DELETE FROM pending_tags WHERE provider='claude' AND home=? AND session_id=?")
          for (const r of rows) if (!keep.has(`${r.home}|${r.sessionId}`)) del.run(r.home, r.sessionId)
        }
        db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(m.version, Date.now())
      })()
    })
  }
  const to = pending[pending.length - 1].version
  log.info('store', `schema migrated ${from} -> ${to}`)
  return to
}
