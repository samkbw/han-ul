import './helpers/i18n'
// 계정 별칭: 다듬기·중복 확인(앞뒤 공백·대소문자 무시), 추가·이름 바꾸기, 기존 기본 이름 갱신 마이그레이션
import assert from 'node:assert/strict'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { addedAccountAlias, aliasKey, assertAliasFree, cleanAlias, freeAlias } from '../src/main/accounts/alias'
import { Accounts } from '../src/main/accounts'
import { defaultAccount } from '../src/main/conversation'
import { currentVersion, migrate } from '../src/main/store/db'
import { migrations } from '../src/main/store/migrations'
import { fixture } from './fakes'

test('alias is trimmed, required and at most 30 characters', () => {
  assert.equal(cleanAlias('  회사 계정  '), '회사 계정')
  assert.throws(() => cleanAlias('   '), /별칭을 입력해 주세요/)
  assert.throws(() => cleanAlias(undefined), /별칭을 입력해 주세요/)
  assert.throws(() => cleanAlias('가'.repeat(31)), /30자 이하/)
  assert.equal(cleanAlias('가'.repeat(30)).length, 30)
  assert.equal(aliasKey('  Claude  '), 'claude')
})

test('duplicate check ignores surrounding spaces and case across all accounts', async () => {
  const f = fixture()
  try {
    const accounts = new Accounts(f.db, f.dir, f.adapters)
    const first = await accounts.add('claude', '회사')
    assert.equal(first.name, '회사')
    await assert.rejects(accounts.add('codex', '  회사 '), /이미 쓰는 별칭입니다/)
    await accounts.add('codex', 'Work')
    await assert.rejects(accounts.add('claude', ' WORK '), /이미 쓰는 별칭입니다/)
    // 같은 계정은 자기 이름을 그대로(대소문자만 바꿔) 저장할 수 있다
    assert.equal((await accounts.rename(first.id, ' 회사 ')).name, '회사')
    assert.equal((await accounts.rename(first.id, '회사 2')).name, '회사 2')
    assert.doesNotThrow(() => assertAliasFree(f.db, ' 회사 2 ', first.id))
    assert.throws(() => assertAliasFree(f.db, ' 회사 2 '), /이미 쓰는 별칭입니다/)
  } finally { await f.cleanup() }
})

test('rename works for the default account and rejects an alias used by another account', async () => {
  const f = fixture()
  try {
    const accounts = new Accounts(f.db, f.dir, f.adapters)
    const main = defaultAccount(f.db, 'claude')
    assert.equal(main.name, 'Claude')
    const other = await accounts.add('codex', '내 Codex')
    await assert.rejects(accounts.rename(main.id, ' 내 CODEX '), /이미 쓰는 별칭입니다/)
    const renamed = await accounts.rename(main.id, ' Claude 업무 ')
    assert.equal(renamed.name, 'Claude 업무')
    assert.equal(renamed.workerModel, 'default')
    await assert.rejects(accounts.rename('없는-id', '새 이름'), /계정을 찾을 수 없습니다/)
    assert.equal((await accounts.rename(other.id, '내 Codex')).name, '내 Codex')
  } finally { await f.cleanup() }
})

test('added account without an alias gets a unique automatic name', async () => {
  const f = fixture()
  try {
    const accounts = new Accounts(f.db, f.dir, f.adapters)
    const a = await accounts.add('codex'), b = await accounts.add('codex')
    assert.equal(a.name, 'Codex 추가 계정')
    assert.equal(b.name, 'Codex 추가 계정 2')
    assert.equal(addedAccountAlias(f.db, 'claude'), 'Claude 추가 계정')
  } finally { await f.cleanup() }
})

test('freeAlias keeps the base name when free and numbers it when taken', () => {
  const f = fixture()
  try {
    assert.equal(freeAlias(f.db, 'Claude'), 'Claude')
    f.db.prepare("INSERT INTO accounts(id,provider,name,home) VALUES('a','claude',' claude ','/x')").run()
    assert.equal(freeAlias(f.db, 'Claude'), 'Claude 2')
    assert.equal(freeAlias(f.db, 'Claude', 'a'), 'Claude')
  } finally { void f.cleanup() }
})

test('migration 14 renames only the automatic default names that do not conflict', () => {
  const db = new Database(':memory:')
  try {
    // 14번 전까지의 스키마를 만든 뒤 예전 이름으로 계정을 넣는다
    currentVersion(db)
    for (const m of migrations.filter(m => m.version <= 13)) {
      db.exec(m.sql)
      db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(m.version, 1)
    }
    const insert = db.prepare('INSERT INTO accounts(id,provider,name,home) VALUES(?,?,?,?)')
    insert.run('c-main', 'claude', 'Claude 기본 계정', '/home/.claude')
    insert.run('x-main', 'codex', 'Codex 기본 계정', '/home/.codex')
    insert.run('x-extra', 'codex', 'codex ', '/app/x')
    insert.run('c-custom', 'claude', '내 클로드', '/app/c')
    assert.equal(migrate(db), Math.max(...migrations.map(m => m.version)))
    const names = Object.fromEntries((db.prepare('SELECT id, name FROM accounts').all() as { id: string; name: string }[]).map(r => [r.id, r.name]))
    assert.deepEqual(names, {
      'c-main': 'Claude',
      'x-main': 'Codex 기본 계정',   // 'codex '가 이미 있어 바꾸지 않는다
      'x-extra': 'codex ',
      'c-custom': '내 클로드'
    })
  } finally { db.close() }
})
