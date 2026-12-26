import { cleanEnv } from '../scripts/clean-env.mjs'
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import Database from 'better-sqlite3'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const testDir = join(appDir, 'test')
mkdirSync(join(testDir, 'logs'), { recursive: true })
const log = createWriteStream(join(testDir, 'logs', 'server.log'))
const env = cleanEnv()
const start = Date.now()
const packaged = process.env.HANUL_TEST_EXECUTABLE
const child = spawn(packaged ?? join(appDir, 'node_modules/electron/dist/electron.exe'), [...(packaged ? [] : [appDir]), '--remote-debugging-port=9345'], { cwd: testDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
const result = {}
const chatStart = process.argv.includes('--chat-start')
const chat = process.argv.includes('--chat') || chatStart
const chatIds = []
const dbFile = join(process.env.APPDATA, 'han-ul', 'han-ul.db')
let savedLead
if (chat) {
  const db = new Database(dbFile)
  savedLead = db.prepare('SELECT value FROM settings WHERE key=?').get('lead.last')?.value
  db.close()
}
let output = ''
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
  log.write(chunk)
  output += chunk
  for (const line of String(chunk).split('\n')) {
    const stamp = Date.parse(line.slice(0, 24))
    if (line.includes('[app] window shown')) result.windowShownMs = stamp - start
    const lag = line.match(/main-loop max lag=(\d+)ms/)
    if (lag) result.maxMainLoopLagMs = Math.max(result.maxMainLoopLagMs ?? 0, Number(lag[1]))
    if (line.includes('[spawn-thread] ready')) result.threadsStarted = (result.threadsStarted ?? 0) + 1
    if (line.includes('single-instance lock not acquired')) result.lockNotAcquired = true
    for (const provider of ['claude', 'codex']) if (line.includes(`[startup] ${provider} check done`)) result[provider + 'KnownMs'] = stamp - start
  }
})
let ws
let seq = 0
const pending = new Map()
const send = (method, params = {}) => new Promise(resolve => {
  const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }))
})
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails))
  return r.result?.result?.value
}
try {
  for (let i = 0; i < 200; i++) {
    try {
      const pages = await (await fetch('http://127.0.0.1:9345/json')).json()
      const page = pages.find(p => p.type === 'page')
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl)
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
        ws.onmessage = event => { const data = JSON.parse(event.data); if (data.id) { pending.get(data.id)?.(data); pending.delete(data.id) } }
        break
      }
    } catch {}
    await delay(50)
  }
  if (!ws) throw new Error('No development window')
  for (let i = 0; i < 600; i++) {
    const input = await evaluate(`(() => { const input = document.querySelector('.composer textarea'); const mark = performance.getEntriesByName('hanul.input-ready')[0]; return { enabled: !!input && !input.disabled, at: mark ? performance.timeOrigin + mark.startTime : null, checkingLabels: [...document.querySelectorAll('select, .team-lead')].map(e => e.textContent).filter(t => t.includes('확인 중…')).length } })()`)
    if (input?.at && !result.inputUsableMs) { result.inputUsableMs = Math.round(input.at - start); result.inputEnabled = input.enabled; result.checkingLabels = input.checkingLabels }
    if (result.claudeKnownMs && result.codexKnownMs && result.inputUsableMs) break
    await delay(50)
  }
  result.finalStatuses = await evaluate(`window.api.invoke('ai.status').then(s => s.map(({ provider, checking, installed, login }) => ({ provider, checking, installed, login })))`)
  result.noCliBeforeWindow = output.search(/\[adapter\] (claude|codex) start pid=/) > output.indexOf('[app] window shown')
  result.checkSpawns = Object.fromEntries(['claude', 'codex'].map(provider => {
    const start = output.indexOf(`[startup] ${provider} check start`)
    const end = output.indexOf(`[startup] ${provider} check done`)
    return [provider, [...output.slice(start, end).matchAll(new RegExp(`\\[adapter\\] ${provider} start pid=`, 'g'))].length]
  }))
  if (chat) {
    result.chatTurns = []
    const workspace = await evaluate(`window.api.invoke('basic.workspace')`)
    for (const provider of ['claude', 'codex']) {
      const models = !chatStart && provider === 'claude' ? await evaluate(`window.api.invoke('ai.models', 'claude')`) : null
      const model = !chatStart && provider === 'claude' ? models.models.find(model => /haiku/i.test(model)) : 'default'
      if (!model) throw new Error('No Haiku model is available')
      let draftId
      if (chatStart) {
        const draft = await evaluate(`window.api.invoke('draft.prestart', ${JSON.stringify(workspace.projectId)}, ${JSON.stringify(provider)}, 'default')`)
        draftId = draft.draftId
        for (let i = 0; i < 1800; i++) {
          if (output.includes(`prestart ${draft.draftId} ready`)) break
          if (i === 1799) throw new Error(`${provider} prestart timed out`)
          await delay(50)
        }
      }
      const conversation = await evaluate(`window.api.invoke('conversations.create', ${JSON.stringify(workspace.projectId)}, 'spawn host verification', ${JSON.stringify(provider)}, ${JSON.stringify(model)}, ${JSON.stringify(draftId)})`)
      chatIds.push(conversation.id)
      if (chatStart) {
        await evaluate(`window.api.invoke('chat.send', ${JSON.stringify(conversation.id)}, '연결 확인')`)
        const marker = `${provider} lead ${conversation.id} process-ready`
        for (let i = 0; i < 600 && !output.includes(marker); i++) await delay(50)
        const ready = output.includes(marker)
        await evaluate(`window.api.invoke('chat.cancel', ${JSON.stringify(conversation.id)})`)
        result.chatTurns.push({ provider, model, processReady: ready, cancelled: true })
        if (!ready) process.exitCode = 1
        continue
      }
      const response = await evaluate(`new Promise(async (resolve, reject) => {
        const id = ${JSON.stringify(conversation.id)};
        let text = ''; let done = false; const errors = [];
        const timer = setTimeout(() => { off(); reject(new Error('Chat timed out')) }, 180000);
        const off = window.api.onChatEvent(message => {
          if (message.conversationId !== id) return;
          const event = message.event;
          if (event.t === 'text') text += event.delta;
          if (event.t === 'done') { text = event.text; done = true; }
          if (event.t === 'error') errors.push(event.message);
          if (event.t === 'idle') { clearTimeout(timer); off(); resolve({ text, errors, status: done && !errors.length ? 'done' : 'error' }); }
        });
        try { await window.api.invoke('chat.send', id, '한 단어로 답해: 사과') }
        catch (error) { clearTimeout(timer); off(); reject(error) }
      })`)
      result.chatTurns.push({ provider, model, ...response })
      console.log(`${provider} chat: ${JSON.stringify(response)}`)
      if (response.errors?.length || !response.text?.includes('사과') || response.status !== 'done') process.exitCode = 1
    }
  }
  result.spawnTimeline = output.split('\n').filter(line => /\[adapter\].*(spawn start|start pid=)|\[spawn-thread\] ready/.test(line))
  result.lagLogs = output.split('\n').filter(line => line.includes('main-loop max lag='))
  console.log(JSON.stringify(result, null, 2))
  writeFileSync(join(testDir, 'logs', 'startup-measure.json'), JSON.stringify(result, null, 2))
  if (!result.windowShownMs || !result.inputUsableMs || !result.claudeKnownMs || !result.codexKnownMs || !result.inputEnabled || !result.noCliBeforeWindow) process.exitCode = 1
} finally {
  if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: ++seq, method: 'Runtime.evaluate', params: { expression: 'window.close()' } })); ws.close() }
  if (child.exitCode === null) await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(10000)])
  if (child.exitCode === null) await new Promise(resolve => { const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); killer.once('exit', resolve) })
  log.end()
  const pids = [...output.matchAll(/\[adapter\] \w+ start pid=(\d+)/g)].map(match => Number(match[1]))
  result.remainingChildPids = pids.filter(pid => { try { process.kill(pid, 0); return true } catch { return false } })
  writeFileSync(join(testDir, 'logs', 'startup-measure.json'), JSON.stringify(result, null, 2))
  if (result.lockNotAcquired) console.log('ERROR: single-instance lock not acquired - another Han-ul (installed or dev) is running; close it and retry')
  console.log(`cleanup: threadsStarted=${result.threadsStarted ?? 0} remainingChildPids=${JSON.stringify(result.remainingChildPids)}`)
  if (result.lockNotAcquired || result.remainingChildPids.length) process.exitCode = 1
  if (chat) {
    const db = new Database(dbFile)
    db.pragma('foreign_keys = ON')
    for (const id of chatIds) db.prepare('DELETE FROM conversations WHERE id=?').run(id)
    if (savedLead === undefined) db.prepare('DELETE FROM settings WHERE key=?').run('lead.last')
    else db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('lead.last', savedLead)
    db.close()
  }
}
