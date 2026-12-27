import './helpers/i18n'
// 버전 2 DB를 3(총괄 모델·총괄 세션)으로 올린다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { migrate } from '../src/main/store/db'
import { migrations } from '../src/main/store/migrations'

test('version 2 data migrates to 3 with lead model, lead session and message kind', () => {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec('CREATE TABLE schema_version (version INTEGER NOT NULL, applied_at INTEGER NOT NULL)')
  for (const m of migrations.filter(m => m.version <= 2)) { db.exec(m.sql); db.prepare('INSERT INTO schema_version VALUES (?, 0)').run(m.version) }
  db.prepare('INSERT INTO projects (id, name, path, created_at, last_opened_at) VALUES (?, ?, ?, ?, ?)').run('p', '기존', 'C:\\기존', 1, 2)
  db.exec("INSERT INTO accounts VALUES ('a', 'claude', '계정', 'home'), ('b', 'codex', '계정2', 'home2')")
  db.exec("INSERT INTO conversations VALUES ('c', 'p', '대화', 'a', 1, 2), ('d', 'p', '빈 대화', 'a', 1, 2)")
  db.exec("INSERT INTO sessions VALUES ('old', 'c', 'a', 'lead', 'p-old', 1), ('new', 'c', 'a', 'lead', 'p-new', 5), ('other', 'c', 'b', 'lead', 'p-b', 9)")
  db.exec("INSERT INTO messages VALUES ('m', 'c', 'user', 'a', NULL, '내용', 1)")
  for (const m of migrations.filter(m => m.version > 2 && m.version <= 15)) { db.exec(m.sql); db.prepare('INSERT INTO schema_version VALUES (?,0)').run(m.version) }
  assert.deepEqual(db.prepare('SELECT id, lead_model, lead_session_id FROM conversations ORDER BY id').all(), [
    { id: 'c', lead_model: 'default', lead_session_id: 'new' }, { id: 'd', lead_model: 'default', lead_session_id: null }])
  assert.deepEqual(db.prepare('SELECT id, model FROM sessions ORDER BY id').all(), [
    { id: 'new', model: 'default' }, { id: 'old', model: 'default' }, { id: 'other', model: 'default' }])
  assert.deepEqual(db.prepare('SELECT text, kind FROM messages').all(), [])
  assert.equal(migrate(db), migrations.length)
  db.close()
})
