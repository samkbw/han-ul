import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { copyFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fixture } from './fakes'
import { migrations } from '../src/main/store/migrations'
import { migrate, openDb } from '../src/main/store/db'
import { setSessionService } from '../src/main/transcript/sessions'
import { lastConversation } from '../src/main/store/workspace'

test('version 16 migrates a fixture copy, backs it up, retains workers and tags every old lead', async () => {
  const f = fixture()
  try {
    const file = path.join(f.dir, 'fixture-v15.db'), copy = path.join(f.dir, 'copy.db')
    const old = new Database(file)
    old.pragma('foreign_keys = ON')
    old.exec('CREATE TABLE schema_version(version INTEGER, applied_at INTEGER)')
    for (const m of migrations.filter(m => m.version <= 15)) { old.exec(m.sql); old.prepare('INSERT INTO schema_version VALUES (?,0)').run(m.version) }
    old.prepare("INSERT INTO accounts(id,provider,name,home) VALUES('a','claude','a',?)").run(path.join(f.dir, 'claude-home'))
    old.prepare("INSERT INTO projects(id,name,path,created_at,last_opened_at) VALUES('p','p',?,0,0)").run(f.cwd)
    old.exec(`INSERT INTO conversations(id,project_id,title,lead_account_id,created_at,updated_at) VALUES('c','p','c','a',0,0);
      INSERT INTO sessions(id,conversation_id,account_id,role,provider_session_id,created_at) VALUES('lead','c','a','lead','current',0),('worker','c','a','worker','worker-session',1);
      UPDATE conversations SET lead_session_id='lead';
      INSERT INTO lead_sessions VALUES('c',1,'a','claude','previous',0),('c',2,'a','claude','current',1);
      INSERT INTO tasks(id,conversation_id,worker_account_id,session_id,title,files,status,started_at) VALUES('task','c','a','worker','read','[]','done',0);
      INSERT INTO settings VALUES('conversation.last.p','c');
      INSERT INTO conversations(id,project_id,title,lead_account_id,created_at,updated_at) VALUES('orphan','p','orphan','a',0,0);
      INSERT INTO sessions(id,conversation_id,account_id,role,provider_session_id,created_at) VALUES('orphan-worker','orphan','a','worker','orphan-session',1);
      INSERT INTO tasks(id,conversation_id,worker_account_id,session_id,title,files,status,started_at) VALUES('orphan-task','orphan','a','orphan-worker','read','[]','done',0);`)
    old.close(); copyFileSync(file, copy)
    const tagged: string[] = []
    const db = openDb(copy, leads => {
      const before = new Database(copy, { readonly: true })
      assert.ok(before.prepare("SELECT 1 FROM conversations WHERE id='c'").get())
      assert.ok(readdirSync(f.dir).some(name => name.startsWith('copy.db.v15-') && name.endsWith('.bak')))
      before.close()
      for (const lead of leads) { assert.equal(lead.home, path.join(f.dir, 'claude-home')); assert.equal(lead.cwd, f.cwd); tagged.push(lead.sessionId) }
    })
    try {
      assert.equal(migrate(db), migrations.at(-1)!.version)
      const original = new Database(file, { readonly: true })
      assert.equal((original.prepare('SELECT max(version) v FROM schema_version').get() as { v: number }).v, 15); original.close()
      const backup = readdirSync(f.dir).find(name => name.startsWith('copy.db.v15-') && name.endsWith('.bak'))
      assert.ok(backup)
      const saved = new Database(path.join(f.dir, backup!), { readonly: true })
      assert.ok(saved.prepare("SELECT 1 FROM conversations WHERE id='c'").get()); saved.close()
      for (const table of ['conversations', 'lead_sessions', 'known_lead_sessions', 'lead_previous', 'lead_changes', 'messages']) assert.equal(db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(table), undefined)
      assert.deepEqual(db.prepare("SELECT id,conversation_id,role,provider_session_id FROM sessions WHERE id='worker'").all(), [{ id: 'worker', conversation_id: 'current', role: 'worker', provider_session_id: 'worker-session' }])
      assert.deepEqual(db.prepare('SELECT conversation_id,project_id,lead_account_id,session_id FROM tasks').get(), { conversation_id: 'current', project_id: 'p', lead_account_id: 'a', session_id: 'worker' })
      assert.deepEqual(db.prepare('SELECT * FROM attachment_roots').get(), { session_id: 'current', directory: 'c' })
      assert.deepEqual(lastConversation(db, 'p'), { id: 'current', accountId: 'a', provider: 'claude' })
      assert.equal((db.prepare("SELECT conversation_id FROM sessions WHERE id='orphan-worker'").get() as { conversation_id: string }).conversation_id, 'orphan')
      assert.ok(db.prepare("SELECT 1 FROM tasks WHERE id='orphan-task' AND session_id='orphan-worker'").get())
      assert.deepEqual(db.pragma('foreign_key_check'), [])
      assert.deepEqual(tagged.sort(), ['current', 'previous'])
      const tags: string[] = []
      setSessionService(db, { async listSessions() { return [] }, async readMessages() { return [] }, async tagLead(acc, id, cwd) { assert.equal(acc.home, path.join(f.dir, 'claude-home')); assert.equal(cwd, f.cwd); tags.push(id) } })
      const { Conversations } = await import('../src/main/conversation')
      const migrated = new Conversations(db, f.dir, f.permissions, () => {}, f.adapters)
      await migrated.processPendingTags()
      assert.deepEqual(tags, [])
      assert.equal((db.prepare('SELECT count(*) n FROM pending_tags').get() as any).n, 0)
      await migrated.close()
    } finally { db.close() }
    const failedCopy = path.join(f.dir, 'failed.db')
    copyFileSync(file, failedCopy)
    // A tagging failure no longer stops the app: the migration completes and every untagged lead stays in pending_tags for retry.
    const failedDb = openDb(failedCopy, () => { throw new Error('tag unavailable') })
    failedDb.close()
    const unchanged = new Database(failedCopy, { readonly: true })
    assert.equal((unchanged.prepare('SELECT max(version) v FROM schema_version').get() as { v: number }).v, migrations.at(-1)!.version)
    assert.deepEqual((unchanged.prepare("SELECT session_id FROM pending_tags ORDER BY session_id").all() as any[]).map(r => r.session_id), ['current', 'previous'])
    unchanged.close()
  } finally { await f.cleanup() }
})

test('official SDK tags a temporary legacy lead before openDb removes its tables', async () => {
  const f = fixture()
  const saved = process.env.CLAUDE_CONFIG_DIR
  try {
    const { randomUUID } = await import('node:crypto')
    const id = randomUUID(), home = path.join(f.dir, 'sdk-home'), file = path.join(f.dir, 'official-v15.db')
    process.env.CLAUDE_CONFIG_DIR = home
    const folder = path.join(home, 'projects', f.cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(folder, { recursive: true })
    writeFileSync(path.join(folder, id + '.jsonl'), JSON.stringify({ type: 'user', sessionId: id, uuid: randomUUID(), isSidechain: false, cwd: f.cwd, entrypoint: 'sdk-cli', message: { role: 'user', content: 'legacy lead' } }) + '\n')
    const old = new Database(file)
    old.exec('CREATE TABLE schema_version(version INTEGER, applied_at INTEGER)')
    for (const m of migrations.filter(m => m.version <= 15)) { old.exec(m.sql); old.prepare('INSERT INTO schema_version VALUES (?,0)').run(m.version) }
    old.prepare("INSERT INTO accounts(id,provider,name,home) VALUES('a','claude','a',?)").run(home)
    old.prepare("INSERT INTO projects(id,name,path,created_at,last_opened_at) VALUES('p','p',?,0,0)").run(f.cwd)
    old.exec("INSERT INTO conversations(id,project_id,title,lead_account_id,created_at,updated_at) VALUES('c','p','c','a',0,0)")
    old.prepare("INSERT INTO lead_sessions VALUES('c',1,'a','claude',?,0)").run(id)
    old.close()
    const db = openDb(file)
    assert.equal((db.prepare('SELECT count(*) n FROM pending_tags').get() as any).n, 0)
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='lead_sessions'").get(), undefined)
    db.close()
    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    assert.equal((await sdk.listSessions({ dir: f.cwd, includeProgrammatic: true })).find(row => row.sessionId === id)?.tag, 'hanul')
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved
    await f.cleanup()
  }
})
