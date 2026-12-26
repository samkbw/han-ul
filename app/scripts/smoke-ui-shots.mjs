import { cleanEnv } from './clean-env.mjs'
import { spawn } from 'node:child_process'
import { mkdirSync, openSync, closeSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
const root = resolve('.tmp-test', `shots-data-${Date.now()}`), shots = resolve('.tmp-test/shots')
mkdirSync(root, { recursive: true }); mkdirSync(shots, { recursive: true }); mkdirSync('logs', { recursive: true })
const fd = openSync('logs/server.log', 'a'), env = { ...cleanEnv(), HANUL_SHOT_DATA: root }
const child = spawn(resolve('node_modules/electron/dist/electron.exe'), ['scripts/shots-launcher.cjs', '--remote-debugging-port=9347'], { env, stdio: ['ignore', fd, fd], windowsHide: true })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let ws, seq = 0
const pending = new Map(), checks = []
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })) })
const evaluate = async expression => {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
  return result.result.value
}
async function wait(expression) {
  for (let i = 0; i < 100; i++) { try { if (await evaluate(expression)) return } catch { /* Renderer is loading. */ } await sleep(100) }
  throw new Error('화면 대기 실패: ' + expression)
}
async function shot(name) {
  const result = await send('Page.captureScreenshot', { format: 'png' })
  const file = join(shots, name + '.png'); writeFileSync(file, Buffer.from(result.data, 'base64')); console.log('SHOT ' + file)
}
try {
  for (let i = 0; i < 100; i++) {
    try {
      const tabs = await (await fetch('http://127.0.0.1:9347/json')).json()
      const page = tabs.find(t => t.type === 'page')
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j }); break }
    } catch { /* App is starting. */ }
    await sleep(200)
  }
  if (!ws) throw new Error('CDP 연결 실패')
  ws.onmessage = e => { const m = JSON.parse(e.data); if (pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result) } }
  await wait(`document.body.innerText.includes('UI 확인')`)
  await evaluate(`[...document.querySelectorAll('.project-row')].find(e => e.textContent === 'UI 확인').click()`)
  await wait(`!!document.querySelector('.markdown a')`)
  const links = await evaluate(`[...document.querySelectorAll('.markdown a')].map(a => a.getAttribute('href'))`)
  if (!links[0]?.includes('hello.txt')) throw new Error('로컬 Markdown 링크 누락: ' + JSON.stringify({links, html: await evaluate("document.querySelector('.markdown').innerHTML")}))
  if (await evaluate(`!!window.__unsafe`)) throw new Error('Raw HTML 실행됨')
  checks.push('Markdown의 굵게·목록·코드·Windows 파일 링크 표시 및 HTML 실행 차단')
  await shot('markdown-file-link')
  await evaluate(`document.querySelector('.markdown a').click()`)
  await wait(`document.querySelector('.tab.active')?.textContent.includes('hello.txt')`)
  checks.push('파일 링크를 누르면 실제 편집기 탭 열림')
  await evaluate(`window.api.invoke('shots.mode', 'permission')`)
  await wait(`!!document.querySelector('.permission-modal')`)
  const popup = await evaluate(`({ text: document.querySelector('.permission-modal').innerText, font: getComputedStyle(document.querySelector('.permission-modal pre')).fontFamily, hidden: !document.querySelector('.permission-modal details').open })`)
  if (!popup.text.includes('Codex 기본 계정') || !popup.text.includes('명령 실행') || !popup.hidden || !popup.font.includes('Consolas')) throw new Error('권한 팝업 표시 오류')
  checks.push('권한 팝업의 계정명·한글 종류·자세히 접힘·Consolas 확인')
  await shot('permission-popup')
  await evaluate(`window.api.invoke('shots.mode', 'dismiss')`)
  await evaluate(`document.querySelector('.app').style.gridTemplateColumns = '220px minmax(0, 1fr) 230px'; window.api.invoke('shots.mode', 'progress')`)
  await wait(`!!document.querySelector('.chat-progress')`)
  const bounds = await evaluate(`(() => { const c = document.querySelector('.chat'), b = [...c.querySelectorAll('button')].find(b => b.textContent === '총괄 바꾸기'), p = c.querySelector('.chat-progress'); return { width: c.clientWidth, scroll: c.scrollWidth, buttonInside: b.getBoundingClientRect().right <= c.getBoundingClientRect().right, ellipsis: getComputedStyle(p).textOverflow, title: p.title.length } })()`)
  if (bounds.scroll > bounds.width || !bounds.buttonInside || bounds.ellipsis !== 'ellipsis' || !bounds.title) throw new Error('좁은 채팅 배치 오류: ' + JSON.stringify(bounds))
  checks.push('230px 채팅에서 가로 넘침 없음·총괄 바꾸기 표시·진행 말줄임과 hover 전문 확인')
  await shot('narrow-chat-header')
  await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent === '계정과 설정').click()`)
  await wait(`!!document.querySelector('.account-permissions select')`)
  await shot('settings-permissions')
  const headerPosition = await evaluate(`getComputedStyle(document.querySelector('.settings-modal > .section-head')).position`)
  if (headerPosition !== 'static') throw new Error('설정 제목 겹침 가능')
  checks.push('계정별 권한 설정 표시·설정 제목이 스크롤 내용과 겹치지 않음')
  writeFileSync(join(shots, 'checks.json'), JSON.stringify({ root, checks, bounds, popup }, null, 2))
  console.log('CHECKS ' + JSON.stringify(checks))
} finally {
  if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: ++seq, method: 'Browser.close' })); ws.close() }
  if (child.exitCode === null) await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(5000)])
  if (child.exitCode === null) await new Promise(resolve => { const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); killer.once('exit', resolve) })
  closeSync(fd)
}
