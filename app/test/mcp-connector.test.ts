import './helpers/i18n'
// 한울 팀 도구 연결기: 실행마다 같은 stdio 설정을 쓰고 연결된 브리지와 함께 종료한다.
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createInterface } from 'node:readline'
import { Bridge } from '../src/main/bridge'
import { connectorScript, DISCOVERY_FILE } from '../src/main/bridge/connector'
import { claudeMcpArgs, codexMcpArgs } from '../src/main/adapters/mcpArgs'
import { fixture, waitFor } from './fakes'

const tmp = () => mkdtempSync(path.join(tmpdir(), 'hanul-connector-'))

function connector(discovery: string, key: string) {
  const child = spawn(process.execPath, [connectorScript(), discovery, key], { stdio: 'pipe' }) as ChildProcessWithoutNullStreams
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let next = 1
  const request = async (method: string, params?: unknown) => {
    const id = next++
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    const line = await replies.next()
    assert.ok(!line.done, `Connector closed stdout before replying to ${method} (id=${id})`)
    const reply = JSON.parse(line.value)
    assert.equal(reply.id, id)
    return reply
  }
  const exited = new Promise<number | null>((ok, reject) => {
    child.once('error', reject)
    child.once('exit', ok)
  })
  return { request, exited, close: async () => { child.stdin.end(); await exited } }
}

test('connector exits with Han-ul while the host keeps stdin open and a new connector uses the same key after restart', async () => {
  const dir = tmp(), discovery = path.join(dir, DISCOVERY_FILE)
  let bridge = new Bridge()
  bridge.configure({ discoveryFile: discovery })
  const calls: string[] = []
  const config = await bridge.endpoint('lead', async (name, args) => { calls.push(`1:${name}:${args.taskId ?? ''}`); return { run: 1 } }, 'key-1')
  assert.ok(!('url' in config))
  let io = connector(discovery, 'key-1')
  try {
    const first = JSON.parse(readFileSync(discovery, 'utf8'))
    assert.equal((await io.request('initialize', { protocolVersion: '2024-11-05' })).result.serverInfo.name, 'han-ul')
    assert.ok((await io.request('tools/list')).result.tools.some((t: any) => t.name === 'switch_lead'))
    assert.deepEqual((await io.request('tools/call', { name: 'task_status', arguments: { taskId: 'a' } })).result.content[0].text, '{"run":1}')
    // 토큰이 없거나 틀린 직접 요청은 받지 않는다
    assert.equal((await fetch(`http://127.0.0.1:${first.port}/key-1`, { method: 'POST', body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })).status, 401)
    // Codex가 stdin을 계속 열고 있어도 한울이 꺼지면 연결기가 종료된다.
    await bridge.close()
    assert.equal(existsSync(discovery), false)
    assert.equal(await io.exited, 0)
    assert.equal(await connector(discovery, 'key-1').exited, 1)
    // 비정상 종료로 연결 파일만 남아도 연결기가 살아 있지 않는다.
    writeFileSync(discovery, JSON.stringify({ port: first.port, token: first.token, pid: 1 }))
    assert.equal(await connector(discovery, 'key-1').exited, 0)
    // 공식 MCP 갱신으로 시작한 새 연결기가 기존 키로 새 브리지에 접근한다.
    bridge = new Bridge()
    bridge.configure({ discoveryFile: discovery, lookup: key => key === 'key-1' ? { role: 'lead', call: async name => { calls.push(`2:${name}`); return 'run 2' } } : undefined })
    await bridge.start()
    const second = JSON.parse(readFileSync(discovery, 'utf8'))
    assert.notEqual(second.token, first.token)
    io = connector(discovery, 'key-1')
    assert.equal((await io.request('tools/call', { name: 'get_usage', arguments: {} })).result.content[0].text, 'run 2')
    assert.match((await io.request('tools/call', { name: 'ask_lead', arguments: {} })).result.content[0].text, /HTTP 400/, 'tools outside the role are refused by the bridge')
    assert.deepEqual(calls, ['1:task_status:a', '2:get_usage'])
    const unknown = connector(discovery, 'unknown-key')
    try { assert.match((await unknown.request('tools/list')).error.message, /No Han-ul tool connection/) } finally { await unknown.close() }
  } finally { await io.close(); await bridge.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('lead MCP config is the same stable connector command across two runs, for Claude plugin dir and Codex mcp_servers', async () => {
  const f = fixture()
  const base = tmp()
  try {
    let service = f.createService()
    const c = service.create(f.project.id, 'connector', 'codex')
    service.send(c.id, 'hello')
    await waitFor(() => f.adapters.codex.sessions[0]?.sent.length === 1)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: 'ok' })
    await waitFor(() => !service.snapshot(c.id).active)
    const id = f.adapters.codex.sessions[0].sessionId
    const first = f.adapters.codex.opens[0].mcpServers![0]
    assert.ok('command' in first)
    assert.equal(first.command, process.execPath)
    assert.equal(first.args[0], connectorScript())
    assert.equal(first.args[1], path.join(f.dir, DISCOVERY_FILE))
    assert.deepEqual(first.env, { ELECTRON_RUN_AS_NODE: '1' })
    assert.deepEqual(await service.orchestra.leadServer(id), first, 'the key follows the conversation id change')
    await service.close(); f.reopenDatabase(); service = f.createService()
    const again = await service.orchestra.leadServer(id)
    assert.deepEqual(again, first, 'second run gives an identical config')
    // 앱을 다시 켠 뒤 예전 키로 부르면 저장해 둔 대화로 찾아 간다
    service.orchestra.addonTools = { list_addons: () => [] }
    await service.orchestra.bridge.start()
    const discovery = JSON.parse(readFileSync(first.args[1], 'utf8'))
    const res = await fetch(`http://127.0.0.1:${discovery.port}/${first.args[2]}`, { method: 'POST', headers: { 'X-Hanul-Token': discovery.token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_addons', arguments: {} } }) })
    assert.equal(((await res.json()) as any).result.content[0].text, '[]')
    // Claude: 플러그인 폴더의 .mcp.json, Codex: -c mcp_servers.hanul / thread/start config 모두 같은 연결기 명령
    const args = claudeMcpArgs([again], base)
    assert.deepEqual(JSON.parse(readFileSync(path.join(args[1], '.mcp.json'), 'utf8')).mcpServers.hanul, { command: process.execPath, args: first.args, env: { ELECTRON_RUN_AS_NODE: '1' } })
    assert.equal(claudeMcpArgs([first], base)[1], args[1], 'same content, same plugin dir')
    const codex = codexMcpArgs([again])
    assert.equal(codex[0], '-c')
    assert.ok(codex[1].startsWith('mcp_servers.hanul={"command"='))
    assert.ok(codex[1].includes('"env"={"ELECTRON_RUN_AS_NODE"="1"}'))
    await service.close()
  } finally { rmSync(base, { recursive: true, force: true }); await f.cleanup() }
})
