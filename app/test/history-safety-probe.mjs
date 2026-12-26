import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
const out = resolve('test/logs/history-safety'); mkdirSync(out, { recursive: true })
const copy = new Database(join(out, 'han-ul.db'), { readonly: true })
const id = '37d48263-7275-48e5-a2a2-5603f6c5462e'
writeFileSync(join(out, 'db-evidence.json'), JSON.stringify({ conversation: copy.prepare('select * from conversations where id=?').get(id), lead: copy.prepare('select * from lead_sessions where conversation_id=?').all(id), sessions: copy.prepare('select * from sessions where conversation_id=?').all(id), accounts: copy.prepare('select id,provider,home from accounts').all() }, null, 2)); copy.close()
// Run history-safety-setup.mjs first; all app-server operations use that copy.
const home = join(out, 'home/.codex')
const files = []
function walk(p) { for (const e of readdirSync(p, { withFileTypes: true })) { const f = join(p, e.name); e.isDirectory() ? walk(f) : files.push(f) } }
walk(join(home, 'sessions'))
let chosen, max = 0
for (const f of files.filter(f => f.endsWith('.jsonl'))) { const n = (readFileSync(f, 'utf8').match(/"type":"turn_context"/g) || []).length; if (n > max) { max = n; chosen = f } }
const threadId = JSON.parse(readFileSync(chosen, 'utf8').split('\n')[0]).payload.id
const child = spawn('codex.cmd', ['app-server'], { shell: true, env: { ...process.env, CODEX_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
let seq = 0, buffer = ''; const pending = new Map()
child.stdout.on('data', c => { buffer += c; let i; while ((i = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); try { const m = JSON.parse(line); pending.get(m.id)?.(m) } catch {} } }); child.stderr.resume()
function call(method, params) { return new Promise((resolve, reject) => { const id = ++seq; const timer = setTimeout(() => reject(Error('timeout')), 120000); pending.set(id, m => { clearTimeout(timer); pending.delete(id); resolve(m) }); child.stdin.write(JSON.stringify({ id, method, params }) + '\n') }) }
try {
  const result = { threadId, rolloutTurns: max }
  result.init = await call('initialize', { clientInfo: { name: 'history-probe', version: '1' } }); child.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n')
  result.pageBefore = await call('thread/turns/list', { threadId, itemsView: 'full', limit: 1 })
  let cursor, pages = 0, turns = 0
  do {
    const page = await call('thread/turns/list', { threadId, itemsView: 'full', limit: 3, sortDirection: 'asc', ...(cursor ? { cursor } : {}) })
    if (page.error) throw Error(JSON.stringify(page.error))
    turns += page.result.data.length; pages++; cursor = page.result.nextCursor
  } while (cursor)
  result.pagination = { turns, pages }
  const read = await call('thread/read', { threadId, includeTurns: true }); result.read = read.error ?? { turns: read.result.thread.turns.length }
  result.pageAfter = await call('thread/turns/list', { threadId, itemsView: 'full', limit: 1 })
  for (const id of ['01a21674-f65f-71f1-8bde-737f522d557c', '01a21676-55c2-7fa1-94fc-8b1ab8aeb409']) {
    const page = await call('thread/turns/list', { threadId: id, itemsView: 'full' })
    const read = await call('thread/read', { threadId: id, includeTurns: true })
    result[id] = { page: page.error ?? { turns: page.result.data.length }, read: read.error ?? { turns: read.result.thread.turns.length } }
  }
  for (const key of ['pageBefore', 'pageAfter']) if (result[key].result) result[key] = { turns: result[key].result.data.length, nextCursor: !!result[key].result.nextCursor }
  const legacy = files.filter(f => f.endsWith('.jsonl')).find(f => !JSON.parse(readFileSync(f, 'utf8').split('\n')[0]).payload.history_mode)
  if (legacy) {
    const legacyId = JSON.parse(readFileSync(legacy, 'utf8').split('\n')[0]).payload.id
    const page = await call('thread/turns/list', { threadId: legacyId, itemsView: 'full' })
    const read = await call('thread/read', { threadId: legacyId, includeTurns: true })
    result.legacy = { threadId: legacyId, page: page.error ?? { turns: page.result.data.length }, read: read.error ?? { turns: read.result.thread.turns.length } }
  }
  writeFileSync(join(out, 'probe.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result))
} finally { child.stdin.end(); child.kill() }


