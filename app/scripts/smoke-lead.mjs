// Real CLI check for model choice and lead switching. Tiny prompts; temp project and DB; never changes CLI configuration.
// Usage: node scripts/smoke-lead.mjs [a|b|c]   (a: Codex model, b: Claude model change, c: switch Claude -> Codex)
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tsImport } from 'tsx/esm/api'

const { CodexAdapter } = await tsImport('../src/main/adapters/codex.ts', import.meta.url)
const { closeChildren } = await tsImport('../src/main/adapters/process.ts', import.meta.url)
const { Conversations } = await tsImport('../src/main/conversation/index.ts', import.meta.url)
const { PermissionQueue } = await tsImport('../src/main/permission/index.ts', import.meta.url)
const { openDb } = await tsImport('../src/main/store/db.ts', import.meta.url)
const { addProject } = await tsImport('../src/main/store/projects.ts', import.meta.url)
const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixture = join(appDir, '.tmp-test', `smoke-lead-${Date.now()}-${process.pid}`)
mkdirSync(join(fixture, 'project'), { recursive: true })
const only = process.argv[2]
const results = []
const report = (test, ok, detail) => { results.push({ test, ok, detail }); console.log(`SMOKE ${ok ? 'PASS' : 'FAIL'} ${test}: ${detail}`) }

// Capture log lines (Claude init model, Codex turn model) printed by the app log.
const logLines = []
const write = process.stdout.write.bind(process.stdout)
process.stdout.write = (chunk, ...rest) => { logLines.push(String(chunk)); return write(chunk, ...rest) }

const db = openDb(join(fixture, 'han-ul.db'))
const project = addProject(db, 'smoke', join(fixture, 'project'))
const waiters = new Map()
const service = new Conversations(db, join(fixture, 'userData'), new PermissionQueue(() => undefined), (id, event) => {
  if (event.t === 'idle') { waiters.get(id)?.(); waiters.delete(id) }
})
const idle = (id, ms = 240000) => new Promise((ok, fail) => {
  const timer = setTimeout(() => fail(new Error('timed out')), ms)
  waiters.set(id, () => { clearTimeout(timer); ok() })
})
async function ask(id, text) {
  const done = idle(id)
  service.send(id, text)
  await done
  const last = service.snapshot(id).messages.at(-1)
  if (last.role !== 'lead') throw new Error(`no reply: ${last.text}`)
  return last.text
}

async function codexModel() {
  const adapter = new CodexAdapter()
  const acc = { id: 'smoke-codex', provider: 'codex', name: 'smoke', home: join(homedir(), '.codex') }
  const listed = (await service.models('codex')).models
  console.log(`SMOKE INFO codex models ${JSON.stringify(listed)}`)
  const raw = await adapter.listModels(acc)
  const pick = raw.find(m => /mini/i.test(m)) ?? raw[1] ?? raw[0]
  assert.ok(pick && pick !== 'default', 'no non-default model listed')
  const conversation = service.create(project.id, 'codex model', 'codex', pick)
  const reply = await ask(conversation.id, 'Reply with just: ok')
  assert.match(reply, /ok/i)
  const thread = db.prepare('SELECT model FROM sessions WHERE conversation_id=?').get(conversation.id)
  report('a codex non-default model', true, `listed=${listed.length} picked=${pick} session.model=${thread.model} reply=${JSON.stringify(reply)}`)
}

async function claudeModel() {
  const conversation = service.create(project.id, 'claude model', 'claude', 'default')
  const first = await ask(conversation.id, 'Reply with just: ok')
  const before = logLines.filter(l => l.includes('init session')).map(l => l.trim().split(' model ').pop())
  await service.setModel(conversation.id, 'haiku')
  const second = await ask(conversation.id, 'Reply with just: ok')
  const inits = logLines.filter(l => l.includes('init session')).map(l => l.trim().split(' model ').pop())
  const after = inits.slice(before.length)
  assert.ok(after.some(m => /haiku/i.test(m)), `init model after change: ${after}`)
  assert.match(second, /ok/i)
  report('b claude model change mid-conversation', true, `first=${JSON.stringify(first)} initBefore=${before.join(',')} initAfter=${after.join(',')} second=${JSON.stringify(second)}`)
}

async function switchLead() {
  const conversation = service.create(project.id, 'switch', 'claude', 'haiku')
  const first = await ask(conversation.id, 'We are naming a new CSV parser library "Kestrel". Reply with just: ok')
  const switched = idle(conversation.id)
  service.switchLead(conversation.id, 'codex', 'default')
  await switched
  const snap = service.snapshot(conversation.id)
  const change = db.prepare('SELECT summary FROM lead_changes WHERE conversation_id=?').get(conversation.id)
  assert.equal(snap.account.provider, 'codex', snap.messages.at(-1).text)
  const answer = await ask(conversation.id, 'What was this conversation about? One short sentence.')
  assert.match(answer, /kestrel|csv|parser/i)
  const sessions = db.prepare('SELECT a.provider, s.model FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE conversation_id=?').all(conversation.id)
  report('c switch Claude -> Codex', true, `first=${JSON.stringify(first)} divider=${JSON.stringify(snap.messages.at(-1).text)} summary=${JSON.stringify(change.summary)} sessions=${JSON.stringify(sessions)} answer=${JSON.stringify(answer)}`)
}

try {
  for (const [key, run] of [['a', codexModel], ['b', claudeModel], ['c', switchLead]]) {
    if (only && only !== key) continue
    // b는 공식 /config model=로 사용자 ~/.claude/settings.json 모델을 바꾸므로 직접 고를 때(only=b)만 돈다
    if (key === 'b' && only !== 'b') { console.log('SKIP b — 사용자 Claude 모델 설정을 바꾸는 시험이라 기본으로 돌리지 않음'); continue }
    try { await run() } catch (e) { report(key, false, e.stack ?? String(e)) }
  }
} finally {
  await service.close()
  await closeChildren()
  db.close()
  await rm(fixture, { recursive: true, force: true })
  process.stdout.write = write
  writeFileSync(join(appDir, 'scripts', 'smoke-lead-results.json'), JSON.stringify({ checkedAt: new Date().toISOString(), results }, null, 2) + '\n', 'utf8')
  console.log(`SMOKE SUMMARY ${JSON.stringify(results.map(r => [r.test, r.ok]))}`)
}
process.exitCode = results.some(r => !r.ok) ? 1 : 0
