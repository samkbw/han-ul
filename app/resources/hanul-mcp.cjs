'use strict'
// 한울 팀 도구(MCP) 연결기. Codex·Claude가 공식 stdio MCP 서버로 실행한다(한울 실행 파일 + ELECTRON_RUN_AS_NODE=1, 따로 설치할 것 없음).
// 설정(명령·인수)은 실행마다 같다. 연결기는 시작한 한울 브리지에만 연결하고 브리지와 함께 종료한다.
// 인수: <연결 파일 경로> <연결 키>
const fs = require('node:fs')
const http = require('node:http')

const [discoveryFile, key] = process.argv.slice(2)
const NOT_RUNNING = 'Han-ul is not running. Start Han-ul and try again.'
const CONNECT_TIMEOUT_MS = 3000
const started = Date.now()
const log = text => { try { process.stderr.write(`${new Date().toISOString()} [hanul-mcp] ${text}\n`) } catch { /* stderr 닫힘 */ } }

function discover() {
  try {
    const value = JSON.parse(fs.readFileSync(discoveryFile, 'utf8'))
    return value && Number.isInteger(value.port) && typeof value.token === 'string' ? value : null
  } catch { return null }
}

function followLifetime(target) {
  const stop = reason => {
    log(`bridge closed: ${reason}; stop duration=${Date.now() - started}ms`)
    process.exit(0)
  }
  const request = http.get({
    host: '127.0.0.1', port: target.port, path: '/connector-lifetime',
    headers: { 'X-Hanul-Token': target.token }
  }, response => {
    request.setTimeout(0)
    if (response.statusCode !== 200) stop(`HTTP ${response.statusCode}`)
    response.once('close', () => stop('connection ended'))
    response.once('error', error => stop(error.message))
    response.resume()
  })
  request.setTimeout(CONNECT_TIMEOUT_MS, () => stop('connect timeout'))
  request.once('error', error => stop(error.message))
}

/** 지금 한울 브리지로 한 요청을 넘긴다. 답: { status, body } 또는 연결 실패 시 Error */
function post(target, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: target.port, path: `/${encodeURIComponent(key)}`, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Hanul-Token': target.token } }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', reject)
    })
    // 연결만 짧게 기다린다(도구 실행 자체는 wait_task처럼 오래 걸릴 수 있음)
    const timer = setTimeout(() => req.destroy(new Error('connect timeout')), CONNECT_TIMEOUT_MS)
    req.on('socket', socket => { if (!socket.connecting) clearTimeout(timer); else socket.once('connect', () => clearTimeout(timer)) })
    req.on('error', error => { clearTimeout(timer); reject(error) })
    req.on('close', () => clearTimeout(timer))
    req.end(body)
  })
}

function failure(message, text) {
  if (message.method === 'tools/call') return { jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text }] } }
  return { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: text } }
}

async function handle(message) {
  const at = Date.now(), name = message.method === 'tools/call' ? `tools/call ${message.params && message.params.name}` : message.method
  try {
    const res = await post(target, JSON.stringify(message))
    if (message.id === undefined) return null
    if (res.status === 200) { log(`${name} done port=${target.port} duration=${Date.now() - at}ms`); return JSON.parse(res.body) }
    log(`${name} error: HTTP ${res.status} port=${target.port} duration=${Date.now() - at}ms`)
    if (res.status === 404) return failure(message, 'No Han-ul tool connection for this conversation. Reopen it in Han-ul.')
    if (res.status === 401) return failure(message, NOT_RUNNING)
    return failure(message, `Han-ul tool request failed(HTTP ${res.status}).`)
  } catch (error) {
    log(`${name} error: ${error && error.message} port=${target.port} duration=${Date.now() - at}ms`)
    return message.id === undefined ? null : failure(message, NOT_RUNNING)
  }
}

const write = value => { if (value) process.stdout.write(`${JSON.stringify(value)}\n`) }

let pending = 0, ended = false
const finish = () => { if (ended && !pending) { log(`stop duration=${Date.now() - started}ms`); process.exit(0) } }
let buffer = ''
if (!discoveryFile || !key) { log('error: usage hanul-mcp.cjs <discovery file> <key>'); process.exit(2) }
const target = discover()
if (!target) { log(NOT_RUNNING); process.exit(1) }
log('start')
followLifetime(target)
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1)
    if (!line) continue
    let message
    try { message = JSON.parse(line) } catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue }
    pending++
    handle(message).then(write, error => { log(`error: ${error && error.message}`); write(message.id === undefined ? null : failure(message, NOT_RUNNING)) })
      .finally(() => { pending--; finish() })
  }
})
process.stdin.on('end', () => { ended = true; finish() })
