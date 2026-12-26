import { cleanEnv } from '../scripts/clean-env.mjs'
// Manual read-only check against the real account; no prompts or settings writes.
import { spawn } from 'node:child_process'
import { mkdirSync, createWriteStream } from 'node:fs'
import path from 'node:path'
const root = path.resolve(import.meta.dirname, '../..')
mkdirSync(path.join(root, 'logs'), { recursive: true })
const log = createWriteStream(path.join(root, 'logs/server.log'), { flags: 'a' })
const env = cleanEnv()
const child = spawn(path.join(root, 'app/node_modules/electron/dist/electron.exe'), [path.join(root, 'app'), '--remote-debugging-port=9347'], { env, windowsHide: true, stdio: 'pipe' })
child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false })
let ws, seq = 0
const pending = new Map()
const sleep = ms => new Promise(r => setTimeout(r, ms))
const send = (method, params = {}) => new Promise((resolve, reject) => {
 const id = ++seq
 const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout')) }, 60000)
 pending.set(id, value => { clearTimeout(timer); resolve(value) }); ws.send(JSON.stringify({ id, method, params }))
})
const evaluate = async expression => {
 const value = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
 if (value.result?.exceptionDetails) throw new Error(JSON.stringify(value.result.exceptionDetails))
 return value.result?.result?.value
}
try {
 for (let i = 0; i < 80; i++) {
  if (child.exitCode === 3) { console.log('SKIP: single-instance lock held'); break }
  try {
   const targets = await (await fetch('http://127.0.0.1:9347/json')).json()
   const page = targets.find(t => t.type === 'page')
   if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r,j) => { ws.onopen=r; ws.onerror=j }); break }
  } catch {}
  await sleep(250)
 }
 if (ws) {
  ws.onmessage = event => { const value = JSON.parse(event.data); if (pending.has(value.id)) { pending.get(value.id)(value); pending.delete(value.id) } }
  for (let i=0; i<120; i++) {
   const value = await evaluate(`(() => {
     const model = document.querySelector('.composer-models .model-trigger')
     const effort = document.querySelector('.composer-models select[aria-label="Effort"]')
     return { model: model && { value: model.value, text: model.textContent }, effort: effort && { value: effort.value, text: effort.selectedOptions[0]?.textContent }, ready: document.body.innerText.includes('준비됨') }
   })()`)
   if (value.model && value.effort && value.model.text !== '확인 중…' && value.model.value !== 'default') { console.log('DISPLAY', JSON.stringify(value)); break }
   if (i === 119) console.log('DISPLAY_UNVERIFIED', JSON.stringify(value))
   await sleep(500)
  }
  ws.send(JSON.stringify({ id: ++seq, method: 'Browser.close', params: {} }))
  await Promise.race([new Promise(r => child.once('exit', r)), sleep(10000)])
 }
} finally {
 ws?.close()
 if (child.exitCode === null) {
  child.kill()
  await Promise.race([new Promise(r => child.once('exit',r)), sleep(3000)])
 }
 if (child.exitCode === null) await new Promise(r => { const killer = spawn('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true}); killer.once('exit',r) })
 log.end()
}
