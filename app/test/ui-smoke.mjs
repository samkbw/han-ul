import { cleanEnv } from '../scripts/clean-env.mjs'
import { writeClaudeFixture } from './session-fixture.mjs'
// 빌드된 앱을 띄워 화면을 직접 눌러 보는 시험 (npm run build 뒤에 node test/ui-smoke.mjs)
// 1) 한글 이름의 시험 폴더를 만들고 DB 에 프로젝트로 넣는다(고급 모드·마지막 프로젝트로, 끝나면 설정 되돌림)  2) 앱을 띄운다(원격 디버깅)
// 3) 파일 나무 → 파일 열기 → 고치기 → Ctrl+S → 디스크 확인, 디스크 변경 → 편집기 반영 확인
// 4) 시험 프로젝트를 목록에서 빼고 시험 폴더를 지운다
import Database from 'better-sqlite3'
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixture = join(appDir, '.tmp-ui', '한글 시험 폴더')
const userData = join(appDir, '.tmp-ui', 'user-data')
const testHome = join(appDir, '.tmp-ui', 'home')
const claudeHome = join(testHome, '.claude')
const dbFile = join(userData, 'han-ul.db')
const PORT = 9333
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
let nativeBrowserOutput = ''
const startedAt = Date.now()
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''} [${Date.now() - startedAt}ms]`)
}
function assertAppStopped() {
  if (process.platform !== 'win32') return
  const active = execFileSync('powershell.exe', ['-NoProfile', '-Command', "Get-Process | Where-Object { $_.ProcessName -match '^(electron|han-ul|한울)$' } | Select-Object -ExpandProperty Id"], { encoding: 'utf8', windowsHide: true }).trim()
  if (active) throw new Error(`다른 한울/Electron 실행 중: ${active}`)
}

assertAppStopped()
await rm(join(appDir, '.tmp-ui'), { recursive: true, force: true })
mkdirSync(join(fixture, '하위 폴더'), { recursive: true })
writeFileSync(join(fixture, '하위 폴더', '메모.txt'), '첫 줄\n', 'utf8')
writeFileSync(join(fixture, 'readme.md'), '# 시험\n', 'utf8')
writeFileSync(join(fixture, 'page.html'), '<title>시험페이지</title><p>시험</p>', 'utf8')

// Test accounts and official SDK fixtures stay in a temporary home. Never migrate the user's DB.
const isolatedEnv = { ...cleanEnv(), HANUL_TEST_USER_DATA: userData, USERPROFILE: testHome, HOME: testHome,
  CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: join(testHome, '.codex') }
// Native CLI probes use fakes; the official SDK still reads real fixture transcripts.
// This also prevents native Windows home discovery from falling back to the real account.
const fakeBin = join(appDir, '.tmp-ui', 'bin')
mkdirSync(fakeBin, { recursive: true })
writeFileSync(join(fakeBin, 'ui-cli-fake.cjs'), readFileSync(join(appDir, 'test/ui-cli-fake.cjs')))
for (const provider of ['claude', 'codex']) writeFileSync(join(fakeBin, `${provider}.cmd`), '@node "%~dp0\\ui-cli-fake.cjs" %*')
for (const key of Object.keys(isolatedEnv)) if (key.toLowerCase() === 'path') isolatedEnv[key] = fakeBin + ';' + isolatedEnv[key]
Object.assign(process.env, { CLAUDE_CONFIG_DIR: claudeHome })
mkdirSync(userData, { recursive: true }); mkdirSync(testHome, { recursive: true })
execFileSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', '-e', "import { openDb } from './src/main/store/db'; openDb(process.argv[1]).close()", dbFile], { cwd: appDir, env: isolatedEnv, windowsHide: true })
const sdk = await import('@anthropic-ai/claude-agent-sdk')
const db = new Database(dbFile)
const projectId = randomUUID()
db.pragma('foreign_keys = ON')
db.exec("UPDATE rules SET asked=1, merge_choice='skip' WHERE id=1")
db.prepare('DELETE FROM projects WHERE path = ?').run(fixture) // 전에 중간에 멈춘 시험이 남긴 것
db.prepare('INSERT INTO projects (id, name, path, created_at, last_opened_at) VALUES (?, ?, ?, ?, ?)')
  .run(projectId, '한글 시험 폴더', fixture, Date.now(), Date.now() + 1e9) // 맨 위에 오도록
// 고급 모드로 이 프로젝트를 열게 한다. 사용자의 원래 설정은 끝나고 되돌린다
const SETTING_KEYS = ['screenMode', 'window.startMode', 'project.last', 'lead.last', 'terminal.layout', 'paneWidths', 'window.bounds.advanced', `conversation.last.${projectId}`]
const savedSettings = Object.fromEntries(SETTING_KEYS.map(k => [k, db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value]))
const putSetting = (d, k, v) => v === undefined ? d.prepare('DELETE FROM settings WHERE key=?').run(k) : d.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v)
putSetting(db, 'window.bounds.advanced', JSON.stringify({ x: 40, y: 40, width: 1400, height: 900 })); putSetting(db, 'paneWidths', JSON.stringify({ sidebar: 260, chat: 380 })); putSetting(db, 'screenMode', 'advanced'); putSetting(db, 'window.startMode', 'advanced'); putSetting(db, 'project.last', projectId)
db.close()

const env = { ...isolatedEnv, ...(process.argv.includes('--cli') ? { ANTHROPIC_MODEL: 'haiku' } : {}) } // 시험 모델은 실행 환경값으로만(사용자 설정 파일에 남지 않게)
const electron = join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
const dev = process.argv.includes('--dev')
const launch = () => {
  assertAppStopped()
  mkdirSync(join(appDir, 'test/logs'), { recursive: true })
  const c = dev
    ? spawn(process.execPath, ['scripts/dev.mjs', '--remoteDebuggingPort', String(PORT)], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const [stream, output] of [[c.stdout, process.stdout], [c.stderr, process.stderr]]) stream.on('data', data => {
    nativeBrowserOutput += data.toString()
    output.write(data); appendFileSync(join(appDir, 'test/logs/server.log'), data)
  })
  // main exits with code 3 when another Han-ul (installed or dev) already holds the single-instance lock
  c.once('exit', code => { if (code === 3) console.error('ERROR: single-instance lock not acquired - another Han-ul is running; close it and retry') })
  return c
}
let child = launch()
/** 앱을 닫는다(Browser.close, 안 닫히면 시작한 프로세스 나무만 끈다) */
async function closeApp() {
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ id: ++seq, method: 'Browser.close' }))
    ws.close()
  }
  if (child.exitCode === null) await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(10000)])
  if (child.exitCode === null && process.platform === 'win32') {
    await new Promise(resolve => { const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); killer.once('exit', resolve) })
  } else if (child.exitCode === null) child.kill()
  await sleep(300)
}
async function restartApp() {
  await closeApp()
  // 단일 실행 잠금이 풀리기를 기다림: 잠금을 못 얻고 끝나면(코드 3) 잠시 뒤 다시 띄운다
  for (let i = 0; i < 6; i++) {
    await sleep(2000)
    child = launch()
    const code = await Promise.race([new Promise(r => child.once('exit', r)), sleep(6000).then(() => 'alive')])
    if (code !== 3) break
  }
  await connect()
  return waitFor(`!!document.querySelector('.app.advanced .sidebar-tabs')`, dev ? 60000 : 40000)
}

let ws
let seq = 0
const pending = new Map()
async function connect() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
      const page = list.find((t) => t.type === 'page')
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl)
        await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
        ws.onmessage = (m) => {
          const d = JSON.parse(m.data)
          if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) }
        }
        return
      }
    } catch { /* 아직 안 뜸 */ }
    await sleep(500)
  }
  throw new Error('앱 창에 연결하지 못했습니다')
}
const send = (method, params = {}) =>
  new Promise((r, reject) => {
    const id = ++seq
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP 응답 시간 초과: ${method}`)) }, 120000)
    pending.set(id, result => { clearTimeout(timer); r(result) })
    ws.send(JSON.stringify({ id, method, params }))
  })
async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300))
  return r.result?.result?.value
}
async function waitFor(expr, ms = 30000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    try { if (await evaluate(expr)) return true } catch { /* 화면이 아직 준비 안 됨 */ }
    await sleep(200)
  }
  console.error(`WAIT TIMEOUT ${ms}ms: ${expr}`)
  console.error('SCREEN', await evaluate(`JSON.stringify({focus: document.activeElement?.className, text: document.body.innerText.slice(-5000)})`).catch(String))
  return false
}
// 화면 사진: SHOT_DIR 이 있으면 term-<이름>.png 로 남긴다
const shot = async (name) => {
  if (!process.env.SHOT_DIR) return
  const r = await send('Page.captureScreenshot', { format: 'png' })
  if (r.result?.data) writeFileSync(join(process.env.SHOT_DIR, `term-${name}.png`), Buffer.from(r.result.data, 'base64'))
}
const termText = (sel = '.terminal-panel') => evaluate(`[...document.querySelectorAll(${JSON.stringify(sel + ' .xterm-host')})].filter(e => e.style.display !== 'none').map(e => e.querySelector('.xterm-rows')?.textContent ?? '').join(' ')`)
const typeTerm = async (sel, text) => {
  const focus = `(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel + ' .xterm-host')})].find(e => e.style.display !== 'none' && e.getBoundingClientRect().width > 0)?.querySelector('textarea'); e?.focus(); return !!e && document.activeElement === e })()`
  if (!await waitFor(focus)) throw new Error('터미널 입력 초점 준비 실패')
  await send('Input.insertText', { text })
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
}
/** 실제 마우스(누르기·끌기·놓기)로 선택한 손잡이를 dx, dy 만큼 끈다 */
const drag = async (sel, dx, dy = 0) => {
  await send('Page.bringToFront')
  if (!await waitFor(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); const b = e?.getBoundingClientRect(); return b?.width > 0 && b?.height > 0 && e.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)) })()`)) return false
  const r = await evaluate(`(() => { const b = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return b && { x: b.left + b.width / 2, y: b.top + b.height / 2 } })()`)
  if (!r) return false
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', buttons: 1, clickCount: 1 })
  for (let i = 1; i <= 10; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x + dx * i / 10, y: r.y + dy * i / 10, button: 'left', buttons: 1 }); await sleep(20) }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x + dx, y: r.y + dy, button: 'left', buttons: 0, clickCount: 1 })
  return true
}
const clickText = async (sel, text) => {
  const find = `[...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim() === ${JSON.stringify(text)} && !e.disabled && e.getBoundingClientRect().width > 0)`
  if (!await waitFor(`!!(${find})`)) throw new Error(`클릭 대상 준비 실패: ${sel} ${text}`)
  return evaluate(`(() => { const el = ${find}; if (!el) return false; el.click(); return true })()`)
}

// node test/ui-smoke.mjs --workspace-ui
async function checkWorkspaceUi() {
  const click = sel => evaluate(`document.querySelector(${JSON.stringify(sel)})?.click()`)
  const editorMenu = () => click('.workspace-tools [aria-label="편집기 메뉴"]')
  const key = async (name, code, virtual, modifiers = 0) => {
    for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: name, code, modifiers, windowsVirtualKeyCode: virtual })
  }
  await click('.menu-bar-btn')
  check('열기 메뉴 항목·단축키·탐색기 중복 제거', await evaluate(`(() => {
    const menu = document.querySelector('.project-menu-list')
    return menu?.textContent.includes('최근 프로젝트') && menu.textContent.includes('Git 저장소 가져오기…')
      && [...menu.querySelectorAll('kbd')].map(el => el.textContent).join('|') === 'Ctrl+N|Ctrl+Shift+N|Ctrl+O|Ctrl+K Ctrl+O|Ctrl+R|Ctrl+S'
      && !document.querySelector('.advanced-explorer-root')?.textContent.includes('파일 열기')
  })()`))
  await key('Escape', 'Escape', 27)

  for (const file of ['readme.md', 'page.html']) {
    const row = JSON.stringify(`.advanced-explorer-row[title="${file}"]`)
    await waitFor(`!!document.querySelector(${row})`)
    await evaluate(`document.querySelector(${row}).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
    await waitFor(`[...document.querySelectorAll('.workspace-tab')].some(el => el.textContent.includes('${file}'))`)
  }
  const splitButton = '.workspace-tools [aria-label="오른쪽으로 분할"]'
  await click(splitButton)
  check('오른쪽 분할 및 활성 표시, 메뉴 한 곳', await waitFor(`document.querySelectorAll('.workspace-split.row .workspace-group').length === 2
    && document.querySelectorAll('.workspace-group.focused').length === 1 && document.querySelectorAll('.workspace-tools').length === 1`))
  const width = await evaluate(`document.querySelector('.workspace-child').getBoundingClientRect().width`)
  check('그룹 경계 끌기', await drag('.workspace-handle.row', 65) && await evaluate(`document.querySelector('.workspace-child').getBoundingClientRect().width > ${width + 40}`))

  const colors = new Set()
  for (const [theme, label] of [['sky', '하늘색'], ['beige', '베이지'], ['gray', '회색(다크)'], ['black', '블랙(다크)']]) {
    await click('.app-header [aria-label="설정"]')
    await clickText('.settings-panel [aria-label="테마"] button', label)
    await click('.settings-panel [aria-label="닫기"]')
    await waitFor('!document.querySelector(".settings-panel")')
    await click('.menu-bar-btn')
    await editorMenu()
    const color = await evaluate(`(() => {
      const root = document.documentElement, project = document.querySelector('.project-menu-list')
      const menu = document.querySelector('.workspace-menu'), group = document.querySelector('.workspace-group.focused')
      if (root.dataset.theme !== '${theme}' || !project || !menu || !group) return null
      const style = getComputedStyle(menu)
      return style.backgroundColor === getComputedStyle(project).backgroundColor && parseFloat(style.borderRadius) >= 8
        && getComputedStyle(group, '::after').borderTopWidth === '1px' ? style.backgroundColor : null
    })()`)
    check(`${label} 열기·분할 팝업과 활성 그룹`, !!color && !colors.has(color))
    colors.add(color)
    await shot(`workspace-${theme}`)
    await key('Escape', 'Escape', 27)
  }

  await evaluate(`(() => {
    const tab = document.querySelector('.workspace-group.focused .workspace-tab')
    const dataTransfer = new DataTransfer()
    tab.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
    window.workspaceDragFixture = dataTransfer
  })()`)
  check('탭 끌기 중 다섯 방향 표시', await waitFor(`document.querySelectorAll('.workspace-drop-layer [data-zone]').length === 10`))
  await evaluate(`(() => {
    const dataTransfer = window.workspaceDragFixture
    document.querySelector('.workspace-group:not(.focused) [data-zone="center"]')
      .dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
    delete window.workspaceDragFixture
  })()`)
  check('탭 이동 뒤 빈 그룹 정리', await waitFor(`document.querySelectorAll('.workspace-group').length === 1 && document.querySelectorAll('.workspace-tab').length === 2`))
  await evaluate(`document.querySelector('${splitButton}').dispatchEvent(new MouseEvent('click', { bubbles: true, altKey: true }))`)
  check('Alt+클릭으로 아래 분할', await waitFor(`document.querySelectorAll('.workspace-split.column .workspace-group').length === 2`))
  const active = await evaluate(`document.querySelector('.workspace-group.focused .workspace-tab.active').title`)
  await editorMenu()
  await clickText('.workspace-menu button', '분할 닫기')
  check('분할 닫기 후 활성 탭과 두 파일 유지', await waitFor(`document.querySelectorAll('.workspace-group').length === 1
    && document.querySelectorAll('.workspace-tab').length === 2 && document.querySelector('.workspace-tab.active').title === ${JSON.stringify(active)}`))
  for (const enabled of [true, false]) {
    await editorMenu()
    await clickText('.workspace-menu button', '편집기·브라우저 나란히 보기')
    check(`편집기·브라우저 나란히 보기 ${enabled ? '켜기' : '끄기'}`, await waitFor(`!!document.querySelector('.workspace-outer') === ${enabled}`))
  }
  check('터미널 버튼이 상단 작업 영역 종류 탭에 표시', await evaluate(`!!document.querySelector('.workspace-kinds .terminal-toggle') && !document.querySelector('.app-header .terminal-toggle')`))
  await click('.terminal-toggle')
  check('터미널 버튼으로 열기', await waitFor(`!!document.querySelector('.terminal-toggle[aria-pressed="true"]')`))
  await key('`', 'Backquote', 192, 2)
  check('Ctrl+`로 터미널 숨기기', await waitFor(`!!document.querySelector('.terminal-toggle[aria-pressed="false"]')`))
  await editorMenu()
  await clickText('.workspace-menu button', '모든 탭 닫기')
  check('모든 탭 닫기', await waitFor(`!document.querySelector('.workspace-tab') && document.querySelectorAll('.workspace-group').length === 1`))
}

try {
  await connect()
  check('창이 뜸', await waitFor(`!!document.querySelector('.app.advanced .sidebar-tabs')`, dev ? 60000 : 15000))
  if (process.argv.includes('--workspace-ui')) {
    check('마지막 프로젝트가 열림', await waitFor(`document.querySelector('.project-menu-name')?.textContent.includes('한글 시험 폴더')`))
    await checkWorkspaceUi()
  } else {
  check('바로 새 대화 안내', await waitFor(`document.body.innerText.includes('무엇을 도와 드릴까요')`, 40000))
  check('임시 홈에서 계정 상태 확인', await waitFor(`window.api.invoke('ai.status').then(rows => rows.every(r => !r.checking))`, 90000))
  check('마지막 프로젝트가 열림(머리줄 이름)', await waitFor(`document.querySelector('.project-menu-name')?.textContent.includes('한글 시험 폴더')`))
  check('왼쪽에 프로젝트 칸 없음', await evaluate(`!document.querySelector('.sidebar .section-head')?.textContent.includes('프로젝트')`))
  check('왼쪽 칸 기본은 탐색기(첫 탭)', await waitFor(`document.querySelector('.sidebar-tabs button')?.getAttribute('aria-label') === '파일' && document.querySelector('#sidebar-tab-explorer')?.getAttribute('aria-selected') === 'true'`))
  await evaluate(`document.querySelector('#sidebar-tab-conversations').click()`)
  check('빈 대화 목록', await waitFor(`document.body.innerText.includes('아직 대화가 없습니다')`))
  await evaluate(`document.querySelector('#sidebar-tab-explorer').click()`)
  check('파일 나무 보임', await waitFor(`[...document.querySelectorAll('.tree-row')].some(e => e.textContent.includes('하위 폴더'))`))
  check('파일 단추 줄 없음', await evaluate(`!document.querySelector('.tree-toolbar')`))
  const menuItems = () => evaluate(`[...document.querySelectorAll('.tree-menu button')].map(b => b.textContent).join(',')`)
  await evaluate(`document.querySelector('.tree').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 400 }))`)
  check('빈 곳 오른쪽 클릭: 새 파일·새 폴더', (await menuItems()) === '새 파일,새 폴더')
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await evaluate(`[...document.querySelectorAll('.tree-row')].find(e => e.textContent.includes('readme.md')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 200 }))`)
  check('항목 오른쪽 클릭: 이름 바꾸기·지우기 포함', (await menuItems()) === '새 파일,새 폴더,이름 바꾸기,지우기')
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await clickText('.tree-row', '▸하위 폴더')
  check('폴더 펼치면 그때 읽음', await waitFor(`[...document.querySelectorAll('.tree-row')].some(e => e.textContent.includes('메모.txt'))`))
  await clickText('.tree-row', '메모.txt')
  check('파일 탭 열림', await waitFor(`document.querySelector('.workspace-tab.active')?.textContent.includes('메모.txt')`))
  check('Monaco 편집기 로드(로컬)', await waitFor(`!!document.querySelector('.monaco-editor')`))
  check('내용 표시', await waitFor(`(document.querySelector('.monaco-editor .view-lines')?.textContent || '').replaceAll('\\u00a0', ' ').includes('첫 줄')`))

  // 편집기에 글자 넣기 → 저장 안 함 표시 → Ctrl+S
  const editorFocus = `(() => { const e = document.querySelector('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea'); e?.focus(); return !!e && document.activeElement === e })()`
  if (!await waitFor(editorFocus)) throw new Error('편집기 입력 초점 준비 실패')
  await send('Input.insertText', { text: '추가 ' })
  check('저장 안 함 표시(●)', await waitFor(`!!document.querySelector('.workspace-tab.active')?.textContent.includes('●')`))
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 's', code: 'KeyS', modifiers: 2, windowsVirtualKeyCode: 83 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 's', code: 'KeyS', modifiers: 2, windowsVirtualKeyCode: 83 })
  check('Ctrl+S 뒤 표시 사라짐', await waitFor(`!document.querySelector('.workspace-tab.active')?.textContent.includes('●')`))
  const savedFile = join(fixture, '하위 폴더', '메모.txt')
  const saveDeadline = Date.now() + 30000
  while (!readFileSync(savedFile, 'utf8').includes('추가 첫 줄') && Date.now() < saveDeadline) await sleep(200)
  const disk = readFileSync(join(fixture, '하위 폴더', '메모.txt'), 'utf8')
  check('디스크에 저장됨', disk.includes('추가 첫 줄'), JSON.stringify(disk))

  // 밖에서 파일을 바꾸면(저장 안 한 내용 없음) 편집기에 반영
  writeFileSync(join(fixture, '하위 폴더', '메모.txt'), 'AI가 바꾼 내용\n', 'utf8')
  check('디스크 변경 → 편집기 반영', await waitFor(`(document.querySelector('.monaco-editor .view-lines')?.textContent || '').replaceAll('\\u00a0', ' ').includes('AI가 바꾼 내용')`))

  // 새 파일이 생기면 나무에 반영
  writeFileSync(join(fixture, '새파일.txt'), 'x', 'utf8')
  check('새 파일 → 나무 반영', await waitFor(`[...document.querySelectorAll('.tree-row')].some(e => e.textContent.includes('새파일.txt'))`))

  // 저장 안 한 내용이 있을 때 디스크가 바뀌면 알림
  if (!await waitFor(editorFocus)) throw new Error('편집기 입력 초점 준비 실패')
  await send('Input.insertText', { text: '편집중 ' })
  await waitFor(`!!document.querySelector('.workspace-tab.active')?.textContent.includes('●')`)
  writeFileSync(join(fixture, '하위 폴더', '메모.txt'), '또 바뀜\n', 'utf8')
  check('저장 안 한 상태 → 알림 막대', await waitFor(`!!document.querySelector('.notice')`))

  // 닫을 때 묻기 → 저장 안 함
  await evaluate(`document.querySelector('.workspace-tab.active button[aria-label="탭 닫기"]').click()`)
  check('닫기 확인 창', await waitFor(`!!document.querySelector('.modal')`))
  await clickText('.modal button', '저장 안 함')
  check('탭 닫힘', await waitFor(`document.querySelectorAll('.workspace-tab').length === 0`))

  // 브라우저 탭: .html → "브라우저에서 미리보기" → 같은 영역의 브라우저 탭으로 넘어감(분할 아님), 핀 고정
  await waitFor(`[...document.querySelectorAll('.tree-row')].some(e => e.textContent.includes('page.html'))`)
  await evaluate(`[...document.querySelectorAll('.tree-row')].find(e => e.textContent.includes('page.html')).click()`)
  await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent === '브라우저에서 미리보기')`)
  await clickText('button', '브라우저에서 미리보기')
  check('브라우저 탭으로 넘어감(제목 표시)', await waitFor(`document.querySelector('.workspace-tab.active')?.textContent.includes('시험페이지')`, 60000))
  check('페이지가 실제로 보임(숨김 아님)', await waitFor(`(() => { const h = document.querySelector('.browser-host'); const r = h.getBoundingClientRect(); return [[r.left+1,r.top+1],[r.right-1,r.top+1],[r.left+1,r.bottom-1],[r.right-1,r.bottom-1]].every(([x,y]) => { const e = document.elementFromPoint(x,y); return e === h || h.contains(e) }) })()`))
  check('분할 없이 한 영역', await evaluate(`document.querySelectorAll('.workspace-group').length === 1`))
  const pinnedBefore = await evaluate(`!!document.querySelector('.workspace-tab.active .workspace-pin.pinned')`)
  await evaluate(`document.querySelector('.workspace-tab.active .workspace-pin').click()`)
  check('탭 고정핀 누르면 바뀜', await waitFor(`!!document.querySelector('.workspace-tab.active .workspace-pin.pinned') === ${!pinnedBefore}`))
  nativeBrowserOutput = ''
  await evaluate(`document.querySelector('.workspace-kinds [data-kind="file"]').click()`)
  check('1단 편집기만 표시', await waitFor(`document.querySelectorAll('.workspace-group').length === 1 && !!document.querySelector('.workspace-group[data-kind="file"]') && !document.querySelector('.browser-host')`))
  await sleep(300)
  const nativeVisibility = new Map([...nativeBrowserOutput.matchAll(/bounds-hide ([^ ]+) (true|false) done/g)].map(m => [m[1], m[2]]))
  check('편집기 전환 뒤 실제 브라우저 뷰 숨김', nativeVisibility.size > 0 && [...nativeVisibility.values()].every(value => value === 'true'))
  await evaluate(`document.querySelector('.workspace-kinds [data-kind="browser"]').click()`)
  check('1단 브라우저만 표시', await waitFor(`document.querySelectorAll('.workspace-group').length === 1 && !!document.querySelector('.browser-host') && !document.querySelector('.workspace-group[data-kind="file"]')`))
  await evaluate(`document.querySelector('.workspace-kinds .workspace-menu summary').click()`)
  await clickText('.workspace-kinds .workspace-menu button', '편집기·브라우저 나란히 (좌우)')
  check('바깥 좌우 분할은 두 종류 표시', await waitFor(`!!document.querySelector('.workspace-outer.row') && !!document.querySelector('.workspace-group[data-kind="file"]') && !!document.querySelector('.workspace-group[data-kind="browser"]')`))
  await evaluate(`document.querySelector('.workspace-kinds .workspace-menu summary').click()`)
  await clickText('.workspace-kinds .workspace-menu button', '편집기·브라우저 나란히 (위아래)')
  check('바깥 위아래 분할은 두 종류 표시', await waitFor(`!!document.querySelector('.workspace-outer.column') && document.querySelectorAll('.workspace-group').length === 2`))
  await evaluate(`document.querySelector('.workspace-kinds .workspace-menu summary').click()`)
  await clickText('.workspace-kinds .workspace-menu button', '나란히 보기 끝')
  check('바깥 분할 종료', await waitFor(`!document.querySelector('.workspace-outer') && document.querySelectorAll('.workspace-group').length === 1`))
  const previewAddress = await evaluate(`document.querySelector('.browser-toolbar input').value`)
  await shot('browser-tab')
  await evaluate(`document.querySelectorAll('.workspace-tab button[aria-label="탭 닫기"]').forEach(b => b.click())`)
  await waitFor(`document.querySelectorAll('.workspace-tab').length === 0`)
  check('빈 브라우저 주소 입력 제공', await waitFor(`!!document.querySelector('input[aria-label="새 브라우저 주소"]')`))
  await evaluate(`(() => { const input = document.querySelector('input[aria-label="새 브라우저 주소"]'); input.value = ${JSON.stringify(previewAddress)}; input.form.requestSubmit() })()`)
  check('빈 주소 입력에서 브라우저 탭 생성', await waitFor(`!!document.querySelector('.browser-host') && document.querySelector('.workspace-tab.active')?.textContent.includes('시험페이지')`, 60000))
  await evaluate(`document.querySelectorAll('.workspace-tab button[aria-label="탭 닫기"]').forEach(b => b.click())`)
  await evaluate(`document.querySelector('.workspace-kinds [data-kind="file"]').click()`)
  await waitFor(`!!document.querySelector('.workspace-group[data-kind="file"]')`)
  await evaluate(`document.querySelectorAll('.workspace-tab button[aria-label="탭 닫기"]').forEach(b => b.click())`)
  await waitFor(`document.querySelectorAll('.workspace-tab').length === 0`)

  // The official list is the only resume UI; seed a CLI session in the temporary account home.
  const convId = randomUUID()
  writeClaudeFixture(claudeHome, fixture, convId, '복원 시험 대화')
  await sdk.renameSession(convId, '복원 시험 대화', { dir: fixture })
  await evaluate(`document.querySelector('#sidebar-tab-conversations').click()`)
  check('공식 세션이 대화 목록에 표시', await waitFor(`[...document.querySelectorAll('.conversation-row')].some(e => e.textContent.includes('복원 시험 대화'))`, 40000))
  check('지난 대화 별도 경로 없음', await evaluate(`!document.body.innerText.includes('지난 대화 이어 열기')`))
  await clickText('.conversation-row .project-name', '복원 시험 대화')
  check('공식 세션 열기와 기록 표시', await waitFor(`document.querySelector('.conversation-row.active')?.textContent.includes('복원 시험 대화') && document.querySelector('.chat-body')?.textContent.includes('복원 시험 대화')`))
  check('대화 입력 사용 가능', await waitFor(`!!document.querySelector('.chat textarea:not(:disabled)')`))
  await evaluate(`document.querySelector('.chat textarea').focus()`)
  await send('Input.insertText', { text: '/resume' })
  check('/resume 한울 팔레트 동작', await waitFor(`[...document.querySelectorAll('.command-palette [role="option"]')].some(e => e.querySelector('.command-name')?.textContent === '/resume' && e.querySelector('.command-source')?.textContent === '한울')`, 60000))
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  check('/resume 같은 공식 목록 열기', await waitFor(`document.querySelector('[aria-label="대화 이어 열기"] .session-picker-row')?.textContent.includes('복원 시험 대화')`))
  await clickText('.session-picker-row', '복원 시험 대화' + await evaluate(`document.querySelector('.session-picker-row time')?.textContent ?? ''`))

  if (process.argv.includes('--ai')) {
    const sendChat = async (text) => {
      await evaluate(`document.querySelector('.chat textarea').focus()`)
      await send('Input.insertText', { text })
      await clickText('.chat button', '보내기')
    }
    const finished = () => waitFor(`!!document.querySelector('.chat button[type="submit"]:not(:disabled)') || (!!document.querySelector('.chat button[type="submit"]') && !document.querySelector('.chat textarea').disabled)`, 180000)
    await sendChat('Reply with just: hi')
    check('Claude 실제 UI 답변 완료', await finished())
    check('Claude 작성자와 hi 표시', await waitFor(`[...document.querySelectorAll('.chat-message')].some(e => e.querySelector('strong')?.textContent === 'Claude' && e.textContent.includes('hi'))`))
    const target = join(fixture, 'permission.txt')
    const prompt = `Use Write once to create '${target}' containing x. If permission is denied, stop immediately without alternatives. Do not ask questions.`
    await sendChat(prompt)
    check('실제 권한 팝업 표시', await waitFor(`!!document.querySelector('.permission-modal')`, 180000))
    check('권한 기본 버튼은 거부', await evaluate(`document.activeElement?.textContent === '거부'`))
    await clickText('.permission-modal button', '거부')
    check('권한 거부 턴 완료', await finished())
    check('거부 후 파일 없음', !existsSync(target))
    await sendChat(`Permission is now allowed. ${prompt}`)
    check('실제 허용 팝업 표시', await waitFor(`!!document.querySelector('.permission-modal')`, 180000))
    await clickText('.permission-modal button', '허용')
    check('권한 허용 턴 완료', await finished())
    check('허용 후 파일 내용 x', existsSync(target) && readFileSync(target, 'utf8').trim() === 'x')
    await clickText('.section-head button', '+ 새 대화')
    await waitFor(`document.querySelectorAll('.provider-choice').length === 2`, 40000)
    await evaluate(`document.querySelectorAll('.provider-choice input')[1].click()`)
    await clickText('.modal button', '대화 만들기')
    check('Codex 리드 선택', await waitFor(`document.querySelector('.chat-head .team-lead')?.textContent.includes('Codex')`))
    await sendChat('Reply with just: hi')
    check('Codex 실제 UI 답변 완료', await finished())
    check('Codex 작성자와 hi 표시', await waitFor(`[...document.querySelectorAll('.chat-message')].some(e => e.querySelector('strong')?.textContent === 'Codex' && e.textContent.includes('hi'))`))
  }

  // 칸 폭: 실제 마우스로 대화창 경계를 끌면 폭이 바뀌고 저장된다
  const chatWidth = () => evaluate(`Math.round(document.querySelector('.chat-column')?.getBoundingClientRect().width ?? 0)`)
  const before = await chatWidth()
  await drag('.pane-handle.pane-chat', -100)
  await waitFor(`Math.round(document.querySelector('.chat-column')?.getBoundingClientRect().width ?? 0) - ${before} >= 90`)
  const after = await chatWidth()
  check('칸 끌기(실제 마우스)로 대화창 폭 바뀜', after - before >= 90 && after - before <= 110, `${before} → ${after}`)
  check('칸 폭 저장됨', await waitFor(`window.api.invoke('settings.paneWidths').then(w => Math.abs(w.chat - ${after}) <= 2)`))
  await drag('.pane-handle.pane-sidebar', 60)
  check('탐색기 경계도 끌림', await waitFor(`Math.round(document.querySelector('.sidebar').getBoundingClientRect().width) >= 300`))
  await shot('panes')

  // 터미널 패널: Ctrl+` 로 열기 → 한글 입력·출력 → 오른쪽·편집기 탭으로 옮기기(위치 저장) → 여러 개 → 닫기
  await evaluate(`window.api.invoke('terminal.setLayout', { position: 'bottom', size: 260 })`)
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '`', code: 'Backquote', modifiers: 2, windowsVirtualKeyCode: 192 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '`', code: 'Backquote', modifiers: 2, windowsVirtualKeyCode: 192 })
  check('Ctrl+` 로 터미널 열림(아래쪽)', await waitFor(`!!document.querySelector('.center-area.term-bottom .terminal-panel .xterm-rows')`, 15000))
  check('셸 프롬프트(프로젝트 폴더)', await waitFor(`[...document.querySelectorAll('.terminal-panel .xterm-rows')].some(e => e.textContent.includes('.tmp-ui'))`, 30000), (await termText()).slice(-200))
  await typeTerm('.terminal-panel', 'echo 한글출력시험; [Console]::OutputEncoding.WebName')
  check('한글 입력·출력(UTF-8)', await waitFor(`[...document.querySelectorAll('.terminal-panel .xterm-rows')].some(e => (e.textContent.match(/한글출력시험/g) ?? []).length >= 2 && e.textContent.includes('utf-8'))`, 60000), (await termText()).slice(-200))
  await shot('bottom')
  const before2 = await evaluate(`Math.round(document.querySelector('.terminal-panel').getBoundingClientRect().height)`)
  await drag('.terminal-handle.bottom', 0, -80)
  check('터미널 높이 끌기·저장', await waitFor(`window.api.invoke('terminal.layout').then(l => l.size >= ${before2 + 70})`))
  await clickText('.terminal-menu button', '위치: 아래쪽 ▾')
  await clickText('.terminal-position-menu button', '오른쪽')
  check('오른쪽으로 옮김(내용 유지)', await waitFor(`!!document.querySelector('.center-area.term-right .terminal-panel') && [...document.querySelectorAll('.terminal-panel .xterm-rows')].some(e => e.textContent.includes('한글출력시험'))`))
  check('위치 저장(오른쪽)', await waitFor(`window.api.invoke('terminal.layout').then(l => l.position === 'right')`))
  await shot('right')
  await clickText('.terminal-menu button', '위치: 오른쪽 ▾')
  await clickText('.terminal-position-menu button', '편집기 탭')
  check('편집기 탭으로 옮김', await waitFor(`!!document.querySelector('.center-area.term-tab .center-tabs') && document.querySelector('.center-tabs button.on')?.textContent === '터미널'`))
  await clickText('.terminal-tabs button', '＋')
  check('터미널 두 개(탭)', await waitFor(`document.querySelectorAll('.terminal-tab').length === 2`, 15000))
  await shot('tab')
  await evaluate(`document.querySelectorAll('.terminal-tab button')[1].click()`)
  check('터미널 탭 닫기', await waitFor(`document.querySelectorAll('.terminal-tab').length === 1`))
  await clickText('.terminal-menu button', '위치: 편집기 탭 ▾')
  await clickText('.terminal-position-menu button', '아래쪽')
  check('다시 아래쪽', await waitFor(`!!document.querySelector('.center-area.term-bottom .terminal-panel')`))

  // CLI 화면 버튼: 채팅 ⇄ CLI. 실제 AI는 --cli 일 때만(작은 haiku 프롬프트 1번)
  await clickText('.chat-header-menu > button', '⋯')
  check('대화 메뉴의 "⇄ CLI로 전환" 버튼', await waitFor(`document.querySelector('.cli-toggle')?.textContent === '⇄ CLI로 전환'`))
  await clickText('.chat-header-menu > button', '⋯')
  if (process.argv.includes('--cli')) {
    const conv = await evaluate(`window.api.invoke('conversations.list', ${JSON.stringify(projectId)}).then(l => l[0]?.id)`)
    await evaluate(`document.querySelector('.chat textarea').focus()`)
    await send('Input.insertText', { text: 'Reply with just: hi' })
    await clickText('.chat button', '보내기')
    check('한울에서 haiku 답(세션 만들기)', await waitFor(`[...document.querySelectorAll('.chat-message')].some(e => e.querySelector('strong')?.textContent === 'Claude' && /hi/i.test(e.textContent))`, 120000))
    await waitFor(`!document.querySelector('.chat textarea')?.disabled`, 60000)
    await clickText('.chat-header-menu > button', '⋯')
    await clickText('.cli-toggle', '⇄ CLI로 전환')
    check('고르기: 이어서 열기 / 새로 열기', await waitFor(`[...document.querySelectorAll('.cli-choice-options button')].map(b => b.textContent).join(',') === '지금 대화 이어서 열기,새로 열기,취소'`))
    await clickText('.cli-choice-options button', '지금 대화 이어서 열기')
    check('CLI 화면(이어서) 열림·팀 도구 연결', await waitFor(`document.querySelector('.cli-info')?.textContent.includes('팀 도구')`, 20000))
    check('Claude CLI 화면 표시', await waitFor(`/Claude Code|claude/i.test(document.querySelector('.cli-view .xterm-rows')?.textContent ?? '')`, 60000), (await termText('.cli-view')).slice(-200))
    await sleep(5000)
    await shot('cli-resume')
    await clickText('.chat-header-menu > button', '⋯')
    await clickText('.cli-toggle', '⇄ 한울 채팅으로 전환')
    if (await waitFor(`!!document.querySelector('.cli-stop-choice button') || !document.querySelector('.cli-view')`) && await evaluate(`!!document.querySelector('.cli-stop-choice button')`)) await clickText('.cli-stop-choice button', '지금 끄기')
    check('CLI 종료 후 채팅 복원', await waitFor(`!document.querySelector('.cli-view') && !!document.querySelector('.chat-body')`, 20000))
    await clickText('.chat-header-menu > button', '⋯')
    await clickText('.cli-toggle', '⇄ CLI로 전환')
    await clickText('.cli-choice-options button', '새로 열기')
    check('CLI 새로 열기', await waitFor(`document.querySelector('.cli-info')?.textContent.includes('새 세션')`, 20000))
    check('Claude CLI 새 세션 표시', await waitFor(`/Claude Code|claude/i.test(document.querySelector('.cli-view .xterm-rows')?.textContent ?? '')`, 60000))
    await sleep(4000)
    await shot('cli-new')
    await clickText('.chat-header-menu > button', '⋯')
    await clickText('.cli-toggle', '⇄ 한울 채팅으로 전환')
    if (await waitFor(`!!document.querySelector('.cli-stop-choice button') || !document.querySelector('.cli-view')`) && await evaluate(`!!document.querySelector('.cli-stop-choice button')`)) await clickText('.cli-stop-choice button', '지금 끄기')
    check('새 CLI 종료 후 채팅 복원', await waitFor(`!document.querySelector('.cli-view')`, 20000))
    // Codex CLI(프롬프트 없이 열고 닫기): 본체 API로 연다
    const codexOut = await evaluate(`new Promise(async resolve => { const seen = {}; let id; const off = window.api.onTerminal(e => { if (e.data) seen[e.terminalId] = (seen[e.terminalId] ?? '') + e.data });
      const r = await window.api.invoke('cli.open', { projectId: ${JSON.stringify(projectId)}, provider: 'codex', mode: 'new' }); id = r.terminalId
      setTimeout(async () => { off(); await window.api.invoke('terminal.close', id); resolve((seen[id] ?? '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').slice(0, 4000)) }, 15000) })`)
    check('Codex CLI 열림(출력 있음)', String(codexOut).trim().length > 0, String(codexOut).replace(/\s+/g, ' ').slice(0, 160))
  }

  // 경로 탈출 거부 (화면 쪽 API 로 직접)
  const esc = await evaluate(`window.api.invoke('fs.read', ${JSON.stringify(projectId)}, '../../package.json').then(() => 'read!', e => e.message)`)
  check('IPC 밖 경로는 명시적 허용 요구', String(esc).includes('명시적인 허용'), esc)
  const explicit = await evaluate(`window.api.invoke('fs.read', ${JSON.stringify(projectId)}, '../../package.json', true).then(r => r.text.includes('han-ul'))`)
  check('IPC 명시적 허용으로 밖 파일 읽기', explicit === true)

  // The last session is restored from its official ID, without a conversation table.
  await evaluate(`window.api.invoke('conversations.setLast', ${JSON.stringify(projectId)}, ${JSON.stringify(convId)})`)
  await evaluate(`document.querySelector('#sidebar-tab-explorer').click()`)
  await waitFor(`[...document.querySelectorAll('.tree-row')].some(e => e.textContent.includes('readme.md'))`)
  await evaluate(`[...document.querySelectorAll('.tree-row')].find(e => e.textContent.includes('readme.md')).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
  check('다시 열기 전 파일 탭 열림', await waitFor(`[...document.querySelectorAll('.workspace-tab')].some(e => e.textContent.includes('readme.md'))`))
  await evaluate(`document.querySelector('.workspace-kinds [data-kind="browser"]').click()`)
  check('다시 열기 전 브라우저 선택', await waitFor(`!!document.querySelector('.workspace-kinds [data-kind="browser"][aria-selected="true"]')`))
  await sleep(1500) // 작업 영역 저장(지연 저장)이 끝나도록
  check('다시 열기: 앱 뜸', await restartApp())
  check('다시 열면 1단 선택 복원', await waitFor(`!!document.querySelector('.workspace-kinds [data-kind="browser"][aria-selected="true"]') && !document.querySelector('.workspace-group[data-kind="file"]')`, 20000))
  await evaluate(`document.querySelector('.workspace-kinds [data-kind="file"]').click()`)
  check('다시 열면 열려 있던 파일 탭이 그대로', await waitFor(`[...document.querySelectorAll('.workspace-tab')].some(e => e.textContent.includes('readme.md'))`, 20000))
  await evaluate(`document.querySelector('#sidebar-tab-conversations').click()`)
  check('다시 열면 같은 대화가 골라짐', await waitFor(`document.querySelector('.conversation-row.active')?.textContent.includes('복원 시험 대화')`, 20000))
  check('복원 중 새 대화 안내가 보이지 않음', await evaluate(`!document.body.innerText.includes('무엇을 도와 드릴까요')`))
  await sdk.archiveSession(convId, { dir: fixture })
  check('지운 뒤 다시 열기: 앱 뜸', await restartApp())
  check('지운 대화 대신 새 대화 상태', await waitFor(`document.body.innerText.includes('무엇을 도와 드릴까요') && !document.querySelector('.conversation-row.active')`, 40000))

  // 정리: 목록에서 빼기 (폴더는 그대로여야 함)
  await evaluate(`window.api.invoke('projects.remove', ${JSON.stringify(projectId)})`)
  check('목록에서 빼도 폴더는 남음', readFileSync(join(fixture, 'readme.md'), 'utf8').startsWith('# 시험'))
  }
} catch (e) {
  check('실행 중 오류', false, e.message)
} finally {
  await closeApp()
  try { const d = new Database(dbFile); d.pragma('foreign_keys = ON'); for (const k of SETTING_KEYS) putSetting(d, k, savedSettings[k]); d.close() } catch (e) { check('설정 되돌리기', false, e.message) }
  await rm(join(appDir, '.tmp-ui'), { recursive: true, force: true })
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - failed}/${results.length} passed`)
  process.exit(failed ? 1 : 0)
}
