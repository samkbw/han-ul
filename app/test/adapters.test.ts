import './helpers/i18n'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { ClaudeAdapter, onClaudeBackgroundChanged } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import { endChildren, spawnCli, type SpawnCli } from '../src/main/adapters/process'
import type { Account, AiEvent, OpenOptions, PermissionRequest } from '../src/main/adapters/types'
import { PermissionQueue } from '../src/main/permission'
import path from 'node:path'
import { hiddenConsoleOptions, hiddenConsoleBootstrap, ensureHiddenConsole } from '../src/main/adapters/console'
import { runInNewContext } from 'node:vm'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'

test('CLI spawn options inherit the console and retain stdio pipes', () => {
  const env = { TEST: 'yes' }
  assert.deepEqual(hiddenConsoleOptions({ cwd: '한글', env, stdio: 'pipe' }, 'win32'),
    { cwd: '한글', env, windowsHide: false, stdio: 'pipe' })
  const stdio: any = ['pipe', 'pipe', 'pipe', 'ipc']
  assert.equal(hiddenConsoleOptions({ stdio }, 'win32').stdio, stdio)
  assert.deepEqual(hiddenConsoleOptions({ stdio: 'pipe' }, 'linux'),
    { windowsHide: true, stdio: 'pipe' })
})

test('GUI npm wrapper attaches to its parent console before loading the CLI', () => {
  let attached: number | undefined
  runInNewContext(hiddenConsoleBootstrap(), { require: () => ({ load: (name: string) => {
    assert.equal(name, 'kernel32.dll')
    return { func: (signature: string) => {
      assert.equal(signature, 'bool __stdcall AttachConsole(uint32_t)')
      return (parent: number) => { attached = parent; return true }
    } }
  } }) })
  assert.equal(attached, 0xffffffff)
  assert.throws(() => runInNewContext(hiddenConsoleBootstrap(), { require: () => ({ load: () => ({ func: () => () => false }) }) }), /Cannot attach CLI console/)
})

test('console allocation is skipped outside Windows, retried after failure, and initialized once', () => {
  let calls = 0
  ensureHiddenConsole('linux', () => { throw new Error('unexpected allocation') })
  assert.throws(() => ensureHiddenConsole('win32', () => { throw new Error('allocation failed') }), /allocation failed/)
  ensureHiddenConsole('win32', () => { calls++ })
  ensureHiddenConsole('win32', () => { calls++ })
  assert.equal(calls, 1)
})

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: string | null = null
  sent: any[] = []
  onWrite: (message: any) => void = () => undefined
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    for (const line of String(chunk).trim().split('\n')) {
      const message = JSON.parse(line)
      this.sent.push(message)
      queueMicrotask(() => this.onWrite(message))
    }
    done()
  } })
  emitMessage(message: unknown): void { this.stdout.write(JSON.stringify(message) + '\n') }
  exit(code = 0): void {
    this.exitCode = code
    this.emit('exit', code, null)
    this.stdout.end(); this.stderr.end()
    this.emit('close', code, null)
  }
  kill(): boolean { this.exit(); return true }
  asChild(): ChildProcessWithoutNullStreams { return this as unknown as ChildProcessWithoutNullStreams }
}

const tick = () => new Promise<void>(resolve => setImmediate(resolve))
async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'CLI 응답이 2초 안에 도착해야 합니다.')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}
const collect = async (stream: AsyncIterable<AiEvent>) => {
  const events: AiEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}
const account = (provider: 'claude' | 'codex'): Account => ({ id: 'account', provider, name: '시험', home: `C:\\사용자\\.${provider}` })
const options = (provider: 'claude' | 'codex', extra: Partial<OpenOptions> = {}): OpenOptions => ({
  acc: account(provider), cwd: 'C:\\한글 프로젝트', role: 'lead', instructions: 'LEAD rules', ...extra
})

function claudeFixture() {
  const child = new FakeChild()
  const launches: { bin: string; args: string[]; cwd?: string }[] = []
  const spawn: SpawnCli = (bin, args, _acc, cwd) => { launches.push({ bin, args, cwd }); return child.asChild() }
  return { child, launches, adapter: new ClaudeAdapter(spawn) }
}

function codexFixture() {
  const child = new FakeChild()
  const launches: { bin: string; args: string[]; cwd?: string }[] = []
  const spawn: SpawnCli = (bin, args, _acc, cwd) => { launches.push({ bin, args, cwd }); return child.asChild() }
  child.onWrite = m => {
    if (m.method === 'initialize') child.emitMessage({ id: m.id, result: {} })
    if (m.method === 'thread/start' || m.method === 'thread/resume') child.emitMessage({ id: m.id, result: { thread: { id: m.params.threadId ?? 'thread-1' } } })
    if (m.method === 'thread/inject_items') child.emitMessage({ id: m.id, result: {} })
    if (m.method === 'turn/start') child.emitMessage({ id: m.id, result: { turn: { id: 'turn-1' } } })
    if (m.method === 'turn/interrupt') child.emitMessage({ id: m.id, result: {} })
    if (m.method === 'model/list') child.emitMessage({ id: m.id, result: { data: [{ model: 'account-model', isDefault: true }, { model: 'hidden-model', hidden: true }] } })
    if (m.method === 'account/rateLimits/read') child.emitMessage({ id: m.id, result: { rateLimits: { primary: { usedPercent: 12, resetsAt: 99 }, planType: 'free' } } })
  }
  return { child, launches, spawn, adapter: new CodexAdapter(spawn) }
}

test('MCP configs are launch options for both CLIs; child thread completion does not end the lead turn', async () => {
  const server = { name: 'hanul', url: 'http://127.0.0.1:1234/test' }
  const claude = claudeFixture()
  await claude.adapter.open(options('claude', { mcpServers: [server] }))
  // Claude: --mcp-config waits for every MCP server, so the bridge goes in as a plugin folder
  assert.ok(!claude.launches[0].args.includes('--mcp-config'))
  const index = claude.launches[0].args.indexOf('--plugin-dir')
  assert.deepEqual(JSON.parse(readFileSync(path.join(claude.launches[0].args[index + 1], '.mcp.json'), 'utf8')), { mcpServers: { hanul: { type: 'http', url: server.url } } })
  claude.child.exit()
  const codex = codexFixture()
  const session = await codex.adapter.open(options('codex', { mcpServers: [server] }))
  assert.ok(codex.launches[0].args.includes('mcp_servers.hanul={"url"="http://127.0.0.1:1234/test"}'))
  const stream = collect(session.send('Use a subagent.'))
  await tick()
  codex.child.emitMessage({ method: 'item/agentMessage/delta', params: { threadId: 'child', itemId: 'child-message', delta: 'child text' } })
  codex.child.emitMessage({ method: 'turn/completed', params: { threadId: 'child', turn: { id: 'child-turn' } } })
  codex.child.emitMessage({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', itemId: 'parent-message', delta: 'parent text' } })
  codex.child.emitMessage({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
  assert.deepEqual(await stream, [{ t: 'text', id: 'parent-message', delta: 'parent text' }, { t: 'done', text: 'parent text' }])
  codex.child.exit()
})

test('Windows sandbox failure is reported once without changing the official sandbox policy', async () => {
  const root = path.resolve(__dirname, '../.tmp-test'); mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(path.join(root, 'sandbox-fallback-'))
  try {
    const file = path.join(dir, 'sandbox-fallback.json')
    const saved = JSON.stringify([`${account('codex').id}:${account('codex').home}`])
    writeFileSync(file, saved)
    const fixture = codexFixture()
    const adapter = new CodexAdapter(fixture.spawn, path.join(dir, 'codex-features.json'))
    const session = await adapter.open(options('codex'))
    const result = collect(session.send('list')); await tick()
    fixture.child.emitMessage({ method: 'item/completed', params: { item: { type: 'commandExecution', status: 'failed', aggregatedOutput: 'Failed to create unified exec process: CreateProcessWithLogonW failed: 1385' } } })
    const message = 'CreateProcessWithLogonW failed: 1385'
    fixture.child.emitMessage({ method: 'turn/completed', params: { turn: { status: 'failed', error: { message } } } })
    assert.equal((await result).find(e => e.t === 'error')?.message, message)
    const turns = fixture.child.sent.filter(m => m.method === 'turn/start')
    assert.equal(turns.length, 1)
    assert.equal('sandboxPolicy' in turns[0].params, false)
    assert.equal('sandbox' in fixture.child.sent.find(m => m.method === 'thread/start').params, false)
    assert.equal(readFileSync(file, 'utf8'), saved)
    await session.close()
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('Codex leaves native policy and sandbox unset, separates items, and persists only the official amendment', async () => {
  const { child, adapter } = codexFixture()
  const session = await adapter.open(options('codex'))
  const params = child.sent.find(m => m.method === 'thread/start' && !m.params.ephemeral).params
  assert.equal('approvalPolicy' in params, false)
  assert.equal('sandbox' in params, false)
  const seen: PermissionRequest[] = []
  session.onPermission(async request => { seen.push(request); return 'always' })
  child.emitMessage({ id: 90, method: 'item/commandExecution/requestApproval', params: { command: 'npm test', proposedExecpolicyAmendment: ['npm', 'test'] } })
  await tick()
  assert.equal(seen[0].accountName, '시험')
  assert.equal(seen[0].canAlwaysAllow, true)
  assert.deepEqual(child.sent.at(-1).result, { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] } } })
  const result = collect(session.send('test')); await tick()
  for (const [itemId, delta] of [['a', 'hello'], ['a', '!'], ['b', '[file](hello.txt)']]) child.emitMessage({ method: 'item/agentMessage/delta', params: { itemId, delta } })
  child.emitMessage({ method: 'turn/completed', params: { turn: {} } })
  const events = await result
  // 답 조각은 공식 항목 id로 나뉜다(합치지 않는다)
  assert.deepEqual(events.filter(e => e.t === 'text').map(e => [e.id, e.delta]), [['a', 'hello'], ['a', '!'], ['b', '[file](hello.txt)']])
  assert.equal(events.find(e => e.t === 'done')?.text, 'hello!\n[file](hello.txt)')
  await session.close()
})

test('Codex restores the initial official approval policy and exposes queued-turn start rejection', async () => {
  const { child, adapter } = codexFixture()
  const original = child.onWrite
  let rejectStart = false
  child.onWrite = m => {
    if (m.method === 'thread/start') child.emitMessage({ id: m.id, result: { thread: { id: 'thread-1' }, approvalPolicy: 'on-request' } })
    else if (m.method === 'turn/start' && rejectStart) child.emitMessage({ id: m.id, error: { code: -32603, message: 'cannot start' } })
    else original(m)
  }
  const session = await adapter.open(options('codex'))
  try {
    for (const [selected, sent] of [['never', 'never'], ['', 'on-request']]) {
      await session.setPermissionMode?.(selected)
      const events = collect(session.send('work'))
      await session.waitForTurnStart?.()
      assert.equal(child.sent.filter(m => m.method === 'turn/start').at(-1)?.params.approvalPolicy, sent)
      child.emitMessage({ method: 'turn/completed', params: { turn: {} } })
      await events
    }
    rejectStart = true
    const events = collect(session.send('next'))
    await assert.rejects(session.waitForTurnStart!(), /cannot start/)
    assert.equal((await events)[0]?.t, 'error')
  } finally { await session.close() }
})

test('Claude separates text blocks while retaining streamed token boundaries', async () => {
  const { child, adapter } = claudeFixture()
  const session = await adapter.open(options('claude'))
  const result = collect(session.send('test')); await tick()
  child.emitMessage({ type: 'assistant', uuid: 'u1', message: { id: 'm1', content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] } })
  child.emitMessage({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm2' } } })
  child.emitMessage({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } })
  for (const text of ['th', 'ree']) child.emitMessage({ type: 'stream_event', event: { delta: { type: 'text_delta', text } } })
  child.emitMessage({ type: 'assistant', uuid: 'u2', message: { id: 'm2', content: [{ type: 'text', text: 'three' }] } })
  child.emitMessage({ type: 'result', result: 'three' })
  const events = await result
  // 조각은 message.id(m2)로, 완성된 답은 기록 uuid로 그 조각을 바꾼다
  assert.deepEqual(events.filter(e => e.t === 'text').map(e => [e.id, e.delta]), [['m2', 'th'], ['m2', 'ree']])
  assert.deepEqual(events.filter(e => e.t === 'reply'), [
    { t: 'reply', id: 'u1', replaces: 'm1', text: 'one' },
    { t: 'reply', id: 'u1:1', replaces: 'm1:text:1', text: 'two' },
    { t: 'reply', id: 'u2', replaces: 'm2', text: 'three' }
  ])
  assert.equal(events.find(e => e.t === 'done')?.text, 'one\ntwo\nthree')
  await session.close()
})

test('official status output distinguishes logged-in and logged-out accounts without invoking login', async () => {
  const fakeAccount = (provider: 'claude' | 'codex') => ({ ...account(provider), home: path.resolve(__dirname, '../.tmp-test/fake-cli-homes', provider) })
  for (const [provider, text, code, expected] of [
    ['claude', '{"loggedIn":false}', 0, 'logged_out'], ['claude', '{"loggedIn":true}', 0, 'ok'],
    ['claude', 'Not logged in', 1, 'logged_out'], ['codex', 'Logged in using ChatGPT', 0, 'ok'],
    ['codex', 'Not logged in', 1, 'logged_out']
  ] as const) {
    const spawn: SpawnCli = (_bin, args, acc) => {
      assert.deepEqual(args, provider === 'claude' ? ['auth', 'status'] : ['app-server'])
      assert.equal(acc?.home, fakeAccount(provider).home)
      const child = new FakeChild()
      if (provider === 'codex') child.onWrite = m => {
        if (m.id !== undefined) child.emitMessage({ id: m.id, result: m.method === 'account/read' ? { account: code === 0 ? { type: 'chatgpt' } : null } : {} })
      }
      else queueMicrotask(() => { child.stdout.write(text); child.exit(code) })
      return child.asChild()
    }
    const adapter = provider === 'claude' ? new ClaudeAdapter(spawn) : new CodexAdapter(spawn)
    assert.equal(await adapter.loginStatus(fakeAccount(provider)), expected)
  }
})

test('Claude rate limit event refreshes official get_usage once, caches timestamps, and isolates accounts', async () => {
  let launches = 0, getUsage = 0
  const spawn: SpawnCli = () => {
    launches++
    const child = new FakeChild()
    child.onWrite = m => {
      if (m.type === 'control_request' && m.request.subtype === 'initialize') child.emitMessage({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: { account: { email: 'a@b.c', apiProvider: 'firstParty' } } } })
      if (m.type === 'control_request' && m.request.subtype === 'get_usage') {
        getUsage++
        // 시작 확인에서 못 읽었을 때만 메시지로 읽는 예전 방법을 쓴다
        const startup = launches % 2 === 1
        child.emitMessage({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: startup ? {} : { rate_limits: {
          five_hour: { utilization: 42, resets_at: '2026-11-15T12:10:00Z' }, seven_day: { utilization: 17, resets_at: null } } } } })
      }
      if (m.type !== 'user') return
      // 이벤트 숫자(비공식)는 무시하고 신호로만 쓴다. 두 번 와도 공식 조회는 한 번
      child.emitMessage({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' }, unifiedWindows: { five_hour: { utilization: 0.99 } } })
      child.emitMessage({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day' } })
      child.emitMessage({ type: 'result', result: 'ok' })
    }
    return child.asChild()
  }
  const adapter = new ClaudeAdapter(spawn)
  const acc = { ...account('claude'), home: path.resolve(__dirname, '../.tmp-test/fake-cli-homes/claude') }
  const first = await adapter.readUsage(acc), second = await adapter.readUsage(acc)
  assert.equal(first, second); assert.equal(launches, 2); assert.equal(getUsage, 2); assert.ok(first.checkedAt > 0)
  assert.deepEqual(first.windows, [{ label: 'five_hour', key: 'five_hour', percent: 42, resetsAt: Date.parse('2026-11-15T12:10:00Z') / 1000 }, { label: 'seven_day', key: 'seven_day', percent: 17 }])
  await adapter.readUsage({ ...acc, id: 'different-account' }); assert.equal(launches, 4)
})

test('Codex usage parses primary and weekly reset times', async () => {
  const { child, adapter } = codexFixture(), previous = child.onWrite
  child.onWrite = m => {
    if (m.method === 'account/rateLimits/read') child.emitMessage({ id: m.id, result: { rateLimits: {
      primary: { usedPercent: 37, resetsAt: 1795453916, windowDurationMins: 300 }, secondary: { usedPercent: 9, resetsAt: 1795671818, windowDurationMins: 10080 }, planType: 'plus'
    } } })
    else previous(m)
  }
  const usage = await adapter.readUsage(account('codex'))
  assert.deepEqual(usage.windows, [{ label: '5시간', minutes: 300, percent: 37, resetsAt: 1795453916 }, { label: '7일', minutes: 10080, percent: 9, resetsAt: 1795671818 }])
})

test('Codex free account monthly window is not shown as a five-hour limit', async () => {
  const { child, adapter } = codexFixture(), previous = child.onWrite
  child.onWrite = m => {
    if (m.method === 'account/rateLimits/read') child.emitMessage({ id: m.id, result: { rateLimits: {
      primary: { usedPercent: 3, windowDurationMins: 43200 }, planType: 'free'
    } } })
    else previous(m)
  }
  assert.equal((await adapter.readUsage(account('codex'))).windows[0].label, '30일')
})

test('Claude parses split stream lines, skips unknown messages, preserves one process over turns', async () => {
  const { child, adapter, launches } = claudeFixture()
  child.onWrite = m => {
    if (m.type === 'control_request' && m.request.subtype === 'get_usage') child.emitMessage({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: { rate_limits: { five_hour: { utilization: 25 } } } } })
  }
  const session = await adapter.open(options('claude', { instructionsFile: 'C:\\앱 데이터\\rules.txt' }))
  const first = collect(session.send('hello'))
  await tick()
  child.stdout.write('{"type":"system","subtype":"init","session_id":"claude-1"')
  child.stdout.write(',"mcp_servers":[{"name":"signin","status":"needs-auth"},{"name":"offline","status":"failed"}]}\n')
  child.emitMessage({ type: 'future_message', version: 900 })
  child.emitMessage({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg-1' } } })
  child.emitMessage({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'h' } } })
  child.emitMessage({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'i' } } })
  child.emitMessage({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', name: 'Read' }] } })
  child.emitMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read-1', is_error: false }] } })
  child.emitMessage({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.9, resetsAt: 99 } })
  await tick()
  child.emitMessage({ type: 'result', session_id: 'claude-1', result: 'hi' })
  const events = await first
  assert.deepEqual(events.filter(e => e.t === 'notice' && e.kind === 'mcp/status'), [
    { t: 'notice', kind: 'mcp/status', label: 'MCP', text: '인증이 필요한 MCP 서버가 1개 있습니다. /mcp에서 확인하세요.' }
  ])
  assert.equal(events.filter(e => e.t === 'text').map(e => e.delta).join(''), 'hi')
  assert.deepEqual(events.filter(e => e.t === 'tool').map(e => e.phase), ['start', 'end'])
  assert.equal(events.find(e => e.t === 'usage')?.usage.windows[0].percent, 25)
  assert.deepEqual(events.at(-1), { t: 'done', text: 'hi' })
  assert.equal(session.sessionId, 'claude-1')
  const second = collect(session.send('again'))
  await tick()
  child.emitMessage({ type: 'assistant', uuid: 'u-again', message: { id: 'm-again', content: [{ type: 'text', text: 'again' }] } })
  child.emitMessage({ type: 'result', result: 'again' })
  // 조각 없이 완성된 답만 오면 기록 uuid의 reply 하나로 보인다
  const secondEvents = await second
  assert.deepEqual(secondEvents.filter(e => e.t === 'reply'), [{ t: 'reply', id: 'u-again', replaces: 'm-again', text: 'again' }])
  assert.equal(secondEvents.some(e => e.t === 'notice' && e.kind === 'mcp/status'), false)
  assert.equal(launches.length, 1)
  assert.equal(launches[0].cwd, 'C:\\한글 프로젝트')
  assert.ok(launches[0].args.includes('--permission-prompt-tool'))
  assert.ok(launches[0].args.includes('stdio'))
  assert.ok(launches[0].args.includes('C:\\앱 데이터\\rules.txt'))
  assert.deepEqual(child.sent.filter(m => m.type === 'user').map(m => m.message.content), ['hello', 'again'])
  await session.close()
})

test('Claude prompt suggestion arrives after the result without keeping the turn open', async () => {
  const { child, adapter, launches } = claudeFixture()
  const session = await adapter.open(options('claude'))
  const suggestions: string[] = []
  session.onPromptSuggestion?.(value => suggestions.push(value))
  const turn = collect(session.send('hello'))
  await tick()
  child.emitMessage({ type: 'result', result: 'hi' })
  assert.deepEqual(await turn, [{ t: 'done', text: 'hi' }])
  child.emitMessage({ type: 'prompt_suggestion', suggestion: '다음 단계 보여줘' })
  child.emitMessage({ type: 'prompt_suggestion', suggestion: '중복 제안' })
  assert.deepEqual(suggestions, ['다음 단계 보여줘'])
  assert.ok(launches[0].args.includes('--prompt-suggestions'))
  await session.close()
})

test('Claude keeps the last official usage when get_usage gives no windows after a rate limit event', async () => {
  const { child, adapter } = claudeFixture()
  let answer: object = { rate_limits: { five_hour: { utilization: 25 } } }
  child.onWrite = m => {
    if (m.type === 'control_request' && m.request.subtype === 'initialize') child.emitMessage({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: {} } })
    if (m.type === 'control_request' && m.request.subtype === 'get_usage') child.emitMessage({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: answer } })
  }
  const session = await adapter.open(options('claude'))
  try {
    const stream = collect(session.send('usage')); await tick()
    child.emitMessage({ type: 'rate_limit_event', rate_limit_info: {} }); await tick()
    answer = { rate_limits: { five_hour: { utilization: null } } }
    child.emitMessage({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.5 } }); await tick()
    child.emitMessage({ type: 'result', result: 'ok' })
    const events = await stream
    assert.equal(events.filter(e => e.t === 'usage').length, 1)
    assert.deepEqual((await adapter.readUsage(account('claude'))).windows, [{ label: 'five_hour', key: 'five_hour', percent: 25 }])
  } finally { await session.close() }
})

for (const answer of ['allow', 'deny'] as const) {
  test(`Claude replies to permission with exact ${answer} format and resumes stored session`, async () => {
    const { child, adapter, launches } = claudeFixture()
    const session = await adapter.open(options('claude', { resumeId: 'stored-claude' }))
    const seen: PermissionRequest[] = []
    session.onPermission(async request => { seen.push(request); return answer })
    const input = { file_path: 'C:\\한글 프로젝트\\test.txt', content: 'x' }
    child.emitMessage({ type: 'control_request', request_id: 'permission-1', request: { subtype: 'can_use_tool', tool_name: 'Write', input } })
    await tick()
    assert.equal(seen[0].kind, 'file')
    assert.equal(seen[0].sessionId, 'stored-claude')
    assert.deepEqual(child.sent.at(-1), { type: 'control_response', response: {
      subtype: 'success', request_id: 'permission-1', response: answer === 'allow'
        ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Denied by host app' }
    } })
    assert.equal(launches[0].args[launches[0].args.indexOf('--resume') + 1], 'stored-claude')
    await session.close()
  })
}

test('app shutdown ends a Claude worker that never responds to stop_task within the existing grace period', async () => {
  const program = `
    const readline = require('node:readline').createInterface({ input: process.stdin })
    readline.on('line', line => {
      const message = JSON.parse(line)
      if (message.type === 'user') console.log(JSON.stringify({
        type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'shell' }]
      }))
      if (message.request?.subtype === 'stop_task') console.error('stop requested')
    })
    readline.on('close', () => console.error('stdin closed'))
  `
  let child!: ChildProcessWithoutNullStreams
  const adapter = new ClaudeAdapter(() => {
    child = spawnCli(process.execPath, ['-e', program])
    return child
  })
  const session = await adapter.open({ acc: { id: 'test', home: process.cwd(), name: 'Claude', provider: 'claude' },
    cwd: process.cwd(), role: 'worker', instructions: '' })
  let output = ''
  child.stderr.on('data', data => { output += String(data) })
  const turn = session.send('test')[Symbol.asyncIterator]()
  const reading = turn.next()
  try {
    await new Promise<void>(resolve => onClaudeBackgroundChanged(session, resolve))
    const started = performance.now()
    let killAt = 0
    const kill = child.kill.bind(child)
    child.kill = signal => { killAt = performance.now() - started; return kill(signal) }
    await endChildren()
    await session.close('app quit')
    // stop_task 응답 제한(10초)까지 기다리지 않고 3초 유예 뒤에 끝낸다.
    assert.ok(killAt >= 3000 && killAt < 10_000, String(killAt))
    assert.match(output, /stop requested/)
    assert.doesNotMatch(output, /stdin closed/)
    assert.equal(session.alive!(), false)
    await reading
  } finally { await session.close() }
})

test('Claude defaults to deny without handler and reports process exit during turn', async () => {
  const { child, adapter } = claudeFixture()
  const session = await adapter.open(options('claude'))
  child.emitMessage({ type: 'control_request', request_id: 'default', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'test' } } })
  await tick()
  assert.equal(child.sent.at(-1).response.response.behavior, 'deny')
  const result = collect(session.send('hello'))
  await tick()
  child.exit(9)
  const events = await result
  assert.equal(events.at(-1)?.t, 'error')
  assert.equal(events.find(e => e.t === 'error')?.code, 'process')
})

test('Codex initializes, streams notifications, skips unknown notifications and resumes thread', async () => {
  const { child, adapter, launches } = codexFixture()
  const session = await adapter.open(options('codex', { resumeId: 'stored-thread' }))
  const thread = child.sent.find(m => m.method === 'thread/resume')
  assert.equal(session.sessionId, 'stored-thread')
  assert.deepEqual(thread.params, { threadId: 'stored-thread', excludeTurns: true, cwd: 'C:\\한글 프로젝트', developerInstructions: 'LEAD rules' }, '이어 열 때 지난 턴을 받지 않는다(기록은 thread/turns/list로 읽음)')
  assert.ok(child.sent.some(m => m.method === 'initialized'))
  const result = collect(session.send('hello'))
  await tick()
  child.emitMessage({ method: 'future/notification', params: {} })
  child.emitMessage({ method: 'item/agentMessage/delta', params: { itemId: 'msg-a', delta: 'h' } })
  child.emitMessage({ method: 'item/agentMessage/delta', params: { itemId: 'msg-a', delta: 'i' } })
  child.emitMessage({ method: 'item/started', params: { item: { type: 'commandExecution', command: 'npm test' } } })
  child.emitMessage({ method: 'item/completed', params: { item: { type: 'commandExecution', command: 'npm test', status: 'completed' } } })
  child.emitMessage({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 10 }, planType: 'free' } } })
  const tokenUsage = { last: { totalTokens: 32768 }, total: { totalTokens: 100000 }, modelContextWindow: 131072 }
  child.emitMessage({ method: 'thread/tokenUsage/updated', params: { threadId: 'worker', turnId: 'turn-1', tokenUsage } })
  child.emitMessage({ method: 'thread/tokenUsage/updated', params: { threadId: 'stored-thread', turnId: 'turn-1', tokenUsage: { ...tokenUsage, modelContextWindow: null } } })
  child.emitMessage({ method: 'thread/tokenUsage/updated', params: { threadId: 'stored-thread', turnId: 'turn-1', tokenUsage } })
  child.emitMessage({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })
  const events = await result
  assert.equal(events.filter(e => e.t === 'text').map(e => e.delta).join(''), 'hi')
  assert.deepEqual(events.at(-1), { t: 'done', text: 'hi', turnStatus: 'completed' })
  assert.deepEqual(events.filter(e => e.t === 'tool').map(e => e.phase), ['start', 'end'])
  assert.equal(events.find(e => e.t === 'usage')?.usage.plan, 'free')
  assert.deepEqual(events.filter(e => e.t === 'context'), [{ t: 'context', context: { usedTokens: 32768, maxTokens: 131072 } }])
  { const { clientUserMessageId, ...params } = child.sent.find(m => m.method === 'turn/start').params; assert.equal(typeof clientUserMessageId, 'string'); assert.deepEqual(params, { threadId: 'stored-thread', input: [{ type: 'text', text: 'hello', text_elements: [] }], summary: 'auto' }) }
  assert.equal(launches.length, 1)
  assert.equal(launches[0].cwd, 'C:\\한글 프로젝트')
  await session.close()
})

test('Claude reads an official context summary and tolerates unsupported CLIs', async () => {
  const { child, adapter } = claudeFixture()
  let supported = true
  let categories: { name: string; tokens: number }[] | undefined = [{ name: 'Runtime category', tokens: 123 }]
  child.onWrite = m => {
    if (m.type !== 'control_request') return
    const reply = (response: object) => child.emitMessage({ type: 'control_response', response: { request_id: m.request_id, ...response } })
    if (m.request.subtype === 'initialize') reply({ subtype: 'success', response: {} })
    if (m.request.subtype === 'get_context_usage') {
      assert.equal(m.request.detail, 'summary')
      reply(supported ? { subtype: 'success', response: { totalTokens: 18000, rawMaxTokens: 200000, maxTokens: 1000000, percentage: 9, categories } }
        : { subtype: 'error', error: 'Unsupported control request' })
    }
  }
  const session = await adapter.open(options('claude'))
  assert.deepEqual(await session.readContext?.(), { usedTokens: 18000, maxTokens: 200000, breakdown: { totalTokens: 18000, maxTokens: 1000000, percentage: 9, categories: [{ name: "Runtime category", tokens: 123 }] } })
  categories = undefined
  assert.deepEqual(await session.readContext?.(), { usedTokens: 18000, maxTokens: 200000 })
  supported = false
  assert.equal(await session.readContext?.(), undefined)
  await session.close()
})

for (const answer of ['allow', 'deny'] as const) {
  test(`Codex returns exact command, file, and permissions ${answer} responses`, async () => {
    const { child, adapter } = codexFixture()
    const session = await adapter.open(options('codex'))
    const seen: PermissionRequest[] = []
    session.onPermission(async request => { seen.push(request); return answer })
    const permissions = { fileSystem: { write: ['C:\\한글 프로젝트'] } }
    child.emitMessage({ id: 'approve-command', method: 'item/commandExecution/requestApproval', params: { command: 'echo hi' } })
    child.emitMessage({ id: 'approve-file', method: 'item/fileChange/requestApproval', params: { changes: { 'test.txt': 'x' } } })
    child.emitMessage({ id: 'approve-permissions', method: 'item/permissions/requestApproval', params: { permissions } })
    await tick()
    assert.deepEqual(child.sent.find(m => m.id === 'approve-command'), { id: 'approve-command', result: { decision: answer === 'allow' ? 'accept' : 'decline' } })
    assert.deepEqual(child.sent.find(m => m.id === 'approve-file'), { id: 'approve-file', result: { decision: answer === 'allow' ? 'accept' : 'decline' } })
    assert.deepEqual(child.sent.find(m => m.id === 'approve-permissions'), { id: 'approve-permissions', result: { permissions: answer === 'allow' ? permissions : {}, scope: 'turn' } })
    assert.deepEqual(seen.map(r => r.kind), ['command', 'file', 'other'])
    await session.close()
  })
}

test('Codex defaults to deny and reports process exit during turn', async () => {
  const { child, adapter } = codexFixture()
  const session = await adapter.open(options('codex'))
  child.emitMessage({ id: 50, method: 'item/commandExecution/requestApproval', params: { command: 'echo hi' } })
  await tick()
  assert.deepEqual(child.sent.find(m => m.id === 50), { id: 50, result: { decision: 'decline' } })
  const result = collect(session.send('hello'))
  await tick()
  child.exit(4)
  const events = await result
  assert.equal(events.at(-1)?.t, 'error')
  assert.equal(events.find(e => e.t === 'error')?.code, 'process')
})

test('Codex approvals preserve the official command, file, and MCP item fields', async () => {
  const { child, adapter } = codexFixture()
  const session = await adapter.open(options('codex'))
  try {
    const seen: PermissionRequest[] = []
    session.onPermission(async request => { seen.push(request); return 'allow' })
    const entries = [
      { type: 'commandExecution', command: 'npm test', cwd: 'C:/work' },
      { type: 'fileChange', changes: [{ path: 'note.txt', kind: { type: 'update' }, diff: '-old\n+new' }] },
      { type: 'mcpToolCall', server: 'computer-use', tool: 'observe', arguments: { window: 17 } }
    ]
    entries.forEach(({ type, ...item }, index) => {
      child.emitMessage({ method: 'item/started', params: { item: { id: type, type, ...item } } })
      child.emitMessage({ id: index + 100, method: `item/${type}/requestApproval`, params: { itemId: type, reason: 'Review first' } })
    })
    await tick()
    assert.deepEqual(seen.map(r => r.raw), entries.map(({ type, ...item }) => ({ ...item, itemId: type, reason: 'Review first' })))
    assert.equal(seen[2].tool, 'computer-use/observe')
  } finally { await session.close() }
})

test('Codex marks a file change while it waits for approval and names MCP tools from the official definitions', async () => {
  const { child, adapter } = codexFixture()
  const session = await adapter.open(options('codex'))
  try {
    let answer!: (value: 'allow') => void
    session.onPermission(() => new Promise(resolve => { answer = resolve }))
    const events: AiEvent[] = []
    const reading = (async () => { for await (const event of session.send('go')) events.push(event) })()
    await tick()
    const waiting = () => events.flatMap(e => e.t === 'activity' && e.id === 'edit' && e.activity.awaitingApproval !== undefined ? [e.activity.awaitingApproval] : [])
    child.emitMessage({ method: 'item/started', params: { item: { id: 'edit', type: 'fileChange', status: 'inProgress', changes: [{ path: 'note.txt', kind: { type: 'update' }, diff: '-old\n+new' }] } } })
    child.emitMessage({ id: 700, method: 'item/fileChange/requestApproval', params: { itemId: 'edit' } })
    await tick()
    assert.deepEqual(waiting(), [true])
    answer('allow')
    await tick()
    assert.deepEqual(waiting(), [true, false])
    child.emitMessage({ method: 'item/started', params: { item: { id: 'call', type: 'mcpToolCall', status: 'inProgress', server: 'docs', tool: 'get_page', arguments: {} } } })
    await tick()
    const request = child.sent.find((m: any) => m.method === 'mcpServerStatus/list')
    assert.equal(request?.params.detail, 'toolsAndAuthOnly')
    child.emitMessage({ id: request.id, result: { data: [{ name: 'docs', tools: { get_page: { name: 'get_page', title: 'Get page', inputSchema: {}, _meta: { 'openai/toolInvocation/invoking': 'Opening the page', 'openai/toolInvocation/invoked': 'Opened the page' } } } }], nextCursor: null } })
    await tick()
    const named = events.findLast(e => e.t === 'activity' && e.id === 'call') as any
    assert.deepEqual(named.activity.toolTitles, { title: 'Get page', invoking: 'Opening the page', invoked: 'Opened the page' })
    child.emitMessage({ method: 'turn/completed', params: { turn: { id: 'turn', status: 'completed' } } })
    await Promise.race([reading, new Promise(resolve => setTimeout(resolve, 200))])
  } finally { await session.close() }
})

test('Codex keeps child-thread approvals off the lead rows, clears waiting on a final error and rereads titles after a failure', async () => {
  const { child, adapter } = codexFixture()
  const session = await adapter.open(options('codex'))
  try {
    session.onPermission(() => new Promise(() => undefined))
    const events: AiEvent[] = []
    const reading = (async () => { for await (const event of session.send('go')) events.push(event) })()
    await tick()
    const file = (id: string, threadId: string) => {
      child.emitMessage({ method: 'item/started', params: { threadId, item: { id, type: 'fileChange', status: 'inProgress', changes: [] } } })
      child.emitMessage({ id: `ask-${id}`, method: 'item/fileChange/requestApproval', params: { threadId, turnId: threadId === 'child-thread' ? 'turn-2' : 'turn-1', itemId: id } })
    }
    file('theirs', 'child-thread')
    file('mine', session.sessionId)
    const call = (id: string) => child.emitMessage({ method: 'item/started', params: { item: { id, type: 'mcpToolCall', status: 'inProgress', server: 'docs', tool: id, arguments: {} } } })
    const lists = () => child.sent.filter((m: any) => m.method === 'mcpServerStatus/list')
    call('one')
    await tick()
    child.emitMessage({ id: lists()[0].id, error: { code: -1, message: 'not ready' } })
    await tick()
    call('two')
    await tick()
    assert.equal(lists().length, 2)
    child.emitMessage({ method: 'error', params: { threadId: session.sessionId, turnId: 'turn-1', willRetry: false, error: { message: 'stopped' } } })
    await reading
    const waiting = events.flatMap(e => e.t === 'activity' && e.activity.awaitingApproval !== undefined ? [[e.id, e.activity.awaitingApproval]] : [])
    assert.deepEqual(waiting, [['mine', true], ['mine', false]])
  } finally { await session.close() }
})

test('Claude process exit clears its waiting approvals without a late reply', async () => {
  const { child, adapter } = claudeFixture()
  const queue = new PermissionQueue(() => undefined)
  const session = await adapter.open(options('claude'))
  session.onPermission(queue.request)
  for (const id of ['first', 'second']) child.emitMessage({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo hi' } } })
  await waitFor(() => !!queue.current())
  child.exit(1)
  await waitFor(() => !queue.current())
  assert.equal(child.sent.some(m => m.type === 'control_response'), false)
})

test('Codex withdrawn approval clears the permission queue without a late reply', async () => {
  const { child, adapter } = codexFixture()
  const session = await adapter.open(options('codex'))
  const queue = new PermissionQueue(() => undefined)
  try {
    session.onPermission(queue.request)
    child.emitMessage({ id: 500, method: 'item/commandExecution/requestApproval', params: { command: 'npm test' } })
    await tick()
    assert.equal(queue.current()?.detail, 'npm test')
    child.emitMessage({ method: 'serverRequest/resolved', params: { requestId: 500 } })
    await tick()
    assert.equal(queue.current(), null)
    assert.equal(child.sent.some(m => m.id === 500), false)
  } finally { await session.close() }
})

test('Codex uses account model list and rate limit RPC results', async () => {
  const models = codexFixture()
  assert.deepEqual(await models.adapter.listModels(account('codex')), ['account-model'])
  assert.ok(models.child.sent.some(m => m.method === 'model/list' && m.params?.includeHidden === true))
  assert.equal((await models.adapter.listModelInfo(account('codex'), true)).find(m => m.value === 'hidden-model')?.hidden, true)
  const limits = codexFixture()
  const result = await limits.adapter.readUsage(account('codex'))
  assert.equal(result.windows[0].percent, 12)
  assert.equal(result.plan, 'free')
  assert.ok(limits.child.sent.some(m => m.method === 'account/rateLimits/read'))
})

for (const answer of ['allow', 'deny'] as const) {
  test(`Codex legacy approvals use the schema-defined ${answer} decision`, async () => {
    const { child, adapter } = codexFixture()
    const session = await adapter.open(options('codex'))
    session.onPermission(async () => answer)
    child.emitMessage({ id: 'legacy-command', method: 'execCommandApproval', params: { command: ['echo', 'hi'] } })
    child.emitMessage({ id: 'legacy-patch', method: 'applyPatchApproval', params: { fileChanges: {} } })
    await tick()
    for (const id of ['legacy-command', 'legacy-patch']) {
      const decision = child.sent.find(m => m.id === id)?.result.decision
      if (answer === 'allow') assert.equal(decision, 'approved')
      else assert.ok(decision === 'abort' || typeof decision?.denied?.rejection === 'string', JSON.stringify(decision))
    }
    await session.close()
  })
}

test('shutdown denies pending approvals in both CLI protocols', async t => {
  const claude = claudeFixture()
  const codex = codexFixture()
  const queue = new PermissionQueue(() => undefined)
  const claudeSession = await claude.adapter.open(options('claude'))
  const codexSession = await codex.adapter.open(options('codex'))
  claudeSession.onPermission(queue.request)
  codexSession.onPermission(queue.request)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  claude.child.emitMessage({ type: 'control_request', request_id: 'timeout-claude', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'test.txt' } } })
  codex.child.emitMessage({ id: 'timeout-codex', method: 'item/fileChange/requestApproval', params: { changes: { 'test.txt': 'x' } } })
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(600001)
  t.mock.timers.reset()
  assert.ok(queue.current())
  queue.denyAll('app quit')
  await waitFor(() => claude.child.sent.some(m => m.type === 'control_response') && codex.child.sent.some(m => m.id === 'timeout-codex'))
  assert.equal(claude.child.sent.find(m => m.type === 'control_response')?.response.response.behavior, 'deny')
  assert.equal(codex.child.sent.find(m => m.id === 'timeout-codex')?.result.decision, 'decline')
  await claudeSession.close()
  await codexSession.close()
})

test('Codex preserves elicitation serverName and shows the popup', async () => {
  const { child, adapter } = codexFixture()
  const session = await adapter.open(options('codex'))
  const shown: string[] = []
  const queue = new PermissionQueue(request => { if (request) shown.push(request.tool) })
  const seen: PermissionRequest[] = []
  session.onPermission(request => { seen.push(request); return queue.request(request) })
  child.emitMessage({ id: 'ordinary-elicitation', method: 'mcpServer/elicitation/request', params: { serverName: 'docs', threadId: 'thread', message: 'search', mode: 'url', elicitationId: 'e2', url: 'https://example.test/b' } })
  await tick()
  assert.equal(seen[0].kind, 'mcp')
  assert.deepEqual(shown, ['docs/mcpServer/elicitation/request'])
  queue.answer(queue.current()!.id, 'allow')
  await tick()
  assert.deepEqual(child.sent.find(m => m.id === 'ordinary-elicitation'), { id: 'ordinary-elicitation', result: { action: 'accept', content: null } })
  await session.close()
})

test('Codex passes the chosen model on turn/start; default resolves to the catalog default; Claude passes --model', async () => {
  const probe = codexFixture(), lead = codexFixture()
  let spawns = 0
  const adapter = new CodexAdapter((...args) => (spawns++ === 0 ? probe.spawn : lead.spawn)(...args))
  const child = lead.child
  await adapter.listModels(account('codex'))
  const session = await adapter.open(options('codex', { model: 'default' }))
  assert.equal(child.sent.find(m => m.method === 'thread/start' && !m.params.ephemeral).params.model, undefined)
  for (const [model, expected] of [['gpt-x', 'gpt-x'], ['default', 'account-model']]) {
    const result = collect(session.send('hello', { model }))
    await waitFor(() => child.sent.filter(m => m.method === 'turn/start').length > 0 && child.sent.filter(m => m.method === 'turn/start').at(-1).params.input[0].text === 'hello' && child.sent.filter(m => m.method === 'turn/start').length === (model === 'gpt-x' ? 1 : 2))
    child.emitMessage({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })
    await result
    assert.equal(child.sent.filter(m => m.method === 'turn/start').at(-1).params.model, expected)
  }
  assert.equal(spawns, 2)
  assert.equal(child.sent.some(m => m.method === 'model/list'), false)
  await session.close()
  const claude = claudeFixture()
  const resumed = await claude.adapter.open(options('claude', { resumeId: 'sid', model: 'haiku' }))
  const args = claude.launches[0].args
  assert.deepEqual(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2), ['--resume', 'sid'])
  assert.deepEqual(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2), ['--model', 'haiku'])
  await resumed.close()
})


test('the Codex IPC notice callback has no modal dialog call', () => {
  const source = readFileSync(path.resolve(__dirname, '../src/main/ipc.ts'), 'utf8')
  const callback = source.slice(source.indexOf('(message, account, conversationId) =>'), source.indexOf('const accounts ='))
  assert.match(callback, /showSandboxNotice/)
  assert.match(callback, /infoMessage/)
  assert.doesNotMatch(callback, /dialog\.|showMessageBox/)
})

test('Claude: 보낸 사용자 메시지는 uuid로 보내고, CLI가 같은 uuid로 돌려준 것만 사용자 메시지가 된다', async () => {
  const { child, adapter, launches } = claudeFixture()
  const session = await adapter.open(options('claude'))
  const result = collect(session.send('질문'))
  await tick()
  const sent = child.sent.find(m => m.type === 'user')
  assert.equal(typeof sent.uuid, 'string')
  assert.ok(launches[0].args.includes('--replay-user-messages'))
  child.emitMessage({ type: 'user', uuid: sent.uuid, isReplay: true, parent_tool_use_id: null, message: { role: 'user', content: '질문' } })
  child.emitMessage({ type: 'result', result: '' })
  assert.deepEqual((await result).filter(e => e.t === 'user'), [{ t: 'user', id: sent.uuid, text: '질문' }])
  await session.close()
})

test('Codex: turn/start에 clientUserMessageId를 넣고, 돌아온 userMessage를 공식 id·clientId로 알린다. 기록 압축·되돌림도 알린다', async () => {
  const { child, adapter } = codexFixture()
  const session = await adapter.open(options('codex', { resumeId: 'stored-thread' }))
  let changed = 0
  session.onHistoryChanged?.(() => { changed++ })
  const result = collect(session.send('질문'))
  await tick()
  const clientId = child.sent.find(m => m.method === 'turn/start').params.clientUserMessageId
  child.emitMessage({ method: 'item/started', params: { item: { type: 'userMessage', id: 'item-u1', clientId, content: [{ type: 'text', text: '질문', text_elements: [] }] } } })
  child.emitMessage({ method: 'thread/compacted', params: { threadId: 'stored-thread', turnId: 't' } })
  child.emitMessage({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } })
  const users = (await result).filter(e => e.t === 'user')
  assert.equal(users.length, 1)
  assert.equal(users[0].id, 'item-u1'); assert.equal((users[0] as { clientId?: string }).clientId, clientId); assert.equal(users[0].text, '질문')
  assert.equal(changed, 1)
  await session.close()
})

test('Claude lead note uses the SDK hook and leaves the user message unchanged', async () => {
  const { child, adapter } = claudeFixture()
  const session = await adapter.open(options('claude'))
  assert.deepEqual(child.sent[0].request.hooks, { UserPromptSubmit: [{ hookCallbackIds: ['hanul-note'] }] })
  for (const note of ['SECRET WORD IS PELICAN-42', undefined]) {
    const result = collect(session.send('original user text', { note }))
    await tick()
    assert.equal(child.sent.filter(m => m.type === 'user').at(-1).message.content, 'original user text')
    child.emitMessage({ type: 'control_request', request_id: 'hook', request: { subtype: 'hook_callback', callback_id: 'hanul-note' } })
    await tick()
    assert.deepEqual(child.sent.at(-1).response.response, note ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: note } } : {})
    child.emitMessage({ type: 'result', result: 'ok' })
    await result
  }
  child.emitMessage({ type: 'control_request', request_id: 'unknown', request: { subtype: 'hook_callback', callback_id: 'other' } })
  await tick()
  assert.deepEqual(child.sent.at(-1).response.response, {})
  await session.close()
})

test('Codex injects the lead note and preserves the user message', async () => {
  const { child, adapter } = codexFixture()
  const session = await adapter.open(options('codex'))
  const result = collect(session.send('original', { note: 'context' })); await tick()
  assert.deepEqual(child.sent.find(m => m.method === 'thread/inject_items').params.items, [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'context' }] }])
  assert.equal(child.sent.find(m => m.method === 'turn/start').params.input[0].text, 'original')
  child.emitMessage({ method: 'turn/completed', params: { turn: {} } })
  await result
  await session.close()
})


test('Claude local command result is reply text and ends the turn without a model response', async () => {
  const f = claudeFixture(), session = await f.adapter.open(options('claude'))
  try {
    const result = collect(session.send('/official-command argument')); await tick()
    f.child.emitMessage({ type: 'command_lifecycle', state: 'started', command_uuid: 'u' })
    f.child.emitMessage({ type: 'result', local_command: 'official-command', user_message_uuid: 'u', result: '<local-command-stdout>findings</local-command-stdout>', is_error: false })
    const events = await result
    assert.deepEqual(events.filter(e => e.t === 'reply'), [{ t: 'reply', id: 'u:local-command', text: 'findings' }])
    assert.deepEqual(events.at(-1), { t: 'done', text: 'findings' })
    const next = collect(session.send('next')); await tick()
    f.child.emitMessage({ type: 'result', result: 'ok', is_error: false }); await next
  } finally { f.child.exit() }
})

test('Claude system local output is displayed once when result also contains it', async () => {
  for (const subtype of ['local_command', 'local_command_output']) {
    const f = claudeFixture(), session = await f.adapter.open(options('claude'))
    try {
      const result = collect(session.send('/official')); await tick()
      f.child.emitMessage({ type: 'system', subtype, uuid: 'output', content: '<local-command-stderr> error\n</local-command-stderr>' })
      f.child.emitMessage({ type: 'result', local_command: 'official', user_message_uuid: 'u', result: ' error\n', is_error: false })
      const events = await result
      assert.deepEqual(events.filter(e => e.t === 'reply'), [{ t: 'reply', id: 'output', text: ' error\n' }])
      assert.equal(events.at(-1)?.t, 'done')
    } finally { f.child.exit() }
  }
})

test('Claude context payload without text remains visible as official fields', async () => {
  const { child, adapter } = claudeFixture()
  const session = await adapter.open(options('claude'))
  const result = collect(session.send('/context')); await tick()
  const context = { total_tokens: 1234, raw_max_tokens: 200000, percentage: 1, categories: [{ name: 'Official category', tokens: 1234 }] }
  child.emitMessage({ type: 'assistant', uuid: 'context-message', context_usage: context, message: { content: [] } })
  child.emitMessage({ type: 'result', result: '' })
  const events = await result
  assert.deepEqual(events.find(e => e.t === 'reply'), { t: 'reply', id: 'context-message', text: JSON.stringify(context, null, 2) })
  await session.close()
})


test('handoff instructions use official startup channels without sending any user turn', async () => {
  const { handoffMessage } = await import('../src/main/conversation/handoff')
  const instructions = handoffMessage(null, 'codex')
  const codex = codexFixture()
  const thread = await codex.adapter.open(options('codex', { instructions }))
  try {
    assert.equal(codex.child.sent.find(m => m.method === 'thread/start')?.params.developerInstructions, instructions)
    assert.equal(codex.child.sent.some(m => m.method === 'turn/start'), false)
    assert.ok(thread.sessionId)
  } finally { await thread.close() }
  for (const instructionsFile of [undefined, 'C:/handoff.txt']) {
    const claude = claudeFixture()
    const session = await claude.adapter.open(options('claude', { instructions, instructionsFile }))
    try {
      const args = claude.launches[0].args
      assert.equal(args[args.indexOf(instructionsFile ? '--append-system-prompt-file' : '--append-system-prompt') + 1], instructionsFile ?? instructions)
      assert.equal(args[args.indexOf('--session-id') + 1], session.sessionId)
      assert.match(session.sessionId, /^[0-9a-f-]{36}$/)
      assert.equal(claude.child.sent.some(m => m.type === 'user'), false)
    } finally { await session.close() }
  }
})

test('Claude lead reports official ended_elsewhere only for a failed bridge taken over elsewhere', async () => {
  const { child, adapter } = claudeFixture()
  const session = await adapter.open({ ...options('claude'), role: 'lead' })
  const notices: string[] = []
  session.onNotice?.(event => notices.push(event.kind))
  try {
    child.emitMessage({ type: 'system', subtype: 'bridge_state', state: 'failed', failure_kind: 'network' })
    child.emitMessage({ type: 'system', subtype: 'bridge_state', state: 'connected', bridge_epoch: 1 })
    await tick()
    assert.deepEqual(notices, [])
    child.emitMessage({ type: 'system', subtype: 'bridge_state', state: 'failed', failure_kind: 'ended_elsewhere', detail: 'another connection took over this session' })
    await tick()
    assert.deepEqual(notices, ['remote-control/ended_elsewhere'])
  } finally { await session.close() }
})

test('Codex official thread/name/updated reaches the session title handler for its own thread only', async () => {
  const f = codexFixture()
  const session = await f.adapter.open(options('codex'))
  const titles: (string | null)[] = []
  session.onTitle?.(title => titles.push(title))
  try {
    f.child.emitMessage({ method: 'thread/name/updated', params: { threadId: 'other', threadName: 'x' } })
    f.child.emitMessage({ method: 'thread/name/updated', params: { threadId: session.sessionId, threadName: '새 이름' } })
    f.child.emitMessage({ method: 'thread/name/updated', params: { threadId: session.sessionId } })
    await tick()
    assert.deepEqual(titles, ['새 이름', null])
  } finally { await session.close() }
})
