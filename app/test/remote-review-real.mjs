import { spawn } from 'node:child_process'
import { mkdirSync, appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanEnv } from '../scripts/clean-env.mjs'
const started = Date.now(), root = resolve('test/logs/remote-review-real-data')
mkdirSync(root, { recursive: true })
const log = message => appendFileSync('test/logs/server.log', `${new Date().toISOString()} ${message}\n`)
const env = { ...cleanEnv(), HANUL_TEST_USER_DATA: root, HOME: root, USERPROFILE: root, CODEX_HOME: resolve(root, '.codex'), CLAUDE_CONFIG_DIR: resolve(root, '.claude') }
log('remote review real run start')
const child = spawn(resolve('node_modules/electron/dist/electron.exe'), ['.', '--remote-debugging-port=9457'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
child.stdout.on('data', data => log(String(data))); child.stderr.on('data', data => log(String(data)))
let ws
try {
  let page
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`app exited ${child.exitCode}`)
    try { page = (await (await fetch('http://127.0.0.1:9457/json')).json()).find(p => p.type === 'page'); if (page) break } catch {}
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (!page) throw new Error('renderer did not open')
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let value
  for (let id = 1; id <= 120; id++) {
    const result = new Promise(resolve => { ws.onmessage = event => { const message = JSON.parse(String(event.data)); if (message.id === id) resolve(message) } })
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: '({title:document.title,text:document.body.innerText,api:!!window.api})', returnByValue: true } }))
    const response = await result
    value = response.result?.result?.value
    if (value?.api && value.text.trim()) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  if (!value?.api || !value.text.trim()) throw new Error(JSON.stringify(value))
  console.log(JSON.stringify({ title: value.title, renderer: true, api: value.api, durationMs: Date.now() - started }))
  log(`remote review real run done duration=${Date.now() - started}ms`)
} catch (error) { log(`remote review real run error duration=${Date.now() - started}ms ${error}`); throw error }
finally {
  ws?.close()
  if (child.exitCode === null) await new Promise(resolve => { const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); killer.once('exit', resolve) })
}
