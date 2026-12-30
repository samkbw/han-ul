import './helpers/i18n'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { McpSettings, claudeMcpStatus, codexMcpStatus, mcpAddArgs } from '../src/main/mcpSettings'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'
import { opensMcpSettings } from '../src/renderer/src/commandPalette'

const methods = ['mcpServerStatus/list', 'config/mcpServer/reload', 'config/value/write', 'config/batchWrite', 'mcpServer/oauth/login']
class Child extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null; signalCode = null
  stdin: Writable
  constructor(handle: (m: any) => any, readonly sent: any[]) {
    super()
    this.stdin = new Writable({ write: (chunk, _enc, done) => {
      const m = JSON.parse(String(chunk)); sent.push(m)
      queueMicrotask(() => {
        if (!m.id && m.type !== 'control_request') return
        try {
          const result = handle(m)
          this.stdout.write(JSON.stringify(m.type === 'control_request' ? { type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: result } } : { id: m.id, result }) + '\n')
        } catch (e) {
          this.stdout.write(JSON.stringify(m.type === 'control_request' ? { type: 'control_response', response: { request_id: m.request_id, subtype: 'error', error: String(e) } } : { id: m.id, error: { code: (e as { code?: number }).code, message: String(e) } }) + '\n')
        }
      }); done()
    } })
  }
  kill() { this.exitCode = 0; this.emit('exit', 0); this.stdout.end(); this.stderr.end(); return true }
}
function harness(provider: 'claude' | 'codex', schemaMethods = methods, idleMs?: number) {
  const sent: any[] = [], cli: string[][] = [], opened: string[] = [], children: Child[] = []
  let enabled = true, unavailable = '', failure = 'unknown method', authUrl = 'https://example.test/authorize'
  let authStatus = 'oAuth', autoComplete = true
  let openedBrowser!: () => void
  const browserOpened = new Promise<void>(resolve => { openedBrowser = resolve })
  const complete = (success: boolean, loginId = 'attempt') => {
    if (success && loginId === 'attempt') authStatus = 'oAuth'
    children.at(-1)!.stdout.write(JSON.stringify({ method: 'mcpServer/oauthLogin/completed', params: { name: 'echo', loginId, success } }) + '\n')
  }
  const spawn: SpawnCli = (_bin, args, account, cwd) => {
    assert.equal(account?.home, 'C:/isolated-mcp'); assert.equal(cwd, 'C:/isolated-project')
    const child = new Child(m => {
      const r = m.request ?? {}, method = m.method ?? r.subtype
      if (method === unavailable) throw Object.assign(new Error(failure), failure === 'unknown method' ? { code: -32601 } : {})
      if (method === 'mcp_status') return { mcpServers: [{ name: 'echo', status: enabled ? 'connected' : 'disabled', scope: 'local', tools: [{ name: 'ping' }] }] }
      if (method === 'mcpServerStatus/list') return m.params.cursor ? { data: [{ name: 'other', tools: {}, authStatus: 'notLoggedIn', toolsError: 'failure' }] } : { data: [{ name: 'echo', tools: { ping: {} }, authStatus }], nextCursor: 'next' }
      if (method === 'config/read') return { config: { mcp_servers: { echo: { enabled } } } }
      if (method === 'mcpServer/oauth/login') return { authorizationUrl: authUrl, loginId: 'attempt' }
      return {}
    }, sent)
    children.push(child)
    if (args[0] === 'mcp' || args.includes('generate-json-schema')) {
      cli.push(args)
      queueMicrotask(() => {
        let output = ''
        if (args.includes('generate-json-schema')) writeFileSync(path.join(args.at(-1)!, 'ClientRequest.json'), JSON.stringify(schemaMethods))
        else if (args[1] === '--help') output = 'Commands:\n add [options]\n remove [options]\n login [options]\n logout <name>'
        else if (args.includes('--help')) output = provider === 'claude' ? 'Transport type (stdio, sse, http). Configuration scope (local, user, or project)' : '-- <COMMAND> --url <URL>'
        child.stdout.write(output.slice(0, 30)); child.stdout.write(output.slice(30)); child.exitCode = 0; child.emit('close', 0)
      })
    }
    return child as unknown as ChildProcessWithoutNullStreams
  }
  const service = new McpSettings({ claude: new ClaudeAdapter(spawn), codex: new CodexAdapter(spawn) }, async url => {
    opened.push(url); openedBrowser()
    if (autoComplete) complete(true)
  }, spawn, idleMs)
  const acc = { id: 'isolated', name: 'isolated', provider, home: 'C:/isolated-mcp' }
  return { service, acc, cwd: 'C:/isolated-project', sent, cli, opened, children, fail: (method: string, message = 'unknown method') => { unavailable = method; failure = message }, auth: (url: string) => { authUrl = url },
    browserOpened, complete, deferLogin() { authStatus = 'notLoggedIn'; autoComplete = false }, resumeLogin() { autoComplete = true } }
}

test('MCP maps both official status responses including disabled, errors, tools and auth', () => {
  assert.deepEqual(claudeMcpStatus({ mcpServers: [{ name: 'x', status: 'needs-auth', scope: 'user', tools: [{ name: 'find' }], error: 'auth' }] })[0], { name: 'x', status: 'needs-auth', tools: ['find'], error: 'auth', auth: 'needs-auth', enabled: true, scope: 'user' })
  assert.deepEqual(claudeMcpStatus({ mcpServers: [{ name: 'a', status: 'connected', source: 'plugin' }, { name: 'b', status: 'connected', source: 'user' }] }).map(s => s.fromPlugin), [true, undefined])
  const mapped = codexMcpStatus([{ name: 'x', tools: { find: {} }, toolsError: 'error', authStatus: 'notLoggedIn' }], { off: { enabled: false } })
  assert.equal(codexMcpStatus([{ name: 'pending', tools: {}, authStatus: 'unknown', runtimeStatus: 'starting' }], {})[0].status, 'starting')
  assert.equal(mapped[0].error, 'error'); assert.deepEqual(mapped[0].tools, ['find']); assert.equal(mapped[0].auth, 'notLoggedIn'); assert.equal(mapped[1].status, 'disabled')
})
for (const provider of ['claude', 'codex'] as const) test(`${provider} uses official actions, account home and project cwd`, async () => {
  const h = harness(provider)
  try {
    const status = await h.service.status(h.acc, h.cwd)
    assert.deepEqual(status.actions.sort(), (provider === 'claude' ? ['add', 'login', 'logout', 'reconnect', 'remove', 'toggle'] : ['add', 'login', 'logout', 'reconnect', 'remove', 'save', 'toggle', 'uninstall']))
    assert.deepEqual(status.transports, provider === 'claude' ? ['stdio', 'sse', 'http'] : ['stdio', 'http'])
    assert.equal(status.servers[0].tools[0], 'ping')
    if (provider === 'codex') assert.equal(status.servers.length, 2)
    await h.service.action(h.acc, h.cwd, 'reconnect', 'echo')
    await h.service.action(h.acc, h.cwd, 'login', 'echo')
    await h.service.action(h.acc, h.cwd, 'logout', 'echo')
    await h.service.action(h.acc, h.cwd, 'add', 'new', { name: 'new', transport: 'stdio', target: 'node', args: ['echo.js', '--flag'], env: ['KEY=value'], ...(provider === 'claude' ? { scope: 'local' } : {}) })
    await h.service.action(h.acc, h.cwd, 'remove', 'echo')
    assert.ok(h.cli.some(args => args.join(' ') === (provider === 'claude' ? 'mcp add --transport stdio --scope local --env KEY=value new -- node echo.js --flag' : 'mcp add --env KEY=value new -- node echo.js --flag')))
    assert.ok(h.cli.some(args => args.join(' ') === (provider === 'claude' ? 'mcp remove echo --scope local' : 'mcp remove echo')))
    assert.ok(h.cli.some(args => args.join(' ') === 'mcp logout echo'))
    if (provider === 'claude') {
      assert.ok(h.sent.some(m => m.request?.subtype === 'mcp_reconnect' && m.request.serverName === 'echo'))
      assert.equal(h.sent.some(m => m.request?.subtype === 'mcp_toggle'), false)
      assert.ok(h.cli.some(args => args.join(' ') === 'mcp login echo'))
      assert.equal(h.sent.some(m => m.type === 'user'), false)
    } else {
      assert.ok(h.sent.some(m => m.method === 'config/mcpServer/reload' && m.params === null))
      assert.equal(h.sent.some(m => m.method === 'config/value/write'), false)
      assert.ok(h.sent.some(m => m.method === 'mcpServer/oauth/login' && m.params.name === 'echo'))
      assert.deepEqual(h.opened, ['https://example.test/authorize'])
    }
  } finally { await h.service.close(); assert.ok(h.children.every(c => c.exitCode === 0)) }
})
test('schema omissions hide actions and Codex status errors propagate', async () => {
  const h = harness('codex', ['mcpServerStatus/list'])
  try {
    const screen = await h.service.status(h.acc, h.cwd)
    for (const action of ['reconnect', 'login']) assert.equal(screen.actions.includes(action as any), false)
    h.fail('mcpServerStatus/list')
    await assert.rejects(h.service.status(h.acc, h.cwd), /unknown method/)
  } finally { await h.service.close() }
  const c = harness('claude')
  try {
    await c.service.status(c.acc, c.cwd); c.fail('mcp_reconnect')
    const result = await c.service.action(c.acc, c.cwd, 'reconnect', 'echo')
    assert.equal(result.actions.includes('reconnect'), false)
  } finally { await c.service.close() }
})
test('HTTP/SSE add arguments follow provider CLI and Claude /mcp opens settings before send', () => {
  assert.deepEqual(mcpAddArgs('claude', { name: 'x', transport: 'sse', target: 'https://example.test/sse', args: [], env: [], scope: 'project' }), ['mcp', 'add', '--transport', 'sse', '--scope', 'project', 'x', 'https://example.test/sse'])
  assert.deepEqual(mcpAddArgs('codex', { name: 'x', transport: 'http', target: 'https://example.test/mcp', args: [], env: [] }), ['mcp', 'add', 'x', '--url', 'https://example.test/mcp'])
  assert.equal(opensMcpSettings(' /mcp ', 'claude'), true)
  assert.equal(opensMcpSettings('/mcp', 'codex'), true)
  assert.equal(opensMcpSettings('/mcp extra', 'claude'), false)
  const source = readFileSync(new URL('../src/renderer/src/components/ChatPanel.tsx', import.meta.url), 'utf8')
  assert.ok(source.indexOf('opensMcpSettings(input, commandProvider)') < source.indexOf("api.invoke('chat.send'"))
  assert.ok(source.indexOf('{mcpOpen &&') < source.indexOf('<form className="composer"'))
  const ui = readFileSync(new URL('../src/renderer/src/components/McpPanel.tsx', import.meta.url), 'utf8')
  for (const action of ['add', 'remove', 'reconnect', 'login', 'logout']) assert.ok(ui.includes(`has('${action}')`))
})

test('closing an account releases its MCP process and the next read opens a fresh connection', async () => {
  const h = harness('claude')
  try {
    await h.service.status(h.acc, h.cwd)
    const previous = h.children.at(-1)!
    await h.service.closeAccount(h.acc.id)
    assert.equal(previous.exitCode, 0)
    await h.service.status(h.acc, h.cwd)
    assert.notEqual(h.children.at(-1), previous)
  } finally { await h.service.close() }
})

for (const provider of ['claude', 'codex'] as const) test(`${provider} panel toggle uses official control and handles errors`, async () => {
  const h = harness(provider)
  try {
    await h.service.status(h.acc, h.cwd)
    await h.service.action(h.acc, h.cwd, 'toggle', 'echo', false)
    if (provider === 'claude') assert.ok(h.sent.some(m => m.request?.subtype === 'mcp_toggle' && m.request.serverName === 'echo' && m.request.enabled === false))
    else {
      assert.deepEqual(h.sent.find(m => m.method === 'config/value/write').params, { keyPath: 'mcp_servers."echo".enabled', value: false, mergeStrategy: 'upsert', filePath: null, expectedVersion: null })
      assert.equal(h.sent.filter(m => m.method === 'config/mcpServer/reload').length, 1)
    }
    h.fail(provider === 'claude' ? 'mcp_toggle' : 'config/value/write')
    if (provider === 'claude') assert.equal((await h.service.action(h.acc, h.cwd, 'toggle', 'echo', true)).actions.includes('toggle'), false)
    else {
      await assert.rejects(h.service.action(h.acc, h.cwd, 'toggle', 'echo', true), /unknown method/)
      assert.ok((await h.service.status(h.acc, h.cwd)).actions.includes('toggle'))
    }
    assert.equal(h.sent.some(m => m.type === 'user' || m.method === 'turn/start'), false)
  } finally { await h.service.close() }
})
test('Codex saves changed fields and uninstalls through official batchWrite followed by reload', async () => {
  const h = harness('codex')
  try {
    await h.service.status(h.acc, h.cwd)
    await h.service.action(h.acc, h.cwd, 'save', 'echo', { name: 'echo', transport: 'stdio', target: 'node', args: [], env: [], config: { enabled: true, command: 'node', args: ['server.js'] } })
    assert.equal(h.sent.filter(m => m.method === 'mcpServerStatus/list' && !m.params.cursor).length, 2)
    const saved = h.sent.find(m => m.method === 'config/batchWrite').params
    assert.deepEqual(saved.edits, [{ keyPath: 'mcp_servers."echo"."command"', value: 'node', mergeStrategy: 'replace' }, { keyPath: 'mcp_servers."echo"."args"', value: ['server.js'], mergeStrategy: 'replace' }])
    await h.service.action(h.acc, h.cwd, 'uninstall', 'echo')
    assert.deepEqual(h.sent.filter(m => m.method === 'config/batchWrite').at(-1).params, { edits: [{ keyPath: 'mcp_servers."echo"', value: null, mergeStrategy: 'replace' }], filePath: null, expectedVersion: null })
    assert.equal(h.sent.filter(m => m.method === 'config/mcpServer/reload').length, 2)
    h.fail('config/batchWrite')
    await assert.rejects(h.service.action(h.acc, h.cwd, 'uninstall', 'echo'), /unknown method/)
    assert.ok((await h.service.status(h.acc, h.cwd)).actions.includes('uninstall'))
  } finally { await h.service.close() }
})

test('Claude preserves official transport config for clear-auth controls', () => {
  assert.deepEqual(claudeMcpStatus({ mcpServers: [{ name: 'remote', status: 'connected', config: { type: 'http', url: 'https://example.test/mcp' } }] })[0].config, { type: 'http', url: 'https://example.test/mcp' })
})

for (const [provider, action, method] of [['claude', 'toggle', 'mcp_toggle'], ['codex', 'toggle', 'config/value/write'], ['codex', 'save', 'config/batchWrite']] as const) test(`${provider} ${action} normal failure is shown and the action stays available`, async () => {
  const h = harness(provider)
  try {
    await h.service.status(h.acc, h.cwd)
    h.fail(method, 'disk full')
    const value = action === 'save' ? { name: 'echo', transport: 'stdio' as const, target: 'node', args: [], env: [], config: { command: 'x' } } : true
    await assert.rejects(h.service.action(h.acc, h.cwd, action, 'echo', value), /disk full/)
    h.fail('')
    const actions = (await h.service.status(h.acc, h.cwd)).actions
    assert.ok(actions.includes(action)); if (action === 'save') assert.ok(actions.includes('uninstall'))
  } finally { await h.service.close() }
})
test('Codex MCP login opens only http(s) authorization URLs', async () => {
  const h = harness('codex')
  try {
    await h.service.status(h.acc, h.cwd)
    h.auth('file:///C:/Windows/System32/calc.exe')
    await assert.rejects(h.service.action(h.acc, h.cwd, 'login', 'echo'), /http/)
    assert.deepEqual(h.opened, [])
    assert.ok((await h.service.status(h.acc, h.cwd)).actions.includes('login'))
  } finally { await h.service.close() }
})

test('Codex MCP login waits for the matching completion and refreshes only after success', async () => {
  const h = harness('codex')
  h.deferLogin()
  const countReads = () => h.sent.filter(m => m.method === 'mcpServerStatus/list' && !m.params.cursor).length
  try {
    assert.equal((await h.service.status(h.acc, h.cwd)).servers[0].auth, 'notLoggedIn')
    const login = h.service.action(h.acc, h.cwd, 'login', 'echo')
    await h.browserOpened
    h.complete(true, 'previous-attempt')
    await assert.rejects(h.service.action(h.acc, h.cwd, 'login', 'echo'), /진행 중/)
    assert.equal(countReads(), 1)
    h.complete(false)
    await assert.rejects(login, /완료하지 못했습니다/)
    assert.equal(countReads(), 1)
    h.resumeLogin()
    assert.equal((await h.service.action(h.acc, h.cwd, 'login', 'echo')).servers[0].auth, 'oAuth')
    assert.equal(countReads(), 2)
    assert.equal(h.opened.length, 2)
  } finally { await h.service.close() }
})

test('Codex MCP login releases a disconnected connection so authentication can be retried', async () => {
  const h = harness('codex')
  h.deferLogin()
  try {
    await h.service.status(h.acc, h.cwd)
    const login = h.service.action(h.acc, h.cwd, 'login', 'echo')
    await h.browserOpened
    h.children.at(-1)!.kill()
    await assert.rejects(login, /연결이 닫혀/)
    await h.service.status(h.acc, h.cwd)
    h.resumeLogin()
    assert.equal((await h.service.action(h.acc, h.cwd, 'login', 'echo')).servers[0].auth, 'oAuth')
  } finally { await h.service.close() }
})
test('idle MCP processes close and reopen on demand', async () => {
  const h = harness('claude', methods, 30)
  try {
    await h.service.status(h.acc, h.cwd)
    const first = h.children.at(-1)!
    await new Promise(r => setTimeout(r, 120))
    assert.equal(first.exitCode, 0)
    await h.service.status(h.acc, h.cwd)
    assert.notEqual(h.children.at(-1), first)
  } finally { await h.service.close() }
  assert.ok(h.children.every(c => c.exitCode === 0))
})

test('reopening during MCP login reads independently even if the login fails', async () => {
  const h = harness('codex')
  h.deferLogin()
  try {
    const login = h.service.action(h.acc, h.cwd, 'login', 'echo')
    await h.browserOpened
    const status = await h.service.status(h.acc, h.cwd)
    h.complete(false)
    await assert.rejects(login, /완료하지 못했습니다/)
    assert.deepEqual(h.service.screens.peek(h.acc, h.cwd), status)
  } finally { await h.service.close() }
})
