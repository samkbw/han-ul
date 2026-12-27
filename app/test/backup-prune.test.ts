import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { fixture } from './fakes'
import { pruneBackups } from '../src/main/store/backups'
import { backupBefore } from '../src/main/store/db'
import { backedWrite } from '../src/main/accounts/permissions'
import { Rules } from '../src/main/rules'
import { classifyLink } from '../src/shared/presentation'

test('pruneBackups keeps the newest 5 matching files and never touches others', async () => {
  const f = fixture()
  try {
    const dir = path.join(f.dir, 'b'); fs.mkdirSync(dir)
    for (let i = 0; i < 8; i++) { const file = path.join(dir, `x-${i}.bak`); fs.writeFileSync(file, ''); fs.utimesSync(file, i + 1, i + 1) }
    fs.writeFileSync(path.join(dir, 'user.bak'), '')
    assert.equal(pruneBackups(dir, n => /^x-\d\.bak$/.test(n), 'test').length, 3)
    assert.deepEqual(fs.readdirSync(dir).sort(), ['user.bak', 'x-3.bak', 'x-4.bak', 'x-5.bak', 'x-6.bak', 'x-7.bak'])
    assert.deepEqual(pruneBackups(path.join(f.dir, 'missing'), () => true, 'test'), [])
  } finally { await f.cleanup() }
})

test('DB backups keep 5 of the exact pattern for that DB only', async () => {
  const f = fixture()
  try {
    const file = path.join(f.dir, 'x.db'), db = new Database(file)
    db.exec('CREATE TABLE t(a)')
    const other = path.join(f.dir, 'other.db.v1-2026-01-01T00-00-00-000Z.bak'), loose = path.join(f.dir, 'x.db.v1-mine.bak')
    fs.writeFileSync(other, ''); fs.writeFileSync(loose, '')
    for (let i = 0; i < 7; i++) { backupBefore(db, 1, 2); await new Promise(r => setTimeout(r, 5)) }
    db.close()
    assert.equal(fs.readdirSync(f.dir).filter(n => /^x\.db\.v1-\d{4}-.*Z\.bak$/.test(n)).length, 5)
    assert.ok(fs.existsSync(other) && fs.existsSync(loose))
  } finally { await f.cleanup() }
})

test('permission backups prune only that file key pattern', async () => {
  const f = fixture()
  try {
    const dir = path.join(f.dir, 'config-backups'); fs.mkdirSync(dir)
    const target = path.join(f.dir, 'settings.json'); fs.writeFileSync(target, '{}')
    const foreign = path.join(dir, 'abc-2026-01-01T00-00-00-000Z.bak'); fs.writeFileSync(foreign, '')
    backedWrite(target, '{"a":1}', f.dir)
    assert.equal(fs.readdirSync(dir).length, 2)
    assert.ok(fs.existsSync(foreign))
  } finally { await f.cleanup() }
})

test('rule backups keep newest 5 per file and the settings list still restores', async () => {
  const f = fixture()
  try {
    for (const [folder, name] of [['.claude', 'CLAUDE.md'], ['.codex', 'AGENTS.md']]) { fs.mkdirSync(path.join(f.dir, folder)); fs.writeFileSync(path.join(f.dir, folder, name), folder) }
    const rules = new Rules(f.db, f.dir, f.dir)
    const agents = path.join(f.dir, '.codex', 'AGENTS.md')
    for (let i = 0; i < 8; i++) { rules.snapshot(); rules.save(`rule ${i}`) }
    const snap = rules.snapshot()
    const codex = snap.backups.filter(b => b.original === agents).sort((a, b) => a.createdAt - b.createdAt)
    assert.equal(codex.length, 5)
    assert.equal(fs.readdirSync(path.join(f.dir, 'rule-backups')).length, snap.backups.length)
    const oldest = codex[0], text = fs.readFileSync(oldest.backup, 'utf8')
    rules.restore(oldest.id)
    assert.equal(fs.readFileSync(agents, 'utf8'), text)
    assert.equal(rules.snapshot().backups.filter(b => b.original === agents).length, 5)
  } finally { await f.cleanup() }
})

test('UNC and local paths stay local, web links are web', () => {
  assert.equal(classifyLink('//server/share/f.md'), 'local')
  assert.equal(classifyLink('C:/Users/a.txt'), 'local')
  assert.equal(classifyLink('C:\\Users\\a.txt'), 'local')
  assert.equal(classifyLink('/home/a.txt'), 'local')
  assert.equal(classifyLink('https://a.b'), 'web')
})
