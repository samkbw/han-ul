// 실제 앱 시험: 대화창은 통로(PLAN). 보낸 글이 화면에 두 번 보이거나 사라지는 순간이 없는지 100ms마다 화면을 읽는다.
// npm run build 뒤에 node test/live-passthrough.mjs (한울이 떠 있으면 멈춘다. 시작한 프로세스만 끈다)
// Claude는 haiku(ANTHROPIC_MODEL), Codex는 공식 목록의 가장 싼 모델을 시험용 래퍼(-c model=)로 쓴다(사용자 설정을 쓰지 않음)
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import { cleanEnv } from '../scripts/clean-env.mjs'

const appDir = resolve(import.meta.dirname, '..'), port = 9398
const logDir = join(appDir, 'test/logs'), dbPath = join(process.env.APPDATA, 'han-ul/han-ul.db')
mkdirSync(logDir, { recursive: true })
const appLog = join(logDir, 'live-passthrough-app.log')
writeFileSync(appLog, '')
const db = new Database(dbPath)
const keys = ['screenMode', 'window.startMode', 'lead.last', 'window.bounds.basic']
const saved = keys.map(key => [key, db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value])
const put = (key, value) => value === undefined ? db.prepare('DELETE FROM settings WHERE key=?').run(key) : db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const t0 = Date.now()
const log = (...a) => console.log(`[${Date.now() - t0}ms]`, ...a)
const env = { ...cleanEnv(), ANTHROPIC_MODEL: 'haiku' }
const TURNS = { claude: 2, codex: 3 }
let child, ws, seq = 0
const pending = new Map(), records = []
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq, timer = setTimeout(() => { pending.delete(id); rej(new Error(`CDP timeout: ${method}`)) }, 90000)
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
  throw new Error(`Condition timed out: ${expression}; screen=${await evaluate('document.body.innerText').catch(String)}`)
}
async function click(selector, text) {
  const find = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => ${text === undefined ? 'true' : `e.textContent.trim() === ${JSON.stringify(text)}`} && !e.disabled)`
  // 찾기와 누르기를 한 번에(사이에 화면이 바뀌어도 실패하지 않게)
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
    assert.equal(child.exitCode, null, `App exited ${child.exitCode}`)
    try {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(p => p.type === 'page')
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
        ws.onmessage = event => { const r = JSON.parse(event.data); const done = pending.get(r.id); if (done) { pending.delete(r.id); done(r) } }
        await wait(`!!document.querySelector('.app.basic .chat textarea')`)
        log('launched', provider)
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
// 화면의 사용자 말풍선 글 목록
const USERS = `[...document.querySelectorAll('.chat-body .chat-message.user .bubble')].map(e => e.textContent.trim())`
const startSampler = () => evaluate(`(() => { window.__samples = []; clearInterval(window.__sampler); window.__sampler = setInterval(() => window.__samples.push({ at: Date.now(), users: ${USERS} }), 100); return true })()`)
const stopSampler = () => evaluate(`(() => { clearInterval(window.__sampler); return window.__samples })()`)
const count = (users, text) => users.filter(u => u === text).length
async function openHistory(title, prompts) {
  await click('[aria-label="지난 대화"]')
  await click('.basic-history .conversation-row .project-name', title)
  await wait(`(${JSON.stringify(prompts)}).every(p => (${USERS}).filter(u => u === p).length === 1)`, 60000)
}
try {
  const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1]
  const only = arg('only')
  // --codex-model=값: 공식 목록에서 고른 모델을 시험에 쓴다(사용자 설정을 쓰지 않는 래퍼로 넘김)
  if (only === 'codex') await useCodexModel(arg('codex-model'))
  for (const provider of only ? [only] : ['claude', 'codex']) {
    await launch(provider)
    const workspace = await invoke('basic.workspace')
    await wait(`document.querySelector('.chat-head .team-lead')?.textContent.includes(${JSON.stringify(provider === 'claude' ? 'Claude' : 'Codex')}) && !!document.querySelector('.connecting.ready')`, 120000)
    const prior = new Set((await invoke('conversations.list', workspace.projectId)).map(c => c.id))
    const record = { provider, prompts: [], turns: [] }
    records.push(record)
    let conversation
    for (let i = 1; i <= TURNS[provider]; i++) {
      const prompt = `한 단어로만 답해: 과일${i}`
      record.prompts.push(prompt)
      await startSampler()
      const sentAt = Date.now()
      await evaluate(`document.querySelector('.chat textarea').focus()`)
      await send('Input.insertText', { text: prompt })
      await click('.chat button[type="submit"]')
      let snapshot
      const end = Date.now() + 180000
      do {
        await sleep(300)
        conversation ??= (await invoke('conversations.list', workspace.projectId)).find(c => !prior.has(c.id))
        if (conversation) snapshot = await invoke('chat.snapshot', conversation.id)
        if (snapshot && !snapshot.active && snapshot.messages.filter(m => m.role === 'lead').length >= i) break
      } while (Date.now() < end)
      assert.ok(snapshot && !snapshot.active, `turn ${i} did not end: ${JSON.stringify(snapshot)?.slice(0, 2000)}`)
      const endedAt = Date.now()
      await sleep(3000)
      const samples = await stopSampler()
      // 처음 보인 뒤로는 모든 순간 정확히 한 번, 그 전의 순간도 두 번 이상은 없음
      const first = samples.findIndex(s => count(s.users, prompt) > 0)
      const twice = samples.filter(s => s.users.some(u => count(s.users, u) > 1))
      const vanished = first < 0 ? samples.length : samples.slice(first).filter(s => count(s.users, prompt) !== 1).length
      const earlier = record.prompts.slice(0, -1).filter(p => samples.some(s => count(s.users, p) !== 1))
      const turn = { prompt, samples: samples.length, firstSeenMs: first < 0 ? null : samples[first].at - sentAt, turnMs: endedAt - sentAt, duplicateSamples: twice.length, missingAfterShown: vanished, earlierPromptsNotExactlyOnce: earlier, model: snapshot.model }
      record.turns.push(turn)
      log(provider, JSON.stringify(turn))
      assert.ok(first >= 0, `${prompt} never shown`)
      assert.equal(twice.length, 0, `duplicate user message: ${JSON.stringify(twice[0])}`)
      assert.equal(vanished, 0, `${prompt} disappeared after shown`)
      assert.deepEqual(earlier, [], 'earlier turns must stay visible once')
    }
    record.conversationId = conversation.id
    const lead = db.prepare('SELECT session_id FROM lead_sessions WHERE conversation_id=? ORDER BY seq DESC LIMIT 1').get(conversation.id)
    record.sessionId = lead?.session_id
    const title = `통로 시험 ${provider} ${conversation.id.slice(0, 8)}`
    await invoke('conversations.rename', conversation.id, title)
    // 다른 대화로 갔다가 돌아오기
    await click('[aria-label="지난 대화"]'); await click('.basic-history button', '＋ 새 대화')
    await wait(`!document.querySelector('.chat-message')`)
    await openHistory(title, record.prompts)
    record.switchBackAllTurnsOnce = true
    log(provider, 'switch back ok')
    await close()
    await launch(provider); await openHistory(title, record.prompts)
    record.restartAllTurnsOnce = true
    const snap = await invoke('chat.snapshot', conversation.id)
    record.leadReplies = snap.messages.filter(m => m.role === 'lead').length
    assert.equal(record.leadReplies, TURNS[provider])
    log(provider, 'restart ok', JSON.stringify(record))
    await close()
    if (provider === 'claude' && !only) await useCodexModel(arg('codex-model'))
  }
  console.log(JSON.stringify({ ok: true, records }))
} catch (error) { console.error(error); process.exitCode = 1 }
finally {
  await close().catch(e => console.error(e))
  for (const [key, value] of saved) put(key, value)
  db.close()
  writeFileSync(join(logDir, 'live-passthrough-results.json'), JSON.stringify({ records, appStopped: !child || child.exitCode !== null, elapsedMs: Date.now() - t0 }, null, 2))
}
async function useCodexModel(model) {
  assert.ok(model, 'pass --codex-model=<model from the official list>')
  env.HANUL_TEST_CODEX_MODEL = model
  log('codex test model', model)
}
