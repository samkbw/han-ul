import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import Database from 'better-sqlite3'
import type { Usage } from '../src/main/adapters/types'
import { Rules, launchRules } from '../src/main/rules'
import { Accounts } from '../src/main/accounts'
import { openDb, migrate } from '../src/main/store/db'
import { migrations } from '../src/main/store/migrations'
import { cleanupPreview, cleanupSessions } from '../src/main/store/cleanup'
import { leadInstructions } from '../src/main/conversation/instructions'
import { saveWorkerRules } from '../src/main/orchestra/workerRules'
import { fixture, FakeAdapter, waitFor } from './fakes'
// 규칙 상태 시험(npm test 목록에 넣는 대신 여기서 함께 돌린다)
import './rules-state.test'

const temp = () => {
  const root = path.resolve(__dirname, '../.tmp-test')
  mkdirSync(root, { recursive: true })
  return mkdtempSync(path.join(root, 'stage3-'))
}
const fakeHome = (dir: string) => {
  const home = path.join(dir, 'fake-home'), data = path.join(dir, 'app')
  const claude = path.join(home, '.claude', 'CLAUDE.md'), codex = path.join(home, '.codex', 'AGENTS.md')
  mkdirSync(path.dirname(claude), { recursive: true }); mkdirSync(path.dirname(codex), { recursive: true })
  return { home, data, claude, codex }
}
test('global rules merge into ~/.codex/AGENTS.md with @ import, backups first, restorable', async () => {
  const dir = temp(), db = openDb(':memory:')
  try {
    const { home, data, claude, codex } = fakeHome(dir)
    const bytes = Buffer.from('\ufeff원래 규칙\r\n@rules/extra.md\r\n\r\nCodex 규칙\r\n')
    writeFileSync(claude, bytes); writeFileSync(codex, 'Codex 규칙\n')
    db.prepare("UPDATE rules SET text='한울에만 있던 규칙' WHERE id=1").run()
    const rules = new Rules(db, data, home)
    assert.equal(rules.snapshot().legacy, '한울에만 있던 규칙')
    rules.merge('delete')
    const snap = rules.snapshot()
    assert.equal(snap.asked, true); assert.equal(snap.choice, 'delete'); assert.equal(snap.legacy, '')
    assert.equal(readFileSync(codex, 'utf8'), 'Codex 규칙\n\n원래 규칙\n\n한울에만 있던 규칙\n')
    assert.equal(readFileSync(claude, 'utf8'), '@~/.codex/AGENTS.md\n@rules/extra.md\n')
    assert.equal(snap.state, 'merged')
    assert.equal(snap.backups.length, 2)
    const backup = snap.backups.find(b => b.original === claude)!
    assert.ok(backup.backup.startsWith(data)); assert.deepEqual(readFileSync(backup.backup), bytes)
    // 저장은 그 파일 하나만 고치고 import 줄을 지킨다
    rules.save('새 규칙\n')
    assert.equal(readFileSync(codex, 'utf8'), '새 규칙\n')
    assert.equal(rules.snapshot().backups.length, 3)
    // 되돌리기: 지금 파일을 먼저 백업하고 덮는다
    rules.restore(backup.id)
    assert.deepEqual(readFileSync(claude), bytes)
    assert.ok(rules.snapshot().backups.some(b => b.original === claude && readFileSync(b.backup, 'utf8') === '@~/.codex/AGENTS.md\n@rules/extra.md\n'))
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})
test('global rules refuse to overwrite files changed outside Han-ul', async () => {
  const dir = temp(), db = openDb(':memory:')
  try {
    const { home, data, codex } = fakeHome(dir)
    writeFileSync(codex, 'A\n')
    const rules = new Rules(db, data, home)
    assert.throws(() => rules.save('B'), /먼저 읽어/)
    rules.snapshot(); writeFileSync(codex, 'outside\n')
    assert.throws(() => rules.save('B'), /밖에서 바뀌었/)
    assert.equal(readFileSync(codex, 'utf8'), 'outside\n')
    rules.snapshot(); rules.save('B'); assert.equal(readFileSync(codex, 'utf8'), 'B')
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})
for (const state of ['none', 'claudeOnly', 'codexOnly', 'separate', 'merged', 'mergedKeep']) {
  for (const choice of (state.startsWith('merged') ? ['keep'] : ['delete', 'keep', 'settings']) as ('delete' | 'keep' | 'settings')[]) {
    test('legacy migration ' + state + ' ' + choice, async () => {
      const dir = temp(), db = openDb(':memory:')
      try {
        const { home, data, claude, codex } = fakeHome(dir)
        const shared = state.startsWith('merged')
        const original = new Map<string, string>()
        if (shared || state === 'claudeOnly' || state === 'separate') original.set(claude,
          (shared ? '@~/.codex/AGENTS.md\n' : '') + (state === 'merged' ? '' : 'C\n'))
        if (state !== 'none' && state !== 'claudeOnly') original.set(codex, 'X\n')
        for (const [file, text] of original) writeFileSync(file, text)
        db.prepare("UPDATE rules SET text='Legacy'").run()
        const rules = new Rules(db, data, home)
        assert.equal(rules.snapshot().state, state)
        if (choice === 'settings' && state !== 'none') rules.change('merge')
        else rules.merge(choice === 'settings' ? 'delete' : choice)
        const after = rules.snapshot()
        assert.equal(after.legacy, '')
        assert.equal(after.state, shared ? state : choice === 'keep' ? 'separate' : 'merged')
        assert.equal(readFileSync(codex, 'utf8').match(/Legacy/g)?.length, 1)
        if (shared) assert.equal(readFileSync(claude, 'utf8'), original.get(claude))
        for (const [file, text] of original) {
          if (readFileSync(file, 'utf8') === text) continue
          const backup = after.backups.find(b => b.original === file)
          assert.ok(backup)
          assert.equal(readFileSync(backup.backup, 'utf8'), text)
        }
      } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
    })
  }
}
for (const choice of ['keep', 'skip'] as const) test(`global rules ${choice}: originals stay`, async () => {
  const dir = temp(), db = openDb(':memory:')
  try {
    const { home, data, claude, codex } = fakeHome(dir)
    writeFileSync(claude, 'C\n'); writeFileSync(codex, 'X\n')
    db.prepare("UPDATE rules SET text='L' WHERE id=1").run()
    const rules = new Rules(db, data, home); rules.snapshot()
    rules.merge(choice)
    const snap = rules.snapshot()
    assert.equal(snap.choice, choice)
    if (choice === 'skip') { assert.equal(readFileSync(claude, 'utf8'), 'C\n'); assert.equal(readFileSync(codex, 'utf8'), 'X\n'); assert.equal(snap.legacy, 'L'); assert.equal(snap.backups.length, 0) }
    else { assert.equal(readFileSync(claude, 'utf8'), 'C\n\nL\n'); assert.equal(readFileSync(codex, 'utf8'), 'X\n\nL\n'); assert.equal(snap.legacy, ''); assert.equal(snap.backups.length, 2) }
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})
test('launch rules: default accounts read the file themselves, own-home accounts get it injected', async () => {
  const dir = temp(), db = openDb(':memory:')
  try {
    const { home, codex } = fakeHome(dir)
    writeFileSync(codex, 'G\n')
    assert.equal(launchRules(db, { provider: 'codex', home: path.join(home, '.codex') }, home), '')
    assert.equal(launchRules(db, { provider: 'claude', home: path.join(home, '.claude') }, home), '')
    // 추가한 Claude 계정: 기본 Claude가 읽는 규칙(~/.claude/CLAUDE.md, import 포함)만 넣는다
    assert.equal(launchRules(db, { provider: 'claude', home: path.join(dir, 'acc') }, home), '')
    assert.equal(launchRules(db, { provider: 'codex', home: path.join(dir, 'acc') }, home), 'G')
    db.prepare("UPDATE rules SET text='L' WHERE id=1").run()
    assert.equal(launchRules(db, { provider: 'codex', home: path.join(home, '.codex') }, home), 'L')
    // 이전 방식으로 합쳤던 사용자는 새 방식으로 다시 묻는다
    db.prepare("UPDATE rules SET asked=1, merge_choice='keep' WHERE id=1").run()
    assert.equal(new Rules(db, dir, home).snapshot().asked, false)
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})


test('account add creates its own config folder; worker model and per-account usage cache are stored', async () => {
  const dir = temp(), db = openDb(':memory:')
  try {
    const adapters = { claude: new FakeAdapter('claude'), codex: new FakeAdapter('codex') }
    let reads = 0
    adapters.codex.readUsage = async () => { reads++; return { windows: [{ label: 'primary', percent: reads }], checkedAt: Date.now() } }
    const accounts = new Accounts(db, dir, adapters)
    const first = await accounts.add('codex'), second = await accounts.add('codex')
    assert.notEqual(first.home, second.home); assert.ok(first.home.startsWith(path.join(dir, 'accounts'))); assert.ok(existsSync(first.home))
    assert.equal(accounts.get(first.id).home, first.home)
    await accounts.workerModel(first.id, 'account-model'); assert.equal(accounts.get(first.id).workerModel, 'account-model')
    await assert.rejects(accounts.workerModel(first.id, 'unlisted'))
    await accounts.usage(first.id); await accounts.usage(first.id); assert.equal(reads, 1)
    await accounts.usage(second.id); assert.equal(reads, 2)
    assert.equal((await accounts.list()).filter(r => r.account.provider === 'claude').length, 1)
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})

test('usage returns stale values immediately and shares the background read with fresh callers', async () => {
  const dir = temp(), db = openDb(':memory:')
  try {
    const adapters = { claude: new FakeAdapter('claude'), codex: new FakeAdapter('codex') }
    const accounts = new Accounts(db, dir, adapters)
    const account = await accounts.add('codex')
    const stale = { windows: [{ label: 'primary', percent: 89 }], checkedAt: Date.now() - 61_000 }
    const latest = { windows: [{ label: 'primary', percent: 90 }], checkedAt: Date.now() }
    accounts.rememberUsage(account.id, stale)
    let resolve!: (usage: Usage) => void
    const pending = new Promise<Usage>(done => { resolve = done })
    let reads = 0
    adapters.codex.readUsage = () => { reads++; return pending }
    assert.equal(await accounts.usage(account.id), stale)
    const fresh = accounts.usage(account.id, { fresh: true })
    assert.equal(await accounts.usage(account.id), stale)
    assert.equal(reads, 1)
    resolve(latest)
    assert.equal(await fresh, latest)
    assert.equal(await accounts.usage(account.id), latest)
    assert.equal(reads, 1)
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})

test('cold usage stops waiting while a fresh caller shares the same pending read', async () => {
  const dir = temp(), db = openDb(':memory:')
  try {
    const adapters = { claude: new FakeAdapter('claude'), codex: new FakeAdapter('codex') }
    const accounts = new Accounts(db, dir, adapters)
    const account = await accounts.add('codex')
    let resolve!: (usage: Usage) => void
    const pending = new Promise<Usage>(done => { resolve = done })
    let reads = 0
    adapters.codex.readUsage = () => { reads++; return pending }
    const cold = accounts.usage(account.id)
    const fresh = accounts.usage(account.id, { fresh: true })
    assert.equal(await cold, null)
    assert.equal(reads, 1)
    const latest = { windows: [{ label: 'primary', percent: 90 }], checkedAt: Date.now() }
    resolve(latest)
    assert.equal(await fresh, latest)
    assert.equal(await accounts.usage(account.id), latest)
    assert.equal(reads, 1)
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})

test('version 3 database migrates without losing existing account or session', () => {
  const db = new Database(':memory:')
  try {
    db.exec('CREATE TABLE schema_version(version INTEGER NOT NULL, applied_at INTEGER NOT NULL)')
    for (const migration of migrations.filter(m => m.version <= 3)) { db.exec(migration.sql); db.prepare('INSERT INTO schema_version VALUES(?,0)').run(migration.version) }
    db.exec("INSERT INTO accounts VALUES('a','claude','기존','fake-home')")
    db.exec("INSERT INTO projects(id,name,path,created_at,last_opened_at) VALUES('p','프로젝트','fake-project',0,0)")
    db.exec("INSERT INTO conversations(id,project_id,title,created_at,updated_at) VALUES('c','p','대화',0,0)")
    db.exec("INSERT INTO sessions(id,conversation_id,account_id,role,provider_session_id,created_at) VALUES('s','c','a','worker','original-session',0)")
    for (const m of migrations.filter(m => m.version > 3 && m.version <= 15)) { db.exec(m.sql); db.prepare('INSERT INTO schema_version VALUES (?,0)').run(m.version) }
    db.exec("INSERT INTO lead_sessions VALUES('c',1,'a','claude','main-session',0)")
    assert.equal(migrate(db), migrations.length)
    assert.deepEqual(db.prepare('SELECT name,worker_model FROM accounts').get(), { name: '기존', worker_model: 'default' })
    assert.deepEqual(db.prepare('SELECT text,asked FROM rules').get(), { text: '', asked: 0 })
    assert.deepEqual(db.prepare('SELECT provider_session_id,cleaned_at FROM sessions').get(), { provider_session_id: 'original-session', cleaned_at: null })
    assert.ok((db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).some(c => c.name === 'cleaned_at'))
  } finally { db.close() }
})

test('cleanup deletes only database-owned Claude and Codex files; foreign files and chat survive', async () => {
  const dir = temp(), db = openDb(':memory:')
  try {
    const claudeHome = path.join(dir, 'claude'), codexHome = path.join(dir, 'codex')
    db.prepare('INSERT INTO projects(id,name,path,created_at,last_opened_at) VALUES(?,?,?,?,?)').run('p', '시험', dir, 0, 0)
    for (const [provider, home, uuid] of [['claude', claudeHome, '11111111-1111-1111-1111-111111111111'], ['codex', codexHome, '22222222-2222-2222-2222-222222222222']]) {
      db.prepare('INSERT INTO accounts(id,provider,name,home) VALUES(?,?,?,?)').run(provider, provider, provider, home)
      db.prepare("INSERT INTO sessions(id,conversation_id,account_id,role,provider_session_id,created_at) VALUES(?,'c',?,'worker',?,0)").run(provider, provider, uuid)
      const folder = path.join(home, provider === 'claude' ? 'projects/project' : 'sessions/2026/11/23'); mkdirSync(folder, { recursive: true })
      writeFileSync(path.join(folder, provider === 'claude' ? `${uuid}.jsonl` : `rollout-2026-11-23-${uuid}.jsonl`), 'owned')
      writeFileSync(path.join(folder, 'foreign.jsonl'), 'foreign')
      writeFileSync(path.join(folder, `not-rollout-${uuid}.jsonl`), 'foreign too')
    }
    const preview = cleanupPreview(db)
    assert.equal(preview.length, 2); assert.equal(preview.reduce((n, i) => n + i.bytes, 0), 10)
    cleanupSessions(db, preview)
    assert.ok(preview.every(item => !existsSync(item.file)))
    for (const item of preview) {
      const folder = path.dirname(item.file)
      assert.equal(readFileSync(path.join(folder, 'foreign.jsonl'), 'utf8'), 'foreign')
      assert.ok(readdirSync(folder).some(file => file.startsWith('not-rollout-')))
    }
    assert.equal((db.prepare('SELECT COUNT(*) n FROM sessions WHERE cleaned_at IS NOT NULL').get() as { n: number }).n, 2)
    assert.deepEqual(cleanupPreview(db), [])
    await assert.rejects(async () => cleanupSessions(db, preview), /정리 대상/)
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})

test('logged-out turns end without closing the live Claude; re-login allows resend in the same session', async () => {
  const f = fixture()
  try {
    const adapter = f.adapters.claude
    let loggedIn = false
    adapter.loginStatus = async () => loggedIn ? 'ok' : 'logged_out'
    adapter.login = async () => { loggedIn = true }
    const accounts = new Accounts(f.db, f.dir, f.adapters)
    const service = f.createService(), conversation = service.create(f.project.id, '인증', 'claude')
    service.send(conversation.id, '첫 요청')
    await waitFor(() => adapter.sessions[0]?.sent.length === 1)
    adapter.sessions[0].emit({ t: 'error', code: 'not_logged_in', message: '401 unauthorized' })
    await waitFor(() => !service.snapshot(conversation.id).active)
    assert.equal(adapter.opens.length, 1)
    assert.ok(f.notifications.some(n => n.event.t === 'error' && n.event.code === 'not_logged_in'))
    assert.equal(await accounts.login(service.snapshot(conversation.id).account!.id), 'ok')
    service.send(conversation.id, '다시 보냄')
    await waitFor(() => adapter.sessions[0].sent.length === 2)
    adapter.sessions[0].emit({ t: 'error', code: 'not_logged_in', message: '401 unauthorized' })
    loggedIn = false
    await waitFor(() => !service.snapshot(conversation.id).active)
    assert.equal(adapter.sessions[0].closeCount, 0)
    assert.equal(await accounts.login(service.snapshot(conversation.id).account!.id), 'ok')
    service.send(conversation.id, '재로그인 뒤 요청')
    await waitFor(() => adapter.sessions[0].sent.length === 3)
    assert.equal(adapter.opens.length, 1)
    adapter.sessions[0].emit({ t: 'done', text: '성공' })
    await waitFor(() => !service.snapshot(conversation.id).active)
    assert.equal(service.snapshot(conversation.id).messages.filter(m => m.role === 'lead').at(-1)?.text, '성공')
    assert.equal(service.snapshot(conversation.id).messages.filter(m => m.role === 'user').length, 3)
  } finally { await f.cleanup() }
})

test('a Codex session that cannot see a new login is reopened with the same session before the next message', async () => {
  const f = fixture()
  try {
    const adapter = f.adapters.codex, service = f.createService(), conversation = service.create(f.project.id, '계정 바꾸기', 'codex')
    service.send(conversation.id, '첫 요청')
    await waitFor(() => adapter.sessions[0]?.sent.length === 1)
    Object.assign(adapter.sessions[0], { loginChanged: () => true })
    assert.equal(adapter.sessions[0].closeCount, 0)
    adapter.sessions[0].emit({ t: 'done', text: '첫 답' })
    await waitFor(() => !service.snapshot(conversation.id).active)
    service.send(conversation.id, '새 계정으로')
    await waitFor(() => adapter.sessions[1]?.sent.length === 1)
    assert.equal(adapter.sessions[0].closeCount, 1)
    assert.equal(adapter.opens[1].resumeId, adapter.sessions[0].sessionId)
    adapter.sessions[1].emit({ t: 'done', text: '둘째 답' })
    await waitFor(() => !service.snapshot(conversation.id).active)
  } finally { await f.cleanup() }
})

test('global rules follow base instructions on every launch; handoff contains original session paths', async () => {
  const f = fixture()
  try {
    for (const adapter of Object.values(f.adapters)) {
      adapter.readUsage = async () => ({ windows: [{ label: '5시간', minutes: 300, percent: 10 }], checkedAt: Date.now() })
    }
    f.db.prepare('UPDATE rules SET text=?').run('GLOBAL_MARKER')
    const service = f.createService(), conversation = service.create(f.project.id, '기록', 'claude')
    service.send(conversation.id, '요약에서 빠질 비밀: KITE-921')
    await waitFor(() => f.adapters.claude.sessions[0]?.sent.length === 1)
    const options = f.adapters.claude.opens[0]
    assert.equal(options.instructions, `${leadInstructions(f.dir)}\n\nWhen delegating work that needs a user-attached image to a Codex teammate, include its full path from [HANUL:attachments] in the task prompt.\n\nGLOBAL_MARKER`)
    assert.equal(readFileSync(options.instructionsFile!, 'utf8'), options.instructions)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '알겠습니다' })
    await waitFor(() => !service.snapshot(conversation.id).active)
    saveWorkerRules(f.dir, { leadMarginPercent: 35, teammateStopPercent: 92, weeklyWarnPercent: 75, freeAccountsFirst: false, unlimitedAccountsFirst: false, body: 'WORKER_RULES_AFTER_EDIT' })
    service.switchLead(conversation.id, 'codex', 'default')
    await waitFor(() => !!f.adapters.codex.sessions[0] && !service.snapshot(conversation.id).switching)
    assert.equal(f.adapters.codex.sessions[0].sent.length, 0)
    const message = f.adapters.codex.opens[0].instructions!
    assert.match(message, /leadMarginPercent: 35\nteammateStopPercent: 92\nweeklyWarnPercent: 75\nfreeAccountsFirst: false\nunlimitedAccountsFirst: false\nWORKER_RULES_AFTER_EDIT/)
    assert.match(message, /official session history/)
    assert.ok(!message.includes('KITE-921'))
    assert.ok(message.includes(f.adapters.claude.sessions[0].sessionId))
    await waitFor(() => !service.snapshot(conversation.id).active)
  } finally { await f.cleanup() }
})
