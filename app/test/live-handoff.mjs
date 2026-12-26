// 실제 앱 시험(PLAN 2장): 요약 없는 리드 바꾸기·"보내는 중" 줄·빈 Codex 대화 → CLI → 채팅·지워진 계정의 대화 유지.
// npm run build 뒤에 node test/live-handoff.mjs --codex-model=<공식 목록의 가장 싼 모델>
// 한울이 떠 있으면 멈춘다. 시작한 프로세스만 끈다. Claude는 haiku, Codex 턴은 모두 4번(넘기기 1 + 질문 2 + 빈 대화 1).
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { cleanEnv } from '../scripts/clean-env.mjs'

const appDir = resolve(import.meta.dirname, '..'), port = 9399
const logDir = join(appDir, 'test/logs'), dbPath = join(process.env.HANUL_TEST_USER_DATA || join(process.env.APPDATA, 'han-ul'), 'han-ul.db')
mkdirSync(logDir, { recursive: true })
const appLog = join(logDir, 'live-handoff-app.log')
writeFileSync(appLog, '')
const db = new Database(dbPath)
const keys = ['screenMode', 'window.startMode', 'lead.last', 'window.bounds.basic']
const saved = keys.map(key => [key, db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value])
const put = (key, value) => value === undefined ? db.prepare('DELETE FROM settings WHERE key=?').run(key) : db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const t0 = Date.now()
const log = (...a) => console.log(`[${Date.now() - t0}ms]`, ...a)
const env = { ...cleanEnv(), ANTHROPIC_MODEL: 'haiku' }
const result = { codexTurns: 0 }
let child, ws, seq = 0
const pending = new Map()
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq, timer = setTimeout(() => { pending.delete(id); rej(new Error(`CDP timeout: ${method}`)) }, 200000)
  pending.set(id, r => { clearTimeout(timer); r.error ? rej(new Error(JSON.stringify(r.error))) : res(r) })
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
  do { if (await evaluate(expression).catch(() => false)) return; await sleep(250) } while (Date.now() < end)
  throw new Error(`Condition timed out: ${expression}; screen=${(await evaluate('document.body.innerText').catch(String))?.slice(0, 3000)}`)
}
async function click(selector, text) {
  const find = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => ${text === undefined ? 'true' : `e.textContent.trim() === ${JSON.stringify(text)}`} && !e.disabled)`
  await wait(`(() => { const e = ${find}; if (!e) return false; e.click(); return true })()`)
}
async function launch(provider) {
  const active = execFileSync('powershell.exe', ['-NoProfile', '-Command', "Get-Process | Where-Object { $_.ProcessName -match '^(electron|han-ul|한울)$' } | Select-Object -ExpandProperty Id"], { encoding: 'utf8', windowsHide: true }).trim()
  assert.equal(active, '', `Another Han-ul/Electron is running: ${active}`)
  put('screenMode', 'basic'); put('window.startMode', 'basic'); put('lead.last', JSON.stringify({ provider }))
  child = spawn(join(appDir, 'node_modules/electron/dist/electron.exe'), ['.', `--remote-debugging-port=${port}`], { cwd: appDir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { appendFileSync(appLog, data); appendFileSync(join(logDir, 'server.log'), data) })
  const end = Date.now() + 60000
  while (Date.now() < end) {
    assert.ok(running(), `App exited ${child.exitCode}`)
    try {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.type === 'page')
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
        ws.onmessage = event => { const r = JSON.parse(event.data); const done = pending.get(r.id); if (done) { pending.delete(r.id); done(r) } }
        await wait(`!!document.querySelector('.app.basic .chat textarea')`, 240000)
        log('launched', provider)
        return
      }
    } catch (e) { if (ws?.readyState === WebSocket.OPEN) throw e }
    await sleep(250)
  }
  throw new Error('App did not open')
}
const running = () => !!child && child.exitCode === null && child.signalCode === null
const exited = ms => running() ? Promise.race([new Promise(r => child.once('exit', r)), sleep(ms)]) : Promise.resolve()
async function close() {
  if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: ++seq, method: 'Browser.close' })); ws.close() }
  // 끝낼 때 AI 프로세스 정리를 기다리느라 십여 초 걸릴 수 있다
  await exited(30000)
  if (running()) await new Promise(r => spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).once('exit', r))
  await exited(5000)
  assert.ok(!running(), 'Started app did not stop')
  ws = undefined
}
const USERS = `[...document.querySelectorAll('.chat-body .chat-message.user .bubble')].map(e => e.textContent.trim())`
const startSampler = () => evaluate(`(() => { window.__samples = []; clearInterval(window.__sampler); window.__sampler = setInterval(() => window.__samples.push({ at: Date.now(), pending: document.querySelector('.pending-send-text')?.textContent ?? null, users: ${USERS} }), 50); return true })()`)
const stopSampler = () => evaluate(`(() => { clearInterval(window.__sampler); return window.__samples })()`)
const snapshot = id => invoke('chat.snapshot', id)
async function waitIdle(id, timeout = 200000) {
  const end = Date.now() + timeout
  let snap
  do { await sleep(400); snap = await snapshot(id) } while ((snap.active || snap.switching) && Date.now() < end)
  assert.ok(!snap.active && !snap.switching, `conversation ${id} did not finish`)
  return snap
}
/** 입력창으로 보내고 "보내는 중" 줄이 그 글로 보였다가 공식 사용자 메시지가 오면 사라지는지 본다 */
async function typeAndSend(prompt, findConversation) {
  await startSampler()
  for (let i = 0; i < 20; i++) {
    await wait(`!!document.querySelector('.chat textarea') && !document.querySelector('.chat textarea').disabled`)
    await evaluate(`document.querySelector('.chat textarea').focus()`)
    await send('Input.insertText', { text: prompt })
    if (await evaluate(`document.querySelector('.chat textarea').value`) === prompt) break
    await evaluate(`(() => { const t = document.querySelector('.chat textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await sleep(500)
  }
  await click('.chat button[type="submit"]')
  let id
  const end = Date.now() + 60000
  while (!id && Date.now() < end) { id = await findConversation(); if (!id) await sleep(300) }
  assert.ok(id, 'conversation not found')
  const snap = await waitIdle(id)
  const idleAt = Date.now()
  // 본체가 끝난 뒤 화면에 idle이 늦게 닿을 수 있어, 줄이 사라질 때까지(최대 20초) 더 본다
  await wait(`!document.querySelector('.pending-send-text')`, 20000).catch(() => undefined)
  await sleep(500)
  const samples = await stopSampler()
  const shown = samples.findIndex(s => s.pending === prompt)
  // 같은 글이 앞 실행에서 이미 대화에 있을 수 있어, 처음보다 개수가 늘어난 때를 되돌림으로 본다
  const count = s => s.users.filter(u => u === prompt).length
  const base = samples.length ? count(samples[0]) : 0
  const echoed = samples.findIndex(s => count(s) > base)
  const pendingAfterEcho = echoed < 0 ? -1 : samples.slice(echoed).filter(s => s.pending !== null).length
  const inHistoryBeforeEcho = samples.slice(0, Math.max(echoed, 0)).some(s => count(s) > base)
  const cleared = echoed < 0 ? -1 : samples.findIndex((s, i) => i >= echoed && s.pending === null)
  const line = { prompt, idleMs: idleAt - (samples[0]?.at ?? idleAt), clearedMs: cleared < 0 ? null : samples[cleared].at - samples[0].at, shownMs: shown < 0 ? null : samples[shown].at - samples[0].at, echoedMs: echoed < 0 ? null : samples[echoed].at - samples[0].at, pendingSamplesAfterEcho: pendingAfterEcho, endsEmpty: samples.at(-1)?.pending === null, inHistoryBeforeEcho }
  log('pending line', JSON.stringify(line))
  assert.ok(shown >= 0, `"보내는 중" line never showed ${prompt}`)
  assert.ok(echoed >= 0, `${prompt} never echoed`)
  assert.ok(line.endsEmpty, '"보내는 중" line must disappear')
  return { id, snap, line }
}
async function useCodexModel(model) {
  assert.ok(model, 'pass --codex-model=<model from the official list>')
  env.HANUL_TEST_CODEX_MODEL = model
  log('codex test model', model)
}
/** Electron 확인 창(제목 title)에서 두 번째 버튼(실행)을 누른다 */
function confirmDialog(title) {
  const script = `$w = New-Object -ComObject WScript.Shell; for ($i = 0; $i -lt 40; $i++) { if ($w.AppActivate('${title}')) { Start-Sleep -Milliseconds 400; $w.SendKeys('{TAB}'); Start-Sleep -Milliseconds 200; $w.SendKeys('{ENTER}'); 'pressed'; exit } Start-Sleep -Milliseconds 250 }; 'not found'`
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8', windowsHide: true }).trim()
}

try {
  const model = process.argv.find(a => a.startsWith('--codex-model='))?.split('=')[1]
  await useCodexModel(model)
  // 1) Claude로 새 대화(새 대화 화면 → 대화로 바뀌는 동안에도 "보내는 중" 줄 유지)
  await launch('claude')
  const workspace = await invoke('basic.workspace')
  let codexModels = await invoke('ai.models', 'codex')
  for (let i = 0; i < 120 && !codexModels.models.length; i++) { await sleep(500); codexModels = await invoke('ai.models', 'codex') }
  result.codexModels = codexModels
  assert.ok(codexModels.models.includes(model), `${model} is not in the official list`)
  await wait(`!!document.querySelector('.connecting.ready')`, 120000)
  // 앞 실행에서 Claude → Codex로 넘긴 대화를 이어 쓴다(Codex 턴 한도: --existing=<id>)
  const id = process.argv.find(a => a.startsWith('--existing='))?.split('=')[1]
  assert.ok(id, 'pass --existing=<conversation id switched from Claude to Codex>')
  result.handoffConversation = id
  result.pendingLine = []
  const change = db.prepare('SELECT from_session_id, to_session_id FROM lead_changes WHERE conversation_id=? ORDER BY created_at DESC LIMIT 1').get(id)
  const previous = db.prepare('SELECT provider, session_id, messages FROM lead_previous WHERE conversation_id=?').get(id)
  result.leadChange = change
  result.previousStored = { provider: previous?.provider, sessionId: previous?.session_id, texts: JSON.parse(previous?.messages ?? '[]').map(m => m.text) }
  assert.equal(previous.provider, 'claude')
  const title = db.prepare('SELECT title FROM conversations WHERE id=?').get(id).title
  await click('[aria-label="지난 대화"]')
  await click('.basic-history .conversation-row .project-name', title)
  await wait(`document.querySelector('.chat-divider')?.textContent.includes('Codex')`, 60000)
  // 새 리드가 직전 대화를 묻는 말에 답한다(Codex 턴)
  const ask = await typeAndSend('내가 바로 전에 한 단어로 답하라고 한 과일 이름만 한 단어로 답해', async () => id)
  result.codexTurns++
  result.pendingLine.push(ask.line)
  const answer = ask.snap.messages.filter(m => m.role === 'lead').at(-1)?.text ?? ''
  result.newLeadAnswer = answer
  assert.match(answer, /사과/, 'new lead must answer from the previous conversation')
  const third = ask
  const before = third.snap.messages.map(m => [m.role, m.kind, m.text])
  result.messagesBeforeRestart = before
  const divider = before.findIndex(m => m[1] === 'lead_change')
  assert.ok(divider > 0 && before.slice(0, divider).some(m => m[2] === '한 단어로만 답해: 사과'), '직전 대화가 구분선 위에 보여야 한다')
  // 4) 다시 띄워도 같은 화면
  await close()
  await launch('codex')
  await wait(`(async () => { const s = await window.api.invoke('chat.snapshot', ${JSON.stringify(id)}); return s.messages.length >= ${before.length} })()`, 60000)
  const after = (await snapshot(id)).messages.map(m => [m.role, m.kind, m.text])
  result.restartSame = JSON.stringify(after) === JSON.stringify(before)
  assert.deepEqual(after, before, 'restart must show the same conversation')
  log('handoff + restart ok')
  // 5) 빈 Codex 대화 → 화면에서 열기(미리 띄우기) → CLI → 채팅 → 보내기(Codex 턴 4)
  // CLI 전환 버튼은 고급 화면에만 있다. 고급 화면은 마지막 프로젝트를 여니 그 프로젝트에 빈 대화를 만들고 왼쪽 목록에서 고른다
  const advancedProject = db.prepare("SELECT p.id FROM settings s JOIN projects p ON p.id = s.value WHERE s.key = 'project.last' AND p.removed_at IS NULL AND p.hidden = 0").get()?.id
  assert.ok(advancedProject, 'advanced mode needs a last project (project.last)')
  const empty = await invoke('conversations.create', advancedProject, `빈 Codex 시험 ${Date.now() % 100000}`, 'codex', 'default')
  result.emptyConversation = empty.id
  await click('.app-header button', '크게')
  await wait(`!!document.querySelector('.app.advanced .sidebar')`)
  await click('.sidebar .conversation-row .project-name', empty.title)
  await wait(`document.querySelector('.chat-title')?.textContent === ${JSON.stringify(empty.title)} && !document.querySelector('.chat-message')`)
  const opened = await snapshot(empty.id)
  result.emptyHeader = { title: await evaluate(`document.querySelector('.chat-title')?.textContent`), provider: opened.account?.provider, messages: opened.messages.length }
  assert.equal(opened.account?.provider, 'codex', 'empty conversation lead must be Codex')
  assert.equal(opened.messages.length, 0, 'conversation must be empty')
  const warmEnd = Date.now() + 60000
  let emptyThread
  while (!emptyThread && Date.now() < warmEnd) { emptyThread = db.prepare('SELECT session_id FROM lead_sessions WHERE conversation_id=? ORDER BY seq DESC LIMIT 1').get(empty.id)?.session_id; if (!emptyThread) await sleep(300) }
  result.emptyWarmThread = emptyThread ?? null
  assert.ok(emptyThread, 'opening a conversation must warm the lead (thread id saved)')
  await click('.chat-header-menu > button', '⋯')
  await click('.cli-toggle', '⇄ CLI로 전환')
  await click('.cli-choice-options button', '지금 대화 이어서 열기')
  await wait(`!!document.querySelector('.cli-view')`, 60000)
  await sleep(8000)
  result.cliInfo = await evaluate(`document.querySelector('.cli-info')?.textContent ?? ''`)
  await click('.chat-header-menu > button', '⋯')
  await click('.cli-toggle', '⇄ 한울 채팅으로 전환')
  await wait(`!!document.querySelector('.cli-stop-choice')`, 20000)
  result.cliCloseText = await evaluate(`document.querySelector('.cli-stop-choice')?.innerText ?? ''`)
  await click('.cli-stop-choice button', '지금 끄기')
  await wait(`!document.querySelector('.cli-view')`, 30000)
  assert.equal(await evaluate(`document.querySelector('.chat-title')?.textContent`), empty.title, 'chat must return to the empty conversation')
  const back = await typeAndSend('한 단어로만 답해: 배', async () => empty.id)
  result.codexTurns++
  result.pendingLine.push(back.line)
  result.emptyAfterCli = back.snap.messages.map(m => [m.role, m.text])
  result.emptyThreadAfter = db.prepare('SELECT session_id FROM lead_sessions WHERE conversation_id=? ORDER BY seq DESC LIMIT 1').get(empty.id)?.session_id
  assert.ok(back.snap.messages.some(m => m.role === 'user' && m.text === '한 단어로만 답해: 배'), 'official echo must be in the conversation')
  assert.ok(back.snap.messages.some(m => m.role === 'lead' && m.text.trim()), 'chat must still answer after CLI')
  log('empty codex → cli → chat ok')
  // 6) 지워진 계정의 대화는 남는다(시험 계정: 앱 폴더에만 만들고 로그인하지 않는다)
  const extra = await invoke('accounts.add', 'codex', `삭제 시험 ${Date.now() % 100000}`)
  assert.ok(extra.home && !extra.home.toLowerCase().endsWith('\\.codex'), `test account must live in the app folder: ${extra.home}`)
  const orphan = `orphan-${Date.now()}`
  db.prepare("INSERT INTO conversations (id, project_id, title, lead_account_id, lead_model, created_at, updated_at) VALUES (?, ?, ?, ?, 'default', ?, ?)").run(orphan, workspace.projectId, '지워진 계정 시험', extra.id, Date.now(), Date.now())
  db.prepare("INSERT INTO lead_sessions (conversation_id, seq, account_id, provider, session_id, created_at) VALUES (?, 1, ?, 'codex', 'never-read-thread', ?)").run(orphan, extra.id, Date.now())
  const removing = invoke('accounts.remove', extra.id)
  result.removeDialog = confirmDialog('계정 지우기')
  result.removed = await removing
  await invoke('conversations.list', workspace.projectId)
  await sleep(1500)
  const kept = db.prepare('SELECT lead_account_id FROM conversations WHERE id=?').get(orphan)
  result.orphan = { id: orphan, kept: !!kept, leadAccount: kept?.lead_account_id ?? 'missing', sessions: db.prepare('SELECT count(*) n FROM lead_sessions WHERE conversation_id=?').get(orphan).n, listed: (await invoke('conversations.list', workspace.projectId)).some(c => c.id === orphan), homeRemoved: !existsSync(extra.home) }
  assert.equal(result.removed, true, 'account delete must be confirmed')
  assert.ok(result.orphan.kept && result.orphan.listed && result.orphan.sessions === 1, 'orphan conversation must stay')
  db.prepare('DELETE FROM conversations WHERE id=?').run(orphan)
  log('account delete ok')
  await close()
  console.log(JSON.stringify({ ok: true, result }))
} catch (error) { console.error(error); process.exitCode = 1 }
finally {
  await close().catch(e => console.error(e))
  for (const [key, value] of saved) put(key, value)
  db.close()
  writeFileSync(join(logDir, 'live-handoff-results.json'), JSON.stringify({ result, appStopped: !running(), elapsedMs: Date.now() - t0 }, null, 2))
}
