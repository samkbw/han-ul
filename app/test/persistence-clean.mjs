import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { listSessions, getSessionMessages } from '@anthropic-ai/claude-agent-sdk'
import { cleanEnv } from '../scripts/clean-env.mjs'

const appDir = resolve(import.meta.dirname, '..'), port = 9397
const logDir = join(appDir, 'test/logs'), dbPath = join(process.env.APPDATA, 'han-ul/han-ul.db')
mkdirSync(logDir, { recursive: true })
const appLog = join(logDir, 'persistence-app.log')
const previous = process.argv.includes('--resume') ? JSON.parse(readFileSync(join(logDir, 'persistence-results.json'), 'utf8')).records : []
if (!previous.length) writeFileSync(appLog, '')
const db = new Database(dbPath)
const keys = ['screenMode', 'window.startMode', 'lead.last', 'window.bounds.basic']
const saved = keys.map(key => [key, db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value])
const put = (key, value) => value === undefined ? db.prepare('DELETE FROM settings WHERE key=?').run(key) : db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const env = { ...cleanEnv(), ANTHROPIC_MODEL: 'haiku' }
assert.deepEqual(Object.keys(env).filter(key => /^(CLAUDECODE|CLAUDE_CODE_)/i.test(key)), [])
console.log(JSON.stringify({ cleanParentVariables: true }))
let child, ws, seq = 0
const pending = new Map(), records = []
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq, timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)) }, 90000)
  pending.set(id, result => { clearTimeout(timer); result.error ? reject(new Error(JSON.stringify(result.error))) : resolve(result) })
  ws.send(JSON.stringify({ id, method, params }))
})
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails))
  return r.result?.result?.value
}
const invoke = (channel, ...args) => evaluate(`window.api.invoke(${JSON.stringify(channel)}, ...${JSON.stringify(args)})`)
async function wait(expression, timeout = 60000) {
  const end = Date.now() + timeout
  do { if (await evaluate(expression)) return; await sleep(250) } while (Date.now() < end)
  throw new Error(`Condition timed out: ${expression}; screen=${await evaluate('document.body.innerText')}`)
}
async function click(selector, text) {
  const find = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => ${text === undefined ? 'true' : `e.textContent.trim() === ${JSON.stringify(text)}`} && !e.disabled)`
  await wait(`!!(${find})`); await evaluate(`(${find}).click()`)
}
async function launch(provider) {
  const active = execFileSync('powershell.exe', ['-NoProfile', '-Command', "Get-Process | Where-Object { $_.ProcessName -match '^(electron|han-ul|한울)$' } | Select-Object -ExpandProperty Id"], { encoding: 'utf8', windowsHide: true }).trim()
  assert.equal(active, '', `Another Han-ul/Electron is running: ${active}`)
  put('screenMode', 'basic'); put('window.startMode', 'basic'); put('lead.last', JSON.stringify({ provider }))
  child = spawn(join(appDir, 'node_modules/electron/dist/electron.exe'), ['.', `--remote-debugging-port=${port}`], { cwd: appDir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { appendFileSync(appLog, data); appendFileSync(join(logDir, 'server.log'), data) })
  const end = Date.now() + 60000
  while (Date.now() < end) {
    assert.equal(child.exitCode, null, `App exited ${child.exitCode}`)
    try {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.type === 'page')
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r,j) => { ws.onopen = r; ws.onerror = j })
        ws.onmessage = event => { const r = JSON.parse(event.data); const done = pending.get(r.id); if (done) { pending.delete(r.id); done(r) } }
        await wait(`!!document.querySelector('.app.basic .chat textarea')`)
        return
      }
    } catch (e) { if (ws?.readyState === WebSocket.OPEN) throw e }
    await sleep(250)
  }
  throw new Error('App did not open')
}
async function close() {
  if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: ++seq, method: 'Browser.close' })); ws.close() }
  if (child?.exitCode === null) await Promise.race([new Promise(r => child.once('exit', r)), sleep(15000)])
  if (child?.exitCode === null) await new Promise(r => spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).once('exit', r))
  if (child?.exitCode === null) await Promise.race([new Promise(r => child.once('exit', r)), sleep(3000)])
  assert.ok(!child || child.exitCode !== null, 'Started app did not stop')
  ws = undefined
}
async function openHistory(title) {
  await click('[aria-label="지난 대화"]')
  await click('.basic-history .conversation-row .project-name', title)
  await wait(`[...document.querySelectorAll('.chat-message')].some(e => e.textContent.includes('한 단어로 답해: 사과')) && [...document.querySelectorAll('.chat-message')].some(e => e.querySelector('.msg-who')?.textContent.includes('(리드)') && e.textContent.includes('사과'))`)
}
async function screenshot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(logDir, `persistence-${name}.png`), Buffer.from(r.result.data, 'base64'))
}
try {
  for (const provider of ['claude', 'codex']) {
    await launch(provider)
    const workspace = await invoke('basic.workspace')
    await wait(`document.querySelector('.chat-head .team-lead')?.textContent.includes(${JSON.stringify(provider === 'claude' ? 'Claude' : 'Codex')}) && !!document.querySelector('.connecting.ready')`, 120000)
    const models = await invoke('ai.models', 'codex')
    if (provider === 'claude') {
      console.log(JSON.stringify({ codexModels: models }))
      const info = models.info ?? []
      const cheap = info.find(m => /mini|affordable|cheapest/i.test(m.value + ' ' + m.displayName + ' ' + m.description)) ?? models.models.find(m => /mini/i.test(m))
      const model = typeof cheap === 'string' ? cheap : cheap?.value
      assert.ok(model, 'No low-cost description in official model list')
      env.HANUL_TEST_CODEX_MODEL = model
    }
    const existing = await invoke('conversations.list', workspace.projectId)
    const prior = new Set(existing.map(c => c.id))
    const resume = previous.find(r => r.provider === provider)
    const start = Date.now()
    let conversation, snapshot
    if (resume) {
      conversation = existing.find(c => c.id === resume.conversationId)
      assert.ok(conversation, 'Previously sent conversation missing')
      await openHistory(conversation.title)
      snapshot = await invoke('chat.snapshot', conversation.id)
    } else {
      await evaluate(`document.querySelector('.chat textarea').focus()`)
      await send('Input.insertText', { text: '한 단어로 답해: 사과' })
      await click('.chat button[type="submit"]')
      const end = Date.now() + 180000
      do {
        await sleep(400)
        conversation = (await invoke('conversations.list', workspace.projectId)).find(c => !prior.has(c.id))
        if (conversation) snapshot = await invoke('chat.snapshot', conversation.id)
        if (snapshot && !snapshot.active && snapshot.messages.some(m => m.role === 'lead' && m.text.includes('사과'))) break
      } while (Date.now() < end)
    }
    assert.ok(conversation && snapshot && !snapshot.active && snapshot.messages.some(m => m.role === 'lead' && m.text.includes('사과')), JSON.stringify(snapshot))
    const record = resume ? { ...resume } : { provider, conversationId: conversation.id, turnMs: Date.now() - start, model: snapshot.model, workspace: workspace.path }
    records.push(record)
    const title = `기록 유지 시험 ${provider} ${conversation.id.slice(0, 8)}`
    await invoke('conversations.rename', conversation.id, title)
    const lead = db.prepare('SELECT session_id FROM lead_sessions WHERE conversation_id=? ORDER BY seq DESC LIMIT 1').get(conversation.id)
    record.sessionId = lead.session_id
    const listStart = Date.now()
    const sessions = provider === 'claude' ? await listSessions({ dir: workspace.path }) : await invoke('sessions.list', workspace.projectId)
    assert.ok(sessions.some(s => (s.sessionId ?? s.id) === record.sessionId), 'New session missing from official list')
    if (provider === 'claude') {
      const messages = await getSessionMessages(record.sessionId, { dir: workspace.path })
      assert.ok(JSON.stringify(messages).includes('사과')); record.sdkMessageCount = messages.length
    }
    record.officialListMs = Date.now() - listStart; record.officialListed = true
    await screenshot(`${provider}-turn`)
    const switchStart = Date.now()
    await click('[aria-label="지난 대화"]'); await click('.basic-history button', '＋ 새 대화')
    await wait(`!document.querySelector('.chat-message') && document.body.innerText.includes('무엇을 도와 드릴까요')`)
    await openHistory(title)
    record.switchBackMs = Date.now() - switchStart; record.switchBackVisible = true
    await close()
    const restartStart = Date.now()
    await launch(provider); await openHistory(title)
    snapshot = await invoke('chat.snapshot', conversation.id)
    assert.ok(snapshot.messages.some(m => m.role === 'user' && m.text.includes('한 단어로 답해: 사과')))
    assert.ok(snapshot.messages.some(m => m.role === 'lead' && m.text.includes('사과')))
    record.restartReadMs = Date.now() - restartStart; record.restartVisible = true
    await screenshot(`${provider}-restart`)
    // A native Windows confirmation can remain outside CDP; leave that conversation identified.
    await click('[aria-label="지난 대화"]')
    await wait(`!!document.querySelector('.basic-history .conversation-row')`)
    await evaluate(`(() => { const row = [...document.querySelectorAll('.basic-history .conversation-row')].find(e => e.textContent.includes(${JSON.stringify(title)})); row.querySelector('.conversation-more').click() })()`)
    await click('.tree-menu button', '지우기')
    record.deleteRequested = true
    record.deleted = false
    await close()
    console.log(JSON.stringify(record))
  }
  assert.ok(!readFileSync(appLog, 'utf8').includes('Transcript saving is off'))
  console.log(JSON.stringify({ transcriptSavingOff: false, records }))
} catch (error) { console.error(error); process.exitCode = 1 }
finally {
  await close()
  for (const [key,value] of saved) put(key,value)
  for (const record of records) record.conversationStillPresent = !!db.prepare('SELECT 1 FROM conversations WHERE id=?').get(record.conversationId)
  db.close()
  writeFileSync(join(logDir, 'persistence-results.json'), JSON.stringify({ records, transcriptSavingOff: readFileSync(appLog, 'utf8').includes('Transcript saving is off'), appStopped: !child || child.exitCode !== null }, null, 2))
}
