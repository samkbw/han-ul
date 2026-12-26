// playwright-core를 별도로 설치한 뒤 node로 직접 실행하는 시험입니다.
const { _electron } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const evidenceDir = path.join(process.env.TEMP, 'handoff-title')
const stamp = Date.now()
const userData = path.join(evidenceDir, `data-${stamp}`)
const project = path.join(evidenceDir, `project-${stamp}`)
fs.mkdirSync(userData, { recursive: true }); fs.mkdirSync(project, { recursive: true }); fs.mkdirSync(path.join(project, 'logs'), { recursive: true })
const launcher = path.join(evidenceDir, 'launcher.cjs')
fs.writeFileSync(launcher, `const {app,dialog}=require('electron');app.setPath('appData',process.env.HANUL_TEST_USER_DATA);dialog.showErrorBox=(t,c)=>{console.error(t,c);app.exit(1)};dialog.showOpenDialog=async()=>({canceled:false,filePaths:[process.env.HANUL_TEST_PROJECT]});require(${JSON.stringify(path.join(root, 'out/main/index.js'))});`)
const env = { ...process.env, HANUL_TEST_USER_DATA: userData, HANUL_TEST_PROJECT: project }
for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|CLAUDECODE|CLAUDE_CODE_)/.test(key)) delete env[key]
const evidence = { started: new Date().toISOString(), userData, project, steps: [] }
const started = Date.now()
const output = fs.createWriteStream(path.join(project, 'logs/server.log'))
let app, page
const log = text => { console.log(`${new Date().toISOString()} ${text} duration=${Date.now() - started}ms`); evidence.steps.push(text) }
async function until(fn, description, timeout = 180000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { const value = await fn(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 500)) }
  throw new Error(`timeout: ${description}`)
}
async function current() {
  const ids = await page.evaluate(async () => {
    const projects = await window.api.invoke('projects.list')
    const project = projects.find(p => p.path === window.__testProject)
    return project ? window.api.invoke('conversations.list', project.id) : []
  })
  const activeTitle = await page.locator('.chat-title').textContent()
  return ids.find(c => c.title === activeTitle && c.provider === (evidence.provider || 'claude')) || ids.find(c => c.provider === evidence.provider) || ids[0]
}
async function snapshot(id) { return page.evaluate(id => window.api.invoke('chat.snapshot', id), id) }
async function send(text, provider) {
  await page.locator('.composer textarea').fill(text)
  await page.locator('.composer').getByRole('button', { name: '보내기', exact: true }).click()
  return until(async () => {
    const row = await current()
    if (!row) return false
    const snap = await snapshot(row.id)
    return snap.account?.provider === provider && !snap.active && snap.messages.some(m => m.role === 'user' && m.text === text) && snap.messages.some(m => m.role === 'lead') ? { row, snap } : false
  }, `${provider} response`)
}
async function switchLead(provider) {
  await page.locator('.team-lead').click()
  await page.getByRole('menuitem', { name: `${provider === 'codex' ? 'Codex' : 'Claude'}을(를) 리드로`, exact: true }).click()
  await page.getByRole('dialog', { name: '리드 변경', exact: true }).getByRole('button', { name: '바꾸기', exact: true }).click()
  evidence.provider = provider
  const result = await until(async () => {
    const row = await current()
    if (!row) return false
    const snap = await snapshot(row.id)
    return snap.account?.provider === provider && !snap.switching && !snap.active && snap.messages.some(m => m.kind === 'lead_change' && m.provider === provider) ? { row, snap } : false
  }, `switch to ${provider}`)
  log(`switch ${provider} ready without input`)
  await page.screenshot({ path: path.join(evidenceDir, `${provider}-ready.png`) })
  return result
}
;(async () => {
  try {
    log('real run start')
    app = await _electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [launcher], env })
    app.process().stdout.pipe(output); app.process().stderr.pipe(output)
    page = await app.firstWindow(); page.setDefaultTimeout(180000)
    page.on('pageerror', error => (evidence.pageErrors ??= []).push(String(error)))
    await page.evaluate(project => { window.__testProject = project }, project)
    await page.evaluate(() => window.api.invoke('projects.add'))
    await page.evaluate(() => window.api.invoke('window.applyMode', 'advanced'))
    await page.reload()
    await page.evaluate(project => { window.__testProject = project }, project)
    const later = page.getByText('③ 나중에 정하기')
    if (await later.isVisible().catch(() => false)) { await later.click(); await page.getByRole('button', { name: '선택 완료' }).click() }
    await page.locator('.project-menu-btn').click()
    await page.locator('.project-row', { hasText: path.basename(project) }).first().click()
    await until(async () => (await page.evaluate(() => window.api.invoke('ai.status'))).every(s => !s.checking && s.login === 'ok'), 'official accounts ready')
    log('official accounts ready')
    await page.getByRole('tab', { name: '대화', exact: true }).click()
    await page.screenshot({ path: path.join(evidenceDir, 'initial.png') })
    evidence.initialScreen = await page.locator('body').innerText()
    evidence.provider = 'claude'
    evidence.initial = await send('봄꽃 산책 계획을 한 문장으로 알려줘. 도구 없이 짧게 답해.', 'claude')
    log('initial Claude response done')
    evidence.codexReady = await switchLead('codex')
    const codexText = '은하수 관측 준비물 세 가지만 한 문장으로 알려줘. 도구 없이 답해.'
    evidence.codex = await send(codexText, 'codex')
    assert.equal(evidence.codex.snap.messages.filter(m => m.role === 'user' && m.sessionId === evidence.codex.row.id).length, 1)
    assert.ok(!/HANUL|handoff|핸드오프/.test(evidence.codex.row.title))
    evidence.codex.row = await until(async () => { const row = await current(); return row?.provider === 'codex' && /은하수|관측|준비/.test(row.title) ? row : false }, 'Codex official title')
    assert.ok(/은하수|관측|준비/.test(evidence.codex.row.title))
    assert.ok(await page.getByText('리드가 Codex로 바뀌었습니다', { exact: true }).isVisible())
    await until(async () => (await page.locator('.conversation-row').allTextContents()).some(text => text.includes(evidence.codex.row.title)), 'Codex title displayed in conversation list')
    await page.screenshot({ path: path.join(evidenceDir, 'codex-title.png') })
    log(`Codex official title: ${evidence.codex.row.title}`)
    evidence.claudeReady = await switchLead('claude')
    const claudeText = '겨울철 귤 보관 방법을 한 문장으로 알려줘. 도구 없이 답해.'
    evidence.claude = await send(claudeText, 'claude')
    assert.ok(!/HANUL|handoff|핸드오프/.test(evidence.claude.row.title))
    evidence.claude.row = await until(async () => { const row = await current(); return row?.provider === 'claude' && /겨울|귤|보관/.test(row.title) ? row : false }, 'Claude official title')
    assert.ok(/겨울|귤|보관/.test(evidence.claude.row.title))
    assert.ok(await page.getByText('리드가 Claude로 바뀌었습니다', { exact: true }).isVisible())
    await until(async () => (await page.locator('.conversation-row').allTextContents()).some(text => text.includes(evidence.claude.row.title)), 'Claude title displayed in conversation list')
    await page.screenshot({ path: path.join(evidenceDir, 'claude-title.png') })
    log(`Claude official title: ${evidence.claude.row.title}`)
    evidence.success = true
    log('real run done')
  } catch (error) {
    evidence.error = error.stack || String(error); process.exitCode = 1; log(`real run error: ${error}`)
    if (page) { evidence.screen = await page.locator('body').innerText().catch(() => ''); await page.screenshot({ path: path.join(evidenceDir, 'error.png') }).catch(() => {}) }
  } finally {
    if (app) { await app.close(); log('test app closed') }
    output.end(); evidence.durationMs = Date.now() - started
    fs.writeFileSync(path.join(evidenceDir, 'real-evidence.json'), JSON.stringify(evidence, null, 2))
  }
})()

