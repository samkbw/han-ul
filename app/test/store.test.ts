// 저장소 시험: 마이그레이션으로 모든 표가 생기고, 다시 열어도 그대로이며, 외래키가 켜져 있는지
import './helpers/i18n'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { migrations } from '../src/main/store/migrations'
import { mkdirSync } from 'node:fs'
// rmSync(recursive) 는 Node 24.13 에서 한글 경로일 때 비정상 종료하므로 비동기 rm 을 쓴다
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { migrate, openDb } from '../src/main/store/db'
import { addProject, listProjects, removeProject } from '../src/main/store/projects'

const dir = path.resolve(__dirname, '..', '.tmp-test-db', '한글')
const file = path.join(dir, 'han-ul.db')
before(async () => {
  await rm(path.dirname(dir), { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
})
after(() => rm(path.dirname(dir), { recursive: true, force: true }))

const TABLES = ['accounts', 'attachment_roots', 'favorites', 'mcp_endpoints', 'messenger_alerts', 'messenger_rooms', 'pending_tags', 'projects', 'rule_backups', 'rules', 'schedule_notices', 'schedule_occurrence_states', 'schedule_progress', 'schedules', 'schema_version', 'sessions', 'settings', 'tasks']

test('처음 열면 모든 표가 생기고 최신 version', () => {
  const db = openDb(file)
  // 확인이 실패해도 DB를 닫아야 다음 시험·정리가 파일을 지울 수 있다(EBUSY)
  try {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
      .map((r) => r.name)
      .sort()
    assert.deepEqual(names, TABLES)
    assert.equal((db.prepare('SELECT MAX(version) v FROM schema_version').get() as { v: number }).v, migrations.length)
    assert.equal(db.pragma('foreign_keys', { simple: true }), 1)
  } finally { db.close() }
})

test('다시 열어도 마이그레이션이 중복 실행되지 않고 데이터가 남는다', () => {
  let db = openDb(file)
  const p = addProject(db, '한글 프로젝트', 'C:\\임시\\한글 프로젝트')
  assert.equal(addProject(db, 'x', 'c:\\임시\\한글 프로젝트').id, p.id, '같은 경로는 같은 프로젝트')
  db.close()
  db = openDb(file)
  assert.equal((db.prepare('SELECT COUNT(*) c FROM schema_version').get() as { c: number }).c, migrations.length)
  assert.equal(listProjects(db).length, 1)
  removeProject(db, p.id)
  assert.equal(listProjects(db).length, 0)
  const restored = addProject(db, '다시 추가', 'c:\\임시\\한글 프로젝트')
  assert.equal(restored.id, p.id)
  assert.equal(restored.path.toLowerCase(), p.path.toLowerCase())
  assert.equal(listProjects(db).length, 1)
  db.close()
})


test('version 1 데이터가 있는 DB를 2로 올려도 모든 행이 보존되고 재추가로 복원된다', () => {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  db.exec(migrations[0].sql)
  db.exec('CREATE TABLE schema_version (version INTEGER NOT NULL, applied_at INTEGER NOT NULL)')
  db.prepare('INSERT INTO schema_version VALUES (1, 0)').run()
  db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?, ?)').run('p', '기존', 'C:\\기존', 1, 2)
  db.exec("INSERT INTO accounts VALUES ('a', 'claude', '계정', 'home')")
  db.exec("INSERT INTO conversations VALUES ('c', 'p', '대화', 'a', 1, 2)")
  db.exec("INSERT INTO sessions VALUES ('s', 'c', 'a', 'lead', 'provider', 1)")
  db.exec("INSERT INTO tasks VALUES ('t', 'c', 'a', 's', '요청', 'done', '결과', 1, 2)")
  db.exec("INSERT INTO messages VALUES ('m', 'c', 'user', 'a', 't', '내용', 1)")
  db.exec("INSERT INTO lead_changes VALUES ('l', 'c', 'a', 'a', '요약', 1)")
  const tables = TABLES.filter((table) => table !== 'schema_version')
  const snapshot = () => tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all())
  assert.equal(migrate(db), migrations.length)
  const before = snapshot()
  removeProject(db, 'p')
  assert.equal(listProjects(db).length, 0)
  assert.ok((db.prepare('SELECT removed_at FROM projects').get() as { removed_at: number }).removed_at)
  assert.equal(addProject(db, '복원', 'c:\\기존').id, 'p')
  assert.deepEqual(snapshot().map((rows, i) => i === tables.indexOf('projects') ? rows.map((r) => ({ ...(r as object), last_opened_at: 2 })) : rows), before)
  assert.equal(migrate(db), migrations.length)
  assert.equal((db.prepare('SELECT COUNT(*) c FROM schema_version').get() as { c: number }).c, migrations.length)
  db.close()
})
