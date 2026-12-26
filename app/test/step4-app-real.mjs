import { cleanEnv } from '../scripts/clean-env.mjs'
import { spawn } from 'node:child_process'
import { mkdirSync, openSync } from 'node:fs'
import { resolve, join } from 'node:path'
import Database from 'better-sqlite3'
import assert from 'node:assert/strict'
const appDir = resolve(import.meta.dirname, '..'), port = 9396
const dbFile = join(process.env.APPDATA, 'han-ul', 'han-ul.db')
const db = new Database(dbFile)
const keys = ['screenMode', 'window.startMode', 'project.last']
const saved = keys.map(key => [key, db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value])
const project = db.prepare('SELECT id FROM projects WHERE path=?').get(resolve(appDir, '..'))
assert.ok(project)
const put = (key, value) => value === undefined ? db.prepare('DELETE FROM settings WHERE key=?').run(key) : db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value)
put('screenMode', 'advanced'); put('window.startMode', 'advanced'); put('project.last', project.id)
mkdirSync(resolve(appDir, '../logs'), { recursive: true })
const fd = openSync(resolve(appDir, '../logs/server.log'), 'a')
const env = cleanEnv()
const child = spawn(process.execPath, ['scripts/dev.mjs', '--remoteDebuggingPort', String(port)], { cwd: appDir, env, windowsHide: true, stdio: ['ignore', fd, fd] })
let ws, seq = 0, openedConversation
const pending = new Map(), sleep = ms => new Promise(r => setTimeout(r, ms))
const evaluate = expression => new Promise((resolve, reject) => {
  const id = ++seq, timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout')) }, 45000)
  pending.set(id, result => { clearTimeout(timer); result.result?.exceptionDetails ? reject(new Error(JSON.stringify(result.result.exceptionDetails))) : resolve(result.result?.result?.value) })
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
})
const invoke = (channel, ...args) => evaluate(`window.api.invoke(${JSON.stringify(channel)}, ...${JSON.stringify(args)})`)
async function wait(expression, ms = 45000) { const end = Date.now() + ms; while (Date.now() < end) { if (await evaluate(expression)) return true; await sleep(250) } return false }
try {
  for (let i = 0; i < 180; i++) {
    if (child.exitCode !== null) throw new Error(`dev exited ${child.exitCode}`)
    try { const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.type === 'page'); if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r,j) => { ws.onopen = r; ws.onerror = j }); break } } catch {}
    await sleep(300)
  }
  assert.ok(ws)
  ws.onmessage = event => { const result = JSON.parse(event.data); const cb = pending.get(result.id); if (cb) { pending.delete(result.id); cb(result) } }
  assert.ok(await wait(`!!document.querySelector('.app.advanced .section-head')`))
  // This row chooses Claude as the list account without sending a prompt or changing settings.
  const marker = await invoke('conversations.create', project.id, 'step4 picker probe', 'claude', 'default')
  openedConversation = marker.id
  assert.ok(await wait(`[...document.querySelectorAll('.section-head button')].some(e => e.textContent === '지난 대화 이어 열기')`))
  await evaluate(`[...document.querySelectorAll('.section-head button')].find(e => e.textContent === '지난 대화 이어 열기').click()`)
  assert.ok(await wait(`!!document.querySelector('[aria-label="지난 대화 이어 열기"] .session-picker-row')`))
  const sessions = await invoke('sessions.list', project.id)
  const index = sessions.findIndex(s => s.id === process.argv[2])
  assert.ok(index >= 0, 'CLI-made haiku session listed')
  await evaluate(`document.querySelectorAll('.session-picker-row')[${index}].click()`)
  assert.ok(await wait(`!document.querySelector('[aria-label="지난 대화 이어 열기"]')`))
  console.log(JSON.stringify({ devSessionPickerResumedCliSession: true }))
  for (const provider of ['Claude', 'Codex']) {
    await evaluate(`window.step4Output = ''; window.step4Terminal = null; window.api.onTerminal(e => { if (e.data) { window.step4Terminal = e.terminalId; window.step4Output += e.data } }); document.querySelector('button[aria-label="설정"]').click()`)
    const text = `${provider} 설정 열기`
    assert.ok(await wait(`[...document.querySelectorAll('.settings-card button')].some(b => b.textContent === ${JSON.stringify(text)} && !b.disabled)`))
    await evaluate(`[...document.querySelectorAll('.settings-card button')].find(b => b.textContent === ${JSON.stringify(text)} && !b.disabled).click()`)
    assert.ok(await wait(`!!document.querySelector('.terminal-panel .xterm-host')`))
    await sleep(14000)
    const output = await evaluate(`window.step4Output.replace(/\\x1b\\[[0-?]*[ -/]*[@-~]/g, '').slice(-5000)`)
    console.log(JSON.stringify({ settingsProgram: provider, output }))
    const terminal = await evaluate(`window.step4Terminal`)
    if (terminal) await invoke('terminal.close', terminal)
    await sleep(1000)
  }
} catch (error) { console.log(JSON.stringify({ appRealError: String(error) })); process.exitCode = 1 }
finally {
  if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: ++seq, method: 'Browser.close' })); ws.close() }
  if (child.exitCode === null) await Promise.race([new Promise(r => child.once('exit', r)), sleep(15000)])
  if (child.exitCode === null) await new Promise(r => spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).once('exit', r))
  if (openedConversation) { db.pragma('foreign_keys = ON'); db.prepare('DELETE FROM conversations WHERE id=?').run(openedConversation) }
  for (const [key, value] of saved) put(key, value)
  db.close()
  console.log(JSON.stringify({ devAppStopped: child.exitCode !== null }))
}
