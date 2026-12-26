import { cleanEnv } from '../scripts/clean-env.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, openSync } from 'node:fs'
import { resolve, join } from 'node:path'
import Database from 'better-sqlite3'

const root = resolve(import.meta.dirname, '..'), port = 9398
const sleep = ms => new Promise(r => setTimeout(r, ms))
mkdirSync(resolve(root, '../logs'), { recursive: true })
const fd = openSync(resolve(root, '../logs/server.log'), 'a')
const env = cleanEnv()
const child = spawn(join(root, 'node_modules/electron/dist/electron.exe'), ['.', `--remote-debugging-port=${port}`], { cwd: root, env, windowsHide: true, stdio: ['ignore', fd, fd] })
let ws, sequence = 0, createdId
const pending = new Map()
async function evaluate(expression) {
  const id = ++sequence
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout')) }, 120000)
    pending.set(id, result => { clearTimeout(timer); resolve(result) })
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
  })
  if (result.error || result.result?.exceptionDetails) throw new Error(JSON.stringify(result.error ?? result.result.exceptionDetails))
  return result.result.result.value
}
const invoke = (channel, ...args) => evaluate(`window.api.invoke(${JSON.stringify(channel)}, ...${JSON.stringify(args)})`)
try {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`App exited ${child.exitCode}; another instance may hold the lock`)
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      const page = pages.find(p => p.type === 'page')
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j }); break }
    } catch {}
    await sleep(250)
  }
  assert.ok(ws, 'App did not open')
  ws.onmessage = event => { const result = JSON.parse(event.data); const done = pending.get(result.id); if (done) { pending.delete(result.id); done(result) } }
  for (let i = 0; i < 120; i++) { if (await evaluate('!!window.api')) break; await sleep(250) }
  const projects = await invoke('projects.list')
  assert.ok(projects.length)
  const project = projects.find(p => p.path.toLowerCase() === resolve(root, '..').toLowerCase()) ?? projects[0]
  const existing = await invoke('conversations.list', project.id)
  let historyCount = 0
  for (const conversation of existing.slice(0, 4)) {
    const snapshot = await invoke('chat.snapshot', conversation.id)
    if (snapshot.messages.length) { historyCount = snapshot.messages.length; break }
  }
  console.log(JSON.stringify({ existingHistoryMessages: historyCount }))
  if (process.argv.includes('--cli')) {
    const cli = spawn(join(process.env.USERPROFILE, '.local/bin/claude.exe'), ['-p', 'Reply only HANUL_CLI_SESSION_OK. Do not use tools.', '--model', 'haiku', '--output-format', 'stream-json', '--verbose'], { cwd: project.path, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let buffer = '', sessionId
    cli.stdout.on('data', data => {
      buffer += data
      const lines = buffer.split('\n'); buffer = lines.pop()
      for (const line of lines) { try { const m = JSON.parse(line); if (m.type === 'system' && m.subtype === 'init') sessionId = m.session_id } catch {} }
    })
    let timer
    const code = await Promise.race([new Promise((r,j) => { cli.once('exit', r); cli.once('error', j) }), new Promise((_,j) => { timer = setTimeout(() => { cli.kill(); j(new Error('CLI timed out')) }, 100000) })]).finally(() => clearTimeout(timer))
    assert.equal(code, 0); assert.ok(sessionId)
    const list = await invoke('sessions.list', project.id)
    assert.ok(list.some(s => s.id === sessionId), 'CLI-created session missing from sessions.list')
    const accounts = await invoke('accounts.list'), account = accounts.find(a => a.account.provider === 'claude' && a.isDefault).account
    const opened = await invoke('sessions.open', project.id, 'claude', account.id, sessionId)
    createdId = opened.id
    const snapshot = await invoke('chat.snapshot', opened.id)
    assert.ok(snapshot.messages.some(m => m.role === 'lead' && m.text.includes('HANUL_CLI_SESSION_OK')))
    console.log(JSON.stringify({ cliCreatedSessionListedAndOpened: true, officialSessions: list.length }))
  } else {
  const conversation = await invoke('conversations.create', project.id, '공식 세션 조회 확인', 'claude', 'haiku')
  createdId = conversation.id
  await invoke('chat.send', conversation.id, 'Reply with only HANUL_SESSION_OK. Do not use tools or delegate.')
  const deadline = Date.now() + 100000
  let snapshot
  do {
    await sleep(700)
    snapshot = await invoke('chat.snapshot', conversation.id)
  } while (snapshot.active && Date.now() < deadline)
  assert.ok(!snapshot.active, 'Tiny turn timed out')
  assert.ok(snapshot.messages.some(m => m.role === 'lead' && m.text.includes('HANUL_SESSION_OK')), 'Tiny turn missing from official history')
  const listed = await invoke('sessions.list', project.id)
  const db = new Database(join(process.env.APPDATA, 'han-ul', 'han-ul.db'), { readonly: true })
  const last = db.prepare('SELECT * FROM lead_sessions WHERE conversation_id=? ORDER BY seq DESC LIMIT 1').get(conversation.id)
  const known = new Set(db.prepare('SELECT session_id FROM lead_sessions').all().map(r => r.session_id)); db.close()
  assert.ok(listed.some(s => s.id === last.session_id))
  const reopened = await invoke('sessions.open', project.id, 'claude', last.account_id, last.session_id)
  assert.equal(reopened.id, conversation.id)
  const again = await invoke('chat.snapshot', reopened.id)
  assert.ok(again.messages.some(m => m.role === 'lead' && m.text.includes('HANUL_SESSION_OK')))
  console.log(JSON.stringify({ tinyHaikuTurnAndReopen: true, listedSessions: listed.length, sessionsOutsideHanul: listed.filter(s => !known.has(s.id)).length }))
  }
} finally {
  if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: ++sequence, method: 'Browser.close' })); ws.close() }
  if (child.exitCode === null) await Promise.race([new Promise(r => child.once('exit', r)), sleep(12000)])
  if (child.exitCode === null) await new Promise(r => spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).once('exit', r))
  if (child.exitCode === null) await Promise.race([new Promise(r => child.once('exit', r)), sleep(2000)])
  if (createdId) { const db = new Database(join(process.env.APPDATA, 'han-ul', 'han-ul.db')); db.pragma('foreign_keys = ON'); db.prepare('DELETE FROM conversations WHERE id=?').run(createdId); db.close() }
  console.log(JSON.stringify({ appStopped: child.exitCode !== null, testConversationRemoved: !!createdId }))
}
