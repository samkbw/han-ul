import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { sharedCodexDaemon, usesSharedCodexDaemon, type DaemonRuntime } from '../src/main/adapters/codexDaemon'
import { DaemonCommandExit } from '../src/main/adapters/windowsDaemonLaunch'
import { CodexRemoteControl } from '../src/main/adapters/codexRemoteControl'
import { CodexConnections } from '../src/main/adapters/codexConnections'
import { inspectCodexSchema, noCodexFeatures } from '../src/main/adapters/codexFeatures'
import { Rpc } from '../src/main/adapters/codex'
import type { SpawnCli, } from '../src/main/adapters/process'
import { fixture, waitFor } from './fakes'
const account = { id: 'a', provider: 'codex' as const, name: 'Codex', home: path.join(homedir(), '.codex') }

test('only the default Codex home is eligible for the shared daemon', () => {
  assert.equal(usesSharedCodexDaemon(account), true)
  assert.equal(usesSharedCodexDaemon({ ...account, home: 'C:/custom' }), false)
})

test('daemon reuses a running server and lowers only the daemon to user permissions when Han-ul is elevated', async () => {
  let exists = true
  const calls: { bin: string; args: string[] }[] = []
  const restricted: { bin: string; args: string[] }[] = []
  let elevated = false
  const rt: DaemonRuntime = { home: homedir(), platform: 'win32', running: async () => exists, needsRestrictedToken: () => elevated, recoverStalePids: async () => [], startRestricted: async (bin, args) => {
    restricted.push({ bin, args })
    exists = true
  }, run: async (bin, args) => {
    calls.push({ bin, args })
    exists = true
  } }
  assert.equal((await sharedCodexDaemon(account, rt)).ready, true); assert.equal(calls.length, 0)
  assert.equal((await sharedCodexDaemon({ ...account, home: 'C:/custom' }, rt)).ready, false)
  exists = false; assert.equal((await sharedCodexDaemon(account, rt)).ready, true)
  assert.match(calls[0].args.join(' '), /app-server daemon start$/)
  assert.equal(restricted.length, 0)
  exists = false; elevated = true
  assert.equal((await sharedCodexDaemon(account, rt)).ready, true)
  assert.deepEqual(restricted, calls)
  assert.equal((await sharedCodexDaemon(account, { ...rt, running: async () => false, startRestricted: async () => { throw new Error('unavailable') } })).ready, false)
})

test('Windows daemon retries once only after confirmed stale PID records are removed', async () => {
  for (const stale of [false, true]) {
    let starts = 0, checks = 0
    const rt: DaemonRuntime = {
      home: homedir(), platform: 'win32',
      needsRestrictedToken: () => true,
      run: async () => assert.fail('expected restricted launch'),
      startRestricted: async () => { if (++starts === 1) throw new DaemonCommandExit(1, 'access denied') },
      running: async () => starts === 2,
      recoverStalePids: async () => { checks++; return stale ? ['daemon.pid'] : [] }
    }
    assert.equal((await sharedCodexDaemon(account, rt)).ready, stale)
    assert.equal(checks, 1); assert.equal(starts, stale ? 2 : 1)
  }
})
class Child extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null; signalCode = null
  sent: any[] = []
  private buffer = Buffer.alloc(0)
  private upgraded = false
  constructor(private fail = false, private proxy = false, private result: (message: any) => unknown = message => message.method === 'thread/start' ? { thread: { id: 'owned' } } : {}) { super() }
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    if (!this.proxy) { this.respond(JSON.parse(String(chunk))); done(); return }
    this.buffer = Buffer.concat([this.buffer, chunk])
    if (!this.upgraded) {
      const end = this.buffer.indexOf('\r\n\r\n')
      if (end < 0) { done(); return }
      const key = this.buffer.toString().match(/Sec-WebSocket-Key: (.+)\r\n/i)![1]
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
      this.stdout.write(this.fail ? 'HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\n\r\n' : `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
      this.upgraded = true; this.buffer = this.buffer.subarray(end + 4)
    }
    while (this.buffer.length >= 6) {
      const opcode = this.buffer[0] & 15, short = this.buffer[1] & 127
      const size = short === 126 ? this.buffer.readUInt16BE(2) : short, offset = short === 126 ? 4 : 2
      if (this.buffer.length < offset + 4 + size) break
      const mask = this.buffer.subarray(offset, offset + 4), payload = Buffer.from(this.buffer.subarray(offset + 4, offset + 4 + size))
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
      this.buffer = this.buffer.subarray(offset + 4 + size)
      if (opcode === 1) this.respond(JSON.parse(payload.toString()))
    }
    done()
  } })
  private respond(message: any) {
    this.sent.push(message)
    queueMicrotask(() => {
      if (message.id === undefined) return
      const text = JSON.stringify({ id: message.id, result: this.result(message) })
      if (!this.proxy) this.stdout.write(text + '\n')
      else { const body = Buffer.from(text); this.stdout.write(Buffer.concat([Buffer.from([129, body.length]), body])) }
    })
  }
  kill() { this.exitCode = 0; this.emit('exit', 0); return true }
}
test('proxy unsubscribes owned threads and a failed handshake leaves chat on the private server', async () => {
  for (const fail of [false, true]) {
    const children: Child[] = [], args: string[][] = []
    const spawn: SpawnCli = (_bin, command) => { args.push(command); const child = new Child(fail && children.length === 0, command.includes('proxy')); children.push(child); return child as unknown as ReturnType<SpawnCli> }
    const rpc = new Rpc(spawn, account, '.', [], true)
    await rpc.init(true)
    if (fail) children[0].emit('error', new Error('late proxy error'))
    assert.deepEqual(await rpc.call('thread/start', {}), { thread: { id: 'owned' } })
    await rpc.close()
    assert.deepEqual(args, fail ? [['app-server', 'proxy'], ['app-server']] : [['app-server', 'proxy']])
    assert.equal(rpc.proxy, !fail)
    assert.ok(children.every(child => child.exitCode === 0))
    const unsubscribe = children.flatMap(child => child.sent).find(message => message.method === 'thread/unsubscribe')
    assert.deepEqual(unsubscribe?.params, fail ? undefined : { threadId: 'owned' })
  }
})

test('settings-only proxy does not start a private server after the shared daemon handshake fails', async () => {
  const args: string[][] = []
  const spawn: SpawnCli = (_bin, command) => {
    args.push(command)
    return new Child(true, true) as unknown as ReturnType<SpawnCli>
  }
  const rpc = new Rpc(spawn, account, undefined, [], true)
  try { await assert.rejects(rpc.init(true, false)) }
  finally { await rpc.close() }
  assert.deepEqual(args, [['app-server', 'proxy']])
})

test('machine settings start no thread and serialize duplicate remote switches to the requested state', async () => {
  let status = 'disabled'
  const child = new Child(false, true, message => {
    if (message.method === 'remoteControl/enable') status = 'connected'
    if (message.method === 'remoteControl/disable') status = 'disabled'
    return { status }
  })
  const states: string[] = []
  const connections = new CodexConnections('', state => states.push(state.status), {
    spawn: () => child as unknown as ReturnType<SpawnCli>,
    daemon: async () => ({ ready: true }),
    features: async () => ({ ...noCodexFeatures(), shapes: { remoteControl: true } }),
  })
  try {
    assert.equal((await connections.update(account)).status, 'disconnected')
    assert.deepEqual((await Promise.all([connections.update(account, true), connections.update(account, true)])).map(state => state.status), ['connected', 'connected'])
    assert.equal((await connections.update(account, false)).status, 'disconnected')
    assert.ok(states.includes('connected'))
    const methods = child.sent.map(message => message.method)
    assert.equal(methods.filter(method => method === 'remoteControl/enable').length, 1)
    assert.equal(methods.filter(method => method === 'remoteControl/disable').length, 1)
    assert.ok(methods.every(method => !method.startsWith('thread/')))
  } finally { await connections.close() }
})
test('Codex remote uses official status and enable/disable; request errors keep it available', async () => {
  const calls: any[] = []
  let status = 'disabled'
  const remote = new CodexRemoteControl(async (method, params) => { calls.push({ method, params }); if (method.endsWith('/enable')) status = 'connected'; if (method.endsWith('/disable')) status = 'disabled'; return { status, serverName: 'runtime' } }, () => {})
  remote.available = true; await remote.read(); await remote.toggle(); assert.equal(remote.state.status, 'connected'); await remote.toggle(); assert.equal(remote.state.status, 'disconnected')
  assert.deepEqual(calls.map(call => call.method), ['remoteControl/status/read', 'remoteControl/enable', 'remoteControl/status/read', 'remoteControl/disable', 'remoteControl/status/read'])
  remote.update({ status: 'errored', serverName: 'runtime' }); await remote.toggle(); assert.equal(calls.at(-2).method, 'remoteControl/disable')
  for (const code of [-32601, -32602]) {
    const error = Object.assign(new Error('Request failed'), { code })
    const failed = new CodexRemoteControl(async () => { throw error }, () => {})
    failed.available = true
    await assert.rejects(failed.read(), error)
    assert.equal(failed.available, true)
  }
})
test('Codex remote shows retry instructions only when the remote server is already online', async () => {
  let issue = new Error('HTTP error: 409 Conflict: Remote app server already online')
  const remote = new CodexRemoteControl(async () => { throw issue }, () => {})
  remote.available = true
  await assert.rejects(remote.toggle(), {
    message: 'ChatGPT 앱을 완전히 종료한 뒤 한울에서 리모트 연결을 다시 시도해 주세요. 한울에서 연결이 완료되면 ChatGPT 앱을 다시 열어도 됩니다.',
    cause: issue
  })
  issue = new Error('HTTP error: 409 Conflict')
  await assert.rejects(remote.toggle(), error => error === issue)
})
test('Codex remote reports a background conflict from its own server output', async () => {
  const child = new Child()
  const remote = new CodexRemoteControl(async () => assert.fail('no RPC needed'), () => {})
  const rpc = new Rpc(() => child as unknown as ReturnType<SpawnCli>, account, undefined, [], false, false, line => remote.observeDiagnostic(line))
  try {
    remote.update({ status: 'errored' })
    assert.equal(remote.state.error, 'Codex 리모트 연결에 실패했습니다.')
    const fields = { error: 'HTTP error: 409 Conflict, body: {"detail":"Remote app server already online"}' }
    child.stderr.write(JSON.stringify({ target: 'another_component', fields }) + '\n')
    assert.equal(remote.state.error, 'Codex 리모트 연결에 실패했습니다.')

    const event = JSON.stringify({ target: 'codex_app_server_transport::transport::remote_control::websocket', fields })
    child.stderr.write(event.slice(0, 70))
    child.stderr.write(event.slice(70) + '\n')
    assert.match(remote.state.error ?? '', /ChatGPT 앱을 완전히 종료/)
    remote.update({ status: 'connecting' })
    remote.update({ status: 'errored' })
    assert.match(remote.state.error ?? '', /ChatGPT 앱을 완전히 종료/)
    remote.update({ status: 'connected' })
    assert.equal(remote.state.error, undefined)
  } finally { await rpc.close() }
})
test('pairing requests manual code and polls until claimed without changing enable state', async () => {
  const calls: string[] = []
  const remote = new CodexRemoteControl(async (method, params) => {
    calls.push(method)
    if (method === 'remoteControl/pairing/start') { assert.deepEqual(params, { manualCode: true }); return { pairingCode: 'machine', manualPairingCode: 'human', expiresAt: Math.floor(Date.now() / 1000) + 30 } }
    assert.deepEqual(params, { pairingCode: 'machine' }); return { claimed: true }
  }, () => {})
  try { remote.available = true; await remote.pair(); assert.equal(remote.state.pairing?.code, 'human'); await new Promise(resolve => setTimeout(resolve, 2100)); assert.equal(remote.state.pairing?.claimed, true); assert.equal(calls.length, 2) } finally { remote.close() }
})
for (const source of ['codex', 'claude'] as const) for (const enabled of [true, false]) test(`switch_lead ${source} waits for turn end and preserves remote=${enabled}`, async () => {
  const f = fixture()
  try {
    const service = f.createService(), target = source === 'codex' ? 'claude' : 'codex'
    const { id } = service.create(f.project.id, 'switch', source)
    service.send(id, 'first'); await waitFor(() => !!f.adapters[source].sessions[0]?.sent.length)
    const old = f.adapters[source].sessions[0]
    Object.assign(old, { remoteControl: { available: true, state: { status: enabled ? 'connected' : 'disconnected' }, toggle: async () => {} } })
    if (source === 'codex') Object.assign(old, { followups: () => ({ paused: false, items: [{ id: 'queued', text: 'later', images: 0, status: 'pending' }] }) })
    let toggled = 0
    const open = f.adapters[target].open.bind(f.adapters[target])
    f.adapters[target].open = async options => { const session = await open(options); Object.assign(session, { remoteControl: { available: true, state: { status: 'disconnected' }, toggle: async () => { toggled++; (session.remoteControl!.state as any).status = 'connected' } } }); return session }
    await service.orchestra.call(id, 'switch_lead', { provider: target })
    assert.equal(f.adapters[target].sessions.length, 0)
    old.emit({ t: 'done', text: 'done' })
    await waitFor(() => !!f.adapters[target].sessions[0])
    const next = f.adapters[target].sessions[0]
    if (enabled) {
      await waitFor(() => next.sent.length === 1)
      assert.equal(toggled, 1)
      assert.match(next.sent[0], /^\d{2}\/\d{2} \d{2}:\d{2} Lead switched to (Claude|Codex)/)
      next.emit({ t: 'done', text: '리드 전환을 완료했습니다.' })
    }
    await waitFor(() => !service.snapshot(id).switching && service.snapshot(id).account?.provider === target)
    assert.equal(next.sent.length, enabled ? 1 : 0)
    assert.equal(old.closeCount, 1); assert.equal(toggled, enabled ? 1 : 0)
    if (source === 'codex') assert.ok(service.snapshot(id).messages.some(message => message.text.includes('대기 메시지 1개는 이전 Codex 스레드에 남아 있습니다.')))
  } finally { await f.cleanup() }
})
test('remote command visibility is provider-specific and icon is original', () => {
  const chat = readFileSync(path.join(__dirname, '../src/renderer/src/components/ChatPanel.tsx'), 'utf8')
  assert.match(chat, /commandProvider === 'codex' \? \['rc'\] : \['remote-control', 'rc'\]/)
  assert.match(chat, /t\('settings:enable'\) : t\('settings:disable'\)/); assert.match(chat, /t\('chat:remoteAddDevice'\)/)
  const icon = readFileSync(path.join(__dirname, '../src/renderer/src/components/RemoteIcon.tsx'), 'utf8')
  assert.match(icon, /Han-ul original/); assert.doesNotMatch(icon, /M8\.5 5C7\.67157/)
})

test('failed Remote Control handoff reports failure without claiming phone continuity', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { id } = service.create(f.project.id, 'switch', 'codex')
    service.send(id, 'first')
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const previous = f.adapters.codex.sessions[0]
    Object.assign(previous, { remoteControl: { state: { status: 'connected' } } })
    previous.emit({ t: 'done', text: 'done' })
    await waitFor(() => !service.snapshot(id).active)
    const open = f.adapters.claude.open.bind(f.adapters.claude)
    f.adapters.claude.open = async options => {
      const session = await open(options)
      Object.assign(session, { remoteControl: { state: { status: 'disconnected' }, toggle: async () => { throw new Error('connection refused') } } })
      return session
    }
    const next = (await service.switchLead(id, 'claude', 'default', undefined, true))!
    const texts = service.snapshot(next).messages.map(message => message.text)
    assert.ok(texts.some(text => text.includes('Remote Control: connection refused')))
    assert.ok(!texts.some(text => text.includes('폰에서도')))
  } finally { await f.cleanup() }
})
for (const idle of [true, false]) test('CLI idle=' + idle + ' switches once on CLI exit', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'cli switch', 'codex')
    service.send(id, 'first'); await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: 'done' }); await waitFor(() => !service.snapshot(id).active)
    await service.enterCli(id)
    await service.orchestra.call(id, 'switch_lead', { provider: 'claude' })
    assert.equal(f.adapters.claude.sessions.length, 0)
    let closed = 0
    if (idle) await service.cliTurnEnded(id, async () => { closed++; service.leaveCli(id) })
    else service.leaveCli(id)
    assert.equal(service.snapshot(id).switching, true)
    await waitFor(() => !!f.adapters.claude.sessions[0] && !service.snapshot(id).switching)
    assert.equal(f.adapters.claude.opens[0].title, undefined)
    assert.equal(f.adapters.claude.sessions[0].sent.length, 0)
    await waitFor(() => !service.snapshot(id).switching && service.snapshot(id).account?.provider === 'claude')
    assert.equal(closed, idle ? 1 : 0)
    assert.equal(f.adapters.claude.opens.length, 1)
    assert.equal(service.snapshot(id).active, false)
  } finally { await f.cleanup() }
})

test('remote schema disappearance or new required parameters hide only remote control', () => {
  const branch = (method: string) => ({ properties: { method: { enum: [method] } } })
  const shape = (fields: Record<string, string>) => ({ properties: Object.fromEntries(Object.entries(fields).map(([key, type]) => [key, { type }])), required: [] as string[] })
  const client = { oneOf: ['enable', 'disable', 'status/read', 'pairing/start', 'pairing/status'].map(name => branch(`remoteControl/${name}`)), definitions: {
    RemoteControlEnableParams: shape({ ephemeral: 'boolean' }), RemoteControlDisableParams: shape({ ephemeral: 'boolean' }),
    RemoteControlPairingStartParams: shape({ manualCode: 'boolean' }), RemoteControlPairingStatusParams: shape({ pairingCode: 'string', manualPairingCode: 'string' })
  } }
  const notification = { oneOf: [branch('remoteControl/status/changed')] }
  const inspect = () => inspectCodexSchema({}, {}, {}, {}, undefined, { client, notification })
  assert.equal(inspect().shapes.remoteControl, true)
  client.definitions.RemoteControlPairingStartParams.required.push('future')
  assert.equal(inspect().shapes.remoteControl, false)
  assert.equal(inspect().enabled.collaborationMode, false)
  client.definitions.RemoteControlPairingStartParams.required = []
  notification.oneOf = []; assert.equal(inspect().shapes.remoteControl, false)
})

test('concurrent daemon starts share one launch', async () => {
  let exists = false, launches = 0
  const rt: DaemonRuntime = { home: homedir(), platform: 'linux', running: async () => exists, run: async () => { launches++; await new Promise(resolve => setTimeout(resolve, 20)); exists = true }, startRestricted: async () => assert.fail('Windows-only launch'), needsRestrictedToken: () => assert.fail('Windows-only token test'), recoverStalePids: async () => assert.fail('Windows-only PID recovery') }
  const first = sharedCodexDaemon(account, rt), second = sharedCodexDaemon(account, rt)
  assert.equal(first, second)
  assert.deepEqual(await Promise.all([first, second]), [{ ready: true }, { ready: true }]); assert.equal(launches, 1)
})

for (const event of ['exit', 'error'] as const) test(`proxy ${event} rejects handshake immediately and closes resources`, async () => {
  const { CodexProxyTransport } = await import('../src/main/adapters/codexProxyTransport')
  const child = new Child(false, true)
  const transport = new CodexProxyTransport(child as any, () => {}, () => {})
  child.emit(event, event === 'exit' ? 1 : new Error('dead proxy'))
  await assert.rejects(transport.ready, /proxy|dead/)
  assert.equal((transport as any).closed, true)
  assert.throws(() => transport.send({}), /closed/)
  transport.close()
})

test('failed send removes pending request and timer', async () => {
  const child = new Child()
  const rpc = new Rpc(() => child as any, account)
  await rpc.init()
  ;(rpc as any).transport = { send() { throw new Error('closed socket') }, close() {} }
  await assert.rejects(rpc.call('thread/read', {}), /closed socket/)
  assert.equal((rpc as any).pending.size, 0)
  await rpc.close()
})

test('unsubscribe runs in parallel and close stops waiting after three seconds', async () => {
  const child = new Child(), rpc = new Rpc(() => child as any, account, '.', [], false, true)
  await rpc.init()
  ;(rpc as any).threads = new Set(['one', 'two'])
  const calls: string[] = []
  rpc.call = async (_method, params: any) => { calls.push(params.threadId); return new Promise(() => {}) }
  const started = Date.now()
  await rpc.close()
  assert.deepEqual(calls, ['one', 'two']); assert.ok(Date.now() - started < 4500); assert.equal(child.exitCode, 0)
})

test('fallback uses actual transport for session adoption and MCP configuration; remote menu resets', () => {
  const codex = readFileSync(path.join(__dirname, '../src/main/adapters/codex.ts'), 'utf8')
  assert.match(codex, /!rpc\.proxy && !forking/)
  assert.match(codex, /rpc\.proxy && opts\.mcpServers/)
  const chat = readFileSync(path.join(__dirname, '../src/renderer/src/components/ChatPanel.tsx'), 'utf8')
  assert.match(chat, /setSnapshot\(null\);[^\n]*setCodexRemoteOpen\(false\)/)
})

test('the installer defaults to the current user without elevation and does not launch Han-ul after installation', () => {
  const config = readFileSync(path.join(__dirname, '../electron-builder.yml'), 'utf8')
  assert.match(config, /requestedExecutionLevel: asInvoker/)
  assert.match(config, /perMachine: false/)
  assert.match(config, /runAfterFinish: false/)
})

test('failed handoff keeps remoteBeforeCli until successful retry', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'retry', 'codex')
    service.send(id, 'first'); await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: 'done' }); await waitFor(() => !service.snapshot(id).active)
    const state = (service as any).runningFor(id)
    state.remoteBeforeCli = true
    const handoff = (service as any).handoff.bind(service)
    ;(service as any).handoff = async () => { throw new Error('handoff failure') }
    service.switchLead(id, 'claude', 'default')
    await waitFor(() => !service.snapshot(id).switching)
    assert.equal(state.remoteBeforeCli, true)
    ;(service as any).handoff = handoff
    service.switchLead(id, 'claude', 'default')
    await waitFor(() => !!f.adapters.claude.sessions[0] && !service.snapshot(id).switching)
    assert.equal(f.adapters.claude.sessions[0].sent.length, 0)
    await waitFor(() => !service.snapshot(id).switching)
    assert.match(f.adapters.claude.opens[0].title ?? '', /^\d{2}\/\d{2} \d{2}:\d{2} 리드가 Claude로 전환되었습니다\.$/)
    assert.equal((service as any).runningFor(id).remoteBeforeCli, false)
  } finally { await f.cleanup() }
})

test('deleting conversation discards pending lead and never starts handoff', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'delete', 'codex')
    service.send(id, 'first'); await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    await service.orchestra.call(id, 'switch_lead', { provider: 'claude' })
    const state = (service as any).runningFor(id)
    ;(service as any).deleting.add(id)
    state.active = false
    ;(service as any).finishLeadRequest(id)
    assert.equal(f.adapters.claude.sessions.length, 0)
    await (service as any).forget(id)
    assert.equal(state.pendingLead, undefined)
    assert.equal(f.adapters.claude.sessions.length, 0)
  } finally { await f.cleanup() }
})

test('experimental initialization retry adopts own-server thread and sends MCP only in launch arguments', async () => {
  const { CodexAdapter } = await import('../src/main/adapters/codex')
  const { noCodexFeatures } = await import('../src/main/adapters/codexFeatures')
  const features = noCodexFeatures(); features.shapes.remoteControl = true
  const children: Child[] = [], commands: string[][] = []
  const spawn: SpawnCli = (_bin, args) => {
    const child = new Child(), respond = (child as any).respond.bind(child)
    ;(child as any).respond = (message: any) => {
      if (message.method === 'initialize' && message.params.capabilities?.experimentalApi) {
        child.sent.push(message)
        queueMicrotask(() => child.stdout.write(JSON.stringify({ id: message.id, error: { code: -32600, message: 'experimentalApi rejected' } }) + '\n'))
      } else respond(message)
    }
    commands.push(args); children.push(child); return child as any
  }
  const session = await new CodexAdapter(spawn, undefined, () => {}, undefined, async () => features).open({ acc: account, cwd: '.', role: 'lead', model: 'default', instructions: '', mcpServers: [{ name: 'hanul', url: 'http://127.0.0.1:1234/mcp' }] })
  try {
    assert.equal(children.length, 2)
    assert.ok(commands[1].some(arg => arg.includes('mcp_servers')))
    assert.equal(children[1].sent.find(message => message.method === 'thread/start').params.config, undefined)
    children[1].stdout.write(JSON.stringify({ method: 'thread/started', params: { thread: { id: 'adopted', source: 'cli', cwd: '.' } } }) + '\n')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(session.sessionId, 'adopted')
  } finally { await session.close() }
})
