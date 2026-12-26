import assert from 'node:assert/strict'
import { mkdirSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tsImport } from 'tsx/esm/api'

const { ClaudeAdapter } = await tsImport('../src/main/adapters/claude.ts', import.meta.url)
const { CodexAdapter } = await tsImport('../src/main/adapters/codex.ts', import.meta.url)
const { closeChildren } = await tsImport('../src/main/adapters/process.ts', import.meta.url)
const { Conversations, defaultAccount } = await tsImport('../src/main/conversation/index.ts', import.meta.url)
const { Accounts } = await tsImport('../src/main/accounts/index.ts', import.meta.url)
const { PermissionQueue } = await tsImport('../src/main/permission/index.ts', import.meta.url)
const { openDb } = await tsImport('../src/main/store/db.ts', import.meta.url)
const { addProject } = await tsImport('../src/main/store/projects.ts', import.meta.url)
const { events } = await tsImport('../src/main/events.ts', import.meta.url)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixture = join(root, '.tmp-test', `stage4-smoke-${Date.now()}`)
const cwd = join(fixture, 'project')
mkdirSync(cwd, { recursive: true })
const results = { checkedAt: new Date().toISOString(), results: [], timeline: [] }
let service, db
const off = []
const record = (test, detail) => { results.results.push({ test, ...detail }); console.log('SMOKE', JSON.stringify(results.results.at(-1))) }
async function waitFor(condition, timeout = 240000) {
  const deadline = Date.now() + timeout
  while (!condition()) { if (Date.now() >= deadline) throw new Error('Smoke timeout'); await new Promise(r => setTimeout(r, 100)) }
}
try {
  db = openDb(join(fixture, 'app.db'))
  const copied = {}
  for (const provider of ['claude', 'codex']) {
    const account = defaultAccount(db, provider), home = join(fixture, `${provider}-home`)
    mkdirSync(home)
    for (const name of provider === 'claude' ? ['.credentials.json', '.claude.json'] : ['auth.json', 'config.toml']) {
      const source = join(homedir(), `.${provider}`, name)
      if (existsSync(source)) copyFileSync(source, join(home, name))
    }
    db.prepare('UPDATE accounts SET home=? WHERE id=?').run(home, account.id)
    copied[provider] = { ...account, home, workerModel: 'default' }
  }
  const adapters = { claude: new ClaudeAdapter(undefined, fixture), codex: new CodexAdapter(undefined, join(fixture, 'fallback.json')) }
  for (const provider of ['claude', 'codex']) {
    assert.equal(await adapters[provider].loginStatus(copied[provider]), 'ok')
  }
  const accounts = new Accounts(db, fixture, adapters)
  // Restrict this smoke's account discovery to disposable copies; never probe the real homes.
  accounts.list = async () => Object.values(copied).map(account => ({ account, installed: true, login: 'ok' }))
  const permissions = new PermissionQueue(request => {
    if (!request) return
    const ownTool = request.kind === 'mcp' && /hanul/.test(request.tool)
    const withinFixture = request.kind === 'file' ? request.detail.includes(cwd) || request.raw?.changes?.every(c => c.path === join(cwd, 'note.txt')) : request.kind === 'command' && /note\.txt|Get-Location|pwd/.test(request.detail)
    results.timeline.push({ at: Date.now(), permission: request.tool, taskTitle: request.taskTitle, allowed: ownTool || withinFixture })
    queueMicrotask(() => permissions.answer(request.id, ownTool || withinFixture ? 'allow' : 'deny'))
  })
  service = new Conversations(db, fixture, permissions, (id, event) => {
    if (event.t === 'idle') results.timeline.push({ at: Date.now(), idle: id })
  }, adapters, accounts, async () => {})
  const project = addProject(db, '시험', cwd)
  // Create directly: create() intentionally resolves the normal default account, while this smoke uses copied homes.
  const { createConversation } = await tsImport('../src/main/store/conversations.ts', import.meta.url)
  const conversation = createConversation(db, project.id, '워커 시험', copied.claude.id, 'haiku')
  const id = conversation.id
  off.push(events.on('task.started', value => results.timeline.push({ at: Date.now(), taskStarted: value.taskId })))
  off.push(events.on('task.finished', value => results.timeline.push({ at: Date.now(), taskFinished: value.taskId, status: value.status })))
  service.send(id, 'Use Han-ul dispatch_tasks exactly once to send one task to worker codex, title "메모 생성", files ["note.txt"], prompt "Create note.txt containing exactly ok. Do not change other files. Reply briefly.". Then reply "맡겼습니다" immediately without polling or waiting. Do not run tools yourself besides dispatch_tasks.')
  await waitFor(() => service.snapshot(id).messages.some(m => m.role === 'lead') || service.snapshot(id).messages.some(m => m.role === 'system'))
  let tasks = service.orchestra.status(id)
  assert.equal(tasks.length, 1, JSON.stringify(service.snapshot(id).messages))
  const taskId = tasks[0].id
  const firstLeadAt = results.timeline.find(v => v.idle)?.at
  const workerAlreadyDone = results.timeline.some(v => v.taskFinished === taskId)
  record('lead returns before worker finishes', { ok: !workerAlreadyDone, taskId, leadSessionId: db.prepare("SELECT provider_session_id FROM sessions WHERE conversation_id=? AND role='lead'").get(id)?.provider_session_id, firstLeadAt, messages: service.snapshot(id).messages })
  assert.equal(workerAlreadyDone, false)
  await waitFor(() => ['done', 'error'].includes(service.orchestra.status(id, taskId)[0].status))
  tasks = service.orchestra.status(id)
  assert.equal(tasks[0].status, 'done', JSON.stringify(service.snapshot(id).messages))
  assert.equal(readFileSync(join(cwd, 'note.txt'), 'utf8').trim(), 'ok')
  await waitFor(() => service.snapshot(id).messages.some(m => m.kind === 'task_result') && !service.snapshot(id).active)
  const firstThread = db.prepare('SELECT provider_session_id FROM sessions WHERE id=?').get(tasks[0].session_id).provider_session_id
  record('worker result injected; file exists', { ok: true, taskId, threadId: firstThread, content: readFileSync(join(cwd, 'note.txt'), 'utf8'), messages: service.snapshot(id).messages.filter(m => m.kind === 'task_result') })
  service.send(id, `Use Han-ul continue_task exactly once with taskId "${taskId}" and prompt "Append a second line containing second to note.txt. Do not change any other files. Reply briefly.". Then reply immediately without polling or waiting.`)
  await waitFor(() => service.orchestra.status(id, taskId)[0].status === 'running')
  await waitFor(() => ['done', 'error'].includes(service.orchestra.status(id, taskId)[0].status))
  assert.equal(service.orchestra.status(id, taskId)[0].status, 'done')
  await waitFor(() => !service.snapshot(id).active)
  const secondThread = db.prepare('SELECT provider_session_id FROM sessions WHERE id=?').get(tasks[0].session_id).provider_session_id
  assert.equal(secondThread, firstThread)
  assert.match(readFileSync(join(cwd, 'note.txt'), 'utf8'), /^ok\r?\nsecond\s*$/)
  record('continue_task reuses Codex thread and appends second line', { ok: true, firstThread, secondThread, content: readFileSync(join(cwd, 'note.txt'), 'utf8') })
} catch (e) { record('smoke error', { ok: false, error: String(e.stack ?? e), messages: service && db ? db.prepare('SELECT role,text,kind FROM messages').all() : [] }) }
finally {
  for (const stop of off) stop()
  await service?.close(); await closeChildren(); db?.close()
  writeFileSync(join(root, 'scripts', 'stage4-smoke-results.json'), JSON.stringify(results, null, 2) + '\n')
  await rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
process.exitCode = results.results.some(r => !r.ok) ? 1 : 0
