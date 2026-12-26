import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, copyFileSync, existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { openDb } from '../src/main/store/db.ts'
import { cleanEnv } from '../scripts/clean-env.mjs'

const appDir = resolve(import.meta.dirname, '..')
const root = mkdtempSync(join(appDir, '.tmp-test/live-continuation-'))
const home = join(root, 'home'), appData = join(root, 'appdata'), cwd = join(root, 'project')
for (const p of [home, appData, cwd, join(appDir, 'logs')]) mkdirSync(p, { recursive: true })
for (const [provider, files] of [['claude', ['.credentials.json']], ['codex', ['auth.json', 'config.toml']]]) {
  mkdirSync(join(home, `.${provider}`), { recursive: true })
  for (const file of files) if (existsSync(join(homedir(), `.${provider}`, file))) copyFileSync(join(homedir(), `.${provider}`, file), join(home, `.${provider}`, file))
}
writeFileSync(join(home, '.claude/settings.json'), JSON.stringify({ model: 'haiku' }))
const dbFile = join(appData, 'han-ul/han-ul.db'), db = openDb(dbFile)
const put = (key, value) => db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key, value)
put('screenMode', 'advanced'); put('window.startMode', 'advanced'); put('lead.last', JSON.stringify({ provider: 'claude' }))
db.prepare('INSERT INTO projects(id,name,path,created_at,last_opened_at) VALUES(?,?,?,?,?)').run('live-project', 'Live continuation', cwd, Date.now(), Date.now())
put('project.last', 'live-project')
db.prepare("UPDATE rules SET asked=1,merge_choice='skip' WHERE id=1").run()
const bootstrap = join(root, 'bootstrap.cjs')
writeFileSync(bootstrap, `require('node:os').homedir = () => process.env.HANUL_TEST_HOME; const e = require('electron'); if (e.app) { e.app.setPath('appData', process.env.HANUL_TEST_APPDATA); require(${JSON.stringify(join(appDir, 'out/main/index.js'))}); }`)
const env = { ...cleanEnv(), USERPROFILE: home, APPDATA: appData, ANTHROPIC_MODEL: 'haiku', HANUL_TEST_HOME: home, HANUL_TEST_APPDATA: appData }
const port = 9397, results = { root, conversations: [], checks: [], codexTurns: 0 }
const check = (name, value) => { assert.ok(value, name); results.checks.push(name); console.log('PASS', name) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
let child, ws, seq = 0
const pending = new Map()
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq, timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' timed out')) }, 90000)
  pending.set(id, r => { clearTimeout(timer); r.error ? reject(new Error(JSON.stringify(r.error))) : resolve(r.result) })
  ws.send(JSON.stringify({ id, method, params }))
})
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails))
  return r.result?.value
}
const invoke = (channel, ...args) => evaluate(`window.api.invoke(${JSON.stringify(channel)}, ...${JSON.stringify(args)})`)
async function wait(fn, timeout = 120000) {
  const until = Date.now() + timeout
  while (Date.now() < until) { const value = await fn(); if (value) return value; await sleep(300) }
  throw new Error('Timed out: ' + fn.toString() + '; screen=' + await evaluate('document.body.innerText'))
}
async function launch() {
  const active = execFileSync('powershell.exe', ['-NoProfile', '-Command', "Get-Process | Where-Object { $_.ProcessName -match '^(electron|han-ul|한울)$' } | Select-Object -ExpandProperty Id"], { encoding: 'utf8', windowsHide: true }).trim()
  assert.equal(active, '', 'Another app is running')
  child = spawn(join(appDir, 'node_modules/electron/dist/electron.exe'), [bootstrap, `--remote-debugging-port=${port}`], { cwd: appDir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => appendFileSync(join(appDir, 'logs/server.log'), data))
  await wait(async () => {
    assert.equal(child.exitCode, null, 'App exited')
    const pages = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json()).catch(() => [])
    const page = pages.find(p => p.type === 'page')
    if (!page) return false
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    ws.onmessage = e => { const r = JSON.parse(e.data), callback = pending.get(r.id); if (callback) { pending.delete(r.id); callback(r) } }
    return true
  }, 60000)
  await wait(() => evaluate("!!document.querySelector('.chat textarea')"))
  await invoke('ai.startChecks')
  await wait(async () => (await invoke('ai.status')).every(s => !s.checking))
  const statuses = await invoke('ai.status')
  console.log('Startup status', statuses.map(s => ({provider:s.provider,login:s.login,installed:s.installed})))
  check('both isolated accounts logged in', statuses.every(s => s.login === 'ok'))
}
async function close() {
  if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: ++seq, method: 'Browser.close' })); ws.close() }
  if (child?.exitCode === null) await Promise.race([new Promise(r => child.once('exit', r)), sleep(15000)])
  if (child?.exitCode === null) await new Promise(r => spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).once('exit', r))
  if (child?.exitCode === null) await new Promise(r => child.once('exit', r))
  ws = undefined
}
async function select(id) {
  await evaluate(`(() => { const rows = [...document.querySelectorAll('.conversation-row')]; const e = rows.find(e => e.textContent.includes(${JSON.stringify(db.prepare('SELECT title FROM conversations WHERE id=?').get(id).title)})); if(e)e.click(); })()`)
  await wait(() => evaluate(`!!document.querySelector('.conversation-row.active')`))
}
async function turn(id, text, codex = false) {
  if (codex) { results.codexTurns++; assert.ok(results.codexTurns <= 4) }
  await wait(() => evaluate("!!document.querySelector('.chat textarea:not(:disabled)')"))
  await evaluate("document.querySelector('.chat textarea').focus()")
  await send('Input.insertText', { text })
  await wait(() => evaluate("!!document.querySelector('.chat button[type=submit]:not(:disabled)')"))
  await evaluate("document.querySelector('.chat button[type=submit]').click()")
  await wait(() => evaluate("!!document.querySelector('.pending-send')"), 10000)
  check('sending indicator above composer', await evaluate("!!document.querySelector('.pending-send') && !document.querySelector('.chat-body .pending-send')"))
  await wait(async () => !(await invoke('chat.snapshot', id)).active)
  const snap = await invoke('chat.snapshot', id)
  check('sending indicator cleared on official echo', await evaluate("!document.querySelector('.pending-send')"))
  check('official user echo exists', snap.messages.some(m => m.role === 'user' && m.text === text))
  assert.ok(!snap.messages.some(m => m.role === 'system' && /error|failed|로그인/i.test(m.text)), JSON.stringify(snap.messages))
  return snap
}
try {
  await launch()
  const models = await invoke('ai.models', 'codex')
  console.log('Official Codex models', models.models)
  const model = models.models.find(m => /mini|luna/.test(m))
  assert.ok(model, 'Cheapest model must be available in official catalog')
  const configFile = join(home, '.codex/config.toml')
  const config = existsSync(configFile) ? readFileSync(configFile, 'utf8') : ''
  writeFileSync(configFile, config.match(/^model\s*=/m) ? config.replace(/^model\s*=.*$/m, `model = ${JSON.stringify(model)}`) : `model = ${JSON.stringify(model)}\n${config}`)
  const c = await invoke('conversations.create', 'live-project', 'Lead switch live', 'claude', 'default')
  results.conversations.push(c.id)
  await evaluate('location.reload()')
  await wait(() => evaluate("document.body.innerText.includes('Lead switch live')"))
  await select(c.id)
  await turn(c.id, 'Remember the codeword ORCHID73. Reply only OK.')
  await invoke('chat.switchLead', c.id, 'codex', 'default'); results.codexTurns++
  await wait(async () => !(await invoke('chat.snapshot', c.id)).switching)
  let snap = await invoke('chat.snapshot', c.id)
  check('Claude history remains above new Codex lead', snap.account?.provider === 'codex' && snap.messages.some(m => m.text.includes('ORCHID73')))
  snap = await turn(c.id, 'Read the previous conversation if needed. What codeword did I give the previous lead? Reply only the codeword.', true)
  check('new lead reads previous conversation', snap.messages.some(m => m.role === 'lead' && m.text.includes('ORCHID73')))
  snap = await turn(c.id, 'Reply only THREE.', true)
  const before = snap.messages.map(m => [m.id, m.role, m.text])
  await close(); await launch(); await select(c.id)
  await wait(async () => (await invoke('chat.snapshot', c.id)).messages.length >= before.length)
  snap = await invoke('chat.snapshot', c.id)
  check('three Codex turns including handoff survive restart', JSON.stringify(snap.messages.map(m => [m.id, m.role, m.text])) === JSON.stringify(before))
  const empty = await invoke('conversations.create', 'live-project', 'Empty CLI live', 'codex', 'default')
  results.conversations.push(empty.id)
  await evaluate('location.reload()')
  await wait(() => evaluate("document.body.innerText.includes('Empty CLI live')")); await select(empty.id)
  await wait(async () => { await invoke('chat.snapshot', empty.id); return !!db.prepare('SELECT lead_session_id FROM conversations WHERE id=?').get(empty.id)?.lead_session_id })
  const cli = await invoke('cli.open', { mode: 'resume', provider: 'codex', projectId: 'live-project', conversationId: empty.id }, 100, 30)
  await sleep(5000)
  check('empty Codex CLI starts', cli.provider === 'codex')
  await invoke('terminal.close', cli.terminalId)
  await turn(empty.id, 'Reply only ALIVE.', true)
  check('empty CLI back to chat works', (await invoke('chat.snapshot', empty.id)).messages.some(m => m.role === 'lead' && m.text.includes('ALIVE')))
  db.prepare("INSERT INTO accounts(id,provider,name,home) VALUES('delete-test','claude','Delete test',?)").run(join(root, 'deleted-home'))
  db.prepare("INSERT INTO conversations(id,project_id,title,lead_account_id,created_at,updated_at) VALUES('deleted-conversation','live-project','Deleted account live','delete-test',0,0)").run()
  db.prepare("INSERT INTO lead_sessions(conversation_id,seq,account_id,provider,session_id,created_at) VALUES('deleted-conversation',1,'delete-test','claude','missing-official',0)").run()
  db.prepare("INSERT INTO known_lead_sessions VALUES('deleted-conversation',1)").run()
  db.prepare("DELETE FROM accounts WHERE id='delete-test'").run()
  check('account deletion keeps conversation listed', (await invoke('conversations.list', 'live-project')).some(c => c.id === 'deleted-conversation'))
  check('one previous conversation stored', db.prepare('SELECT COUNT(*) n FROM lead_previous WHERE conversation_id=?').get(c.id).n === 1)
} catch (error) { console.error(error); results.error = String(error); process.exitCode = 1 }
finally {
  await close()
  results.appStopped = !child || child.exitCode !== null
  db.close()
  writeFileSync(join(appDir, 'test/logs/live-continuation-results.json'), JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results))
}
