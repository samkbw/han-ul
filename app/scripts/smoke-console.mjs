import { cleanEnv } from './clean-env.mjs'
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'

const label = process.argv[2] ?? 'before'
const root = resolve(import.meta.dirname, '..')
const output = join(root, 'logs', `console-${label}-${Date.now()}`)
mkdirSync(join(root, 'logs'), { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const port = 9400 + Math.floor(Math.random() * 1000)
const monitor = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts/console-monitor.ps1'), '-OutputFile', `${output}.jsonl`, '-StopFile', `${output}.stop`], { windowsHide: true, stdio: ['ignore', openSync(`${output}-monitor.log`, 'a'), openSync(`${output}-monitor.log`, 'a')] })
let app, ws, lifetime, seq = 0
const pending = new Map(), scenarios = []
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
async function evaluate(expression) {
  let timer
  const result = await Promise.race([send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('RPC timed out')), 70000) })]).finally(() => clearTimeout(timer))
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
  return result.result.value
}
const invoke = (channel, ...args) => evaluate(`window.api.invoke(${JSON.stringify(channel)}, ...${JSON.stringify(args)})`)
async function scenario(name, run) {
  const start = new Date().toISOString()
  console.log(`START ${name}`)
  let detail
  try { detail = await run() } catch (error) { detail = { error: error.message } }
  await sleep(1500)
  scenarios.push({ name, start, end: new Date().toISOString(), detail })
  console.log(`DONE ${name} ${JSON.stringify(detail)}`)
}
try {
  for (let i = 0; i < 100 && !existsSync(`${output}.jsonl.ready`); i++) await sleep(100)
  if (!existsSync(`${output}.jsonl.ready`)) throw new Error('monitor not ready')
  const env = cleanEnv()
  lifetime = setTimeout(() => { if (app?.pid) spawn('taskkill', ['/pid', String(app.pid), '/T', '/F'], { windowsHide: true }) }, 270000); lifetime.unref()
  app = spawn(join(root, 'dist/win-unpacked/Han-ul.exe'), [`--remote-debugging-port=${port}`], { cwd: root, env, windowsHide: true, stdio: ['ignore', openSync(join(root, 'logs/server.log'), 'a'), openSync(join(root, 'logs/server.log'), 'a')] })
  app.on('error', error => console.error(error))
  for (let i = 0; i < 120; i++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      const page = pages.find(p => p.type === 'page')
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r,j) => { ws.onopen=r; ws.onerror=j }); break }
    } catch {}
    await sleep(250)
  }
  if (!ws) throw new Error('app connection failed')
  ws.onmessage = event => { const message = JSON.parse(event.data); const p = pending.get(message.id); if (p) { pending.delete(message.id); message.error ? p.reject(new Error(JSON.stringify(message.error))) : p.resolve(message.result) } }
  ws.onclose = () => { for (const p of pending.values()) p.reject(new Error('app connection closed')); pending.clear() }
  for (let i = 0; i < 100; i++) {
    if (await evaluate(`!![...document.querySelectorAll('button')].find(b => b.textContent.includes('계정과 설정'))`)) break
    await sleep(200)
  }
  await evaluate(`window.consoleTools = []; window.api.onChatEvent(message => { if (message.event?.t === 'tool') window.consoleTools.push(message.event) })`)
  await scenario('settings', async () => {
    await evaluate(`(() => { const button = [...document.querySelectorAll('button')].find(b => b.textContent.includes('설정') || b.title?.includes('설정')); if (!button) throw new Error('settings button missing'); button.click(); })()`)
    const accounts = await invoke('accounts.list')
    for (const provider of ['claude', 'codex']) assert.ok(accounts.some(a => a.login === 'ok' && a.account.provider === provider), `${provider} login status failed`)
    return await Promise.all(accounts.filter(a => a.login === 'ok').map(async a => ({ provider: a.account.provider, models: (await invoke('accounts.models', a.account.id)).length, usage: await invoke('accounts.usage', a.account.id).then(() => true, e => e.message) })))
  })
  const projects = await invoke('projects.list')
  if (!projects.length) throw new Error('no existing project; cannot create one without a dialog')
  for (const provider of ['claude', 'codex']) await scenario(provider, async () => {
    await evaluate('window.consoleTools = []')
    const models = await invoke('ai.models', provider)
    const model = provider === 'claude' ? 'haiku' : models.models.find(m => /mini/.test(m)) ?? 'default'
    const conversation = await invoke('conversations.create', projects[0].id, `Console verification ${label}`, provider, model)
    const prompt = provider === 'claude' ? 'Reply with just: ok. Do not use tools or delegate.' : 'Run exactly one shell command: Write-Output HAN_UL_CONSOLE_OK. Then reply with just its output. Do not edit files, use MCP, or delegate.'
    await invoke('chat.send', conversation.id, prompt)
    const deadline = Date.now() + 90000
    while (Date.now() < deadline) {
      const permission = await invoke('permission.current')
      if (permission) await invoke('permission.answer', permission.id, permission.kind === 'command' && permission.detail.includes('HAN_UL_CONSOLE_OK') ? 'allow' : 'deny')
      const snapshot = await invoke('chat.snapshot', conversation.id)
      if (!snapshot.active) {
        assert.ok(snapshot.messages.some(m => m.role === 'lead' && m.text.includes(provider === 'claude' ? 'ok' : 'HAN_UL_CONSOLE_OK')), `No ${provider} answer: ${JSON.stringify(snapshot.messages)}`)
        const tools = await evaluate('window.consoleTools')
        if (provider === 'codex') assert.ok(tools.some(t => t.name.includes('HAN_UL_CONSOLE_OK') && t.phase === 'end' && t.ok), 'shell command did not complete')
        return { model, tools, messages: snapshot.messages.map(m => ({ role: m.role, text: m.text })) }
      }
      await sleep(500)
    }
    await invoke('chat.cancel', conversation.id)
    throw new Error('turn timed out')
  })
} catch (e) { console.error(e); scenarios.push({ error: e.message }) }
finally {
  clearTimeout(lifetime)
  if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: ++seq, method: 'Browser.close' })); ws.close() }
  if (app && app.exitCode === null) await Promise.race([new Promise(r => app.once('exit',r)), sleep(12000)])
  if (app && app.exitCode === null) await new Promise(r => spawn('taskkill', ['/pid', String(app.pid), '/T', '/F'], { windowsHide: true }).once('exit',r))
  writeFileSync(`${output}.stop`, '')
  await new Promise(r => monitor.exitCode !== null ? r() : monitor.once('exit',r))
  const windows = existsSync(`${output}.jsonl`) ? readFileSync(`${output}.jsonl`, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse) : []
  const results = scenarios.map(s => ({ ...s, windows: windows.filter(w => w.time >= s.start && w.time <= s.end), directlyAttributed: windows.filter(w => w.time >= s.start && w.time <= s.end && w.chain.some(p => p.id === app?.pid)).length }))
  writeFileSync(`${output}-results.json`, JSON.stringify({ pid: app?.pid, results, windows }, null, 2))
  console.log(JSON.stringify({ output, scenarios: results.map(s => ({ name: s.name, count: s.windows.length, detail: s.detail })) }))
  process.exitCode = results.some(s => s.error || s.detail?.error) ? 1 : 0
}

