// playwright-core를 별도로 설치한 뒤 node로 직접 실행하는 시험입니다.
// 실제 실행: 격리한 빌드 앱(Playwright _electron)에서 Codex(데몬)·Claude 대화가 한울 도구를 부르고, 앱을 다시 켠 뒤 같은 Codex 대화에서 다시 부른다.
const { _electron } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const evidenceDir = path.join(process.env.TEMP, 'mcp-connector')
const stamp = Date.now()
const userData = path.join(evidenceDir, `data-${stamp}`)
const project = path.join(evidenceDir, `project-${stamp}`)
fs.mkdirSync(path.join(project, 'logs'), { recursive: true }); fs.mkdirSync(userData, { recursive: true })
const launcher = path.join(evidenceDir, 'launcher.cjs')
fs.writeFileSync(launcher, `const {app,dialog}=require('electron');app.setPath('appData',process.env.HANUL_TEST_USER_DATA);dialog.showErrorBox=(t,c)=>{console.error(t,c);app.exit(1)};dialog.showOpenDialog=async()=>({canceled:false,filePaths:[process.env.HANUL_TEST_PROJECT]});require(${JSON.stringify(path.join(root, 'out/main/index.js'))});`)
const env = { ...process.env, HANUL_TEST_USER_DATA: userData, HANUL_TEST_PROJECT: project }
for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|CLAUDECODE|CLAUDE_CODE_)/.test(key)) delete env[key]
const evidence = { started: new Date().toISOString(), userData, project, steps: [], runs: [] }
const started = Date.now()
const serverLog = path.join(project, 'logs/server.log')
let app, page
const log = text => { console.log(`${new Date().toISOString()} ${text} duration=${Date.now() - started}ms`); evidence.steps.push(text) }
async function until(fn, description, timeout = 240000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { const value = await fn(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 500)) }
  throw new Error(`timeout: ${description}`)
}
const invoke = (channel, ...args) => page.evaluate(([channel, args]) => window.api.invoke(channel, ...args), [channel, args])
const discovery = () => JSON.parse(fs.readFileSync(path.join(userData, 'mcp-bridge.json'), 'utf8'))
const toolCalls = () => (fs.readFileSync(serverLog, 'utf8').match(/\[bridge\] list_addons done/g) || []).length
async function launch(label) {
  const output = fs.createWriteStream(serverLog, { flags: 'a' })
  app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [launcher], env })
  app.process().stdout.pipe(output); app.process().stderr.pipe(output)
  page = await app.firstWindow(); page.setDefaultTimeout(180000)
  page.on('pageerror', error => (evidence.pageErrors ??= []).push(String(error)))
  await page.evaluate(() => window.api.invoke('projects.add'))
  await until(async () => (await invoke('ai.status')).every(s => !s.checking && s.login === 'ok'), 'official accounts ready')
  const run = { label, discovery: await until(() => { try { return discovery() } catch { return false } }, 'discovery file') }
  evidence.runs.push({ label, port: run.discovery.port, pid: run.discovery.pid })
  log(`${label}: app ready, bridge port ${run.discovery.port}`)
  return run
}
async function projectId() { return (await invoke('projects.list')).find(p => p.path === project).id }
/** 메시지를 보내고 한울 도구 호출(list_addons)이 브리지에 닿고 답이 끝날 때까지. 권한 요청은 허용 */
async function askTool(id, provider, label) {
  const before = toolCalls()
  const text = `${label}: hanul MCP 서버의 list_addons 도구를 한 번 호출하고, 결과를 한 문장으로 답해.`
  await invoke('chat.send', id, text)
  const result = await until(async () => {
    const permission = await invoke('permission.current').catch(() => null)
    if (permission) { evidence.steps.push(`${label}: allow ${permission.tool}`); await invoke('permission.answer', permission.id, 'allow') }
    const rows = await invoke('conversations.list', await projectId())
    for (const row of rows.filter(r => r.provider === provider)) {
      const snap = await invoke('chat.snapshot', row.id)
      if (!snap.active && snap.messages.some(m => m.role === 'user' && m.text === text) && toolCalls() > before) return { row, snap }
    }
    return false
  }, `${label} tool call`)
  const answer = result.snap.messages.filter(m => m.role === 'lead').at(-1)?.text
  assert.ok(!/한울이 실행 중이 아닙니다|error sending request/i.test(answer || ''), answer)
  evidence[label] = { id: result.row.id, title: result.row.title, answer, toolCalls: toolCalls() - before }
  log(`${label}: hanul tool ok (${toolCalls() - before} call) answer=${answer}`)
  return result.row.id
}
;(async () => {
  try {
    log('real run start')
    await launch('run1')
    const pid = await projectId()
    if (process.env.ONLY === 'claude') {
      const claude = await invoke('conversations.create', pid, 'connector claude', 'claude', 'default')
      await askTool(claude.id, 'claude', 'claude')
      evidence.connectorLog = fs.readFileSync(serverLog, 'utf8').split(/\r?\n/).filter(line => /lead server|endpoint restored|discovery|hanul-mcp/.test(line)).slice(-30)
      evidence.success = true; log('real run done (claude only)'); return
    }
    const codex = await invoke('conversations.create', pid, 'connector codex', 'codex', 'default')
    const codexId = await askTool(codex.id, 'codex', 'codex-before-restart')
    evidence.codexTransport = (fs.readFileSync(serverLog, 'utf8').match(/transport (shared daemon proxy|own app-server) start/g) || [])
    const claude = await invoke('conversations.create', pid, 'connector claude', 'claude', 'default')
    await askTool(claude.id, 'claude', 'claude')
    await page.screenshot({ path: path.join(evidenceDir, 'run1.png') })
    await app.close(); app = undefined; log('run1 closed')
    const second = await launch('run2')
    assert.notEqual(second.discovery.port, evidence.runs[0].port)
    await invoke('conversations.list', await projectId())
    await invoke('chat.snapshot', codexId)
    await askTool(codexId, 'codex', 'codex-after-restart')
    await page.screenshot({ path: path.join(evidenceDir, 'run2.png') })
    evidence.connectorLog = fs.readFileSync(serverLog, 'utf8').split('\n').filter(line => /lead server|endpoint restored|discovery|hanul-mcp/.test(line)).slice(-30)
    evidence.success = true
    log('real run done')
  } catch (error) {
    evidence.error = error.stack || String(error); process.exitCode = 1; log(`real run error: ${error}`)
    if (page) { evidence.screen = await page.locator('body').innerText().catch(() => ''); await page.screenshot({ path: path.join(evidenceDir, 'error.png') }).catch(() => {}) }
  } finally {
    if (app) { await app.close(); log('test app closed') }
    evidence.durationMs = Date.now() - started
    fs.writeFileSync(path.join(evidenceDir, `real-evidence${process.env.ONLY ? '-' + process.env.ONLY : ''}.json`), JSON.stringify(evidence, null, 2))
  }
})()
