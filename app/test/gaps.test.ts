import './helpers/i18n'
// 밤 점검 #4의 4·8·10번: 처리 안 하던 공식 요청·진행 알림·Codex 기록 파일 칩
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CodexAdapter } from '../src/main/adapters/codex'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { noCodexFeatures } from '../src/main/adapters/codexFeatures'
import { PermissionQueue } from '../src/main/permission'
import { parseCodexTurns } from '../src/main/transcript'
import { initLog } from '../src/main/log'
import { elicitationContent, elicitationFields } from '../src/renderer/src/elicitation'
import { progressReducer } from '../src/renderer/src/progress'
import { noticeLine } from '../src/shared/ipc-types'
import type { ElicitationCard, PermissionAnswer, PermissionRequest } from '../src/main/adapters/types'

const logDir = mkdtempSync(path.join(tmpdir(), 'hanul-gaps-test-'))
initLog(logDir)
class Child extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null; signalCode = null
  sent: any[] = []
  constructor(private respond: (m: any, child: Child) => void) { super() }
  stdin = new Writable({ write: (chunk, _enc, done) => { const m = JSON.parse(String(chunk)); this.sent.push(m); queueMicrotask(() => this.respond(m, this)); done() } })
  emitMessage(m: unknown) { this.stdout.write(JSON.stringify(m) + '\n') }
  reply(m: any, result: any = {}) { this.emitMessage({ id: m.id, result }) }
  kill() { this.exitCode = 0; this.emit('exit', 0); this.stdout.end(); this.stderr.end(); return true }
  asChild() { return this as unknown as ChildProcessWithoutNullStreams }
}
const options = (provider: 'claude' | 'codex') => ({ acc: { id: 'test', name: 'test', provider, home: logDir }, cwd: logDir, role: 'lead' as const, instructions: '' })
const collect = async (stream: AsyncIterable<any>) => { const events = []; for await (const event of stream) events.push(event); return events }
const tick = () => new Promise(resolve => setTimeout(resolve, 20))
const claudeInit = (m: any, c: Child) => { if (m.type === 'control_request') c.emitMessage({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } }) }
const codexBase = (m: any, c: Child) => {
  if (m.id === undefined || !m.method) return false
  if (m.method === 'turn/start') return true
  c.reply(m, m.method === 'thread/start' ? { thread: { id: 'thread' }, approvalPolicy: 'never' } : {})
  return false
}
const schema = { type: 'object', properties: { name: { type: 'string', title: 'Name' }, token: { type: 'string', writeOnly: true }, count: { type: 'integer', minimum: 1 }, ok: { type: 'boolean', default: true }, color: { type: 'string', oneOf: [{ const: 'r', title: 'Red' }] }, tags: { type: 'array', items: { enum: ['a', 'b'] } } }, required: ['name'] }

// ---------- 4. Claude 제어 요청 ----------

test('Claude answers unhandled control requests with the official error response and the turn completes', async () => {
  const child = new Child((m, c) => {
    claudeInit(m, c)
    if (m.type === 'user') c.emitMessage({ type: 'control_request', request_id: 'odd', request: { subtype: 'future_thing' } })
    if (m.type === 'control_response' && m.response.request_id === 'odd') {
      assert.deepEqual(Object.keys(m.response).sort(), ['error', 'request_id', 'subtype'])
      assert.equal(m.response.subtype, 'error')
      c.emitMessage({ type: 'result', result: 'ok' })
    }
  })
  const session = await new ClaudeAdapter(() => child.asChild()).open(options('claude'))
  assert.equal((await collect(session.send('hi'))).at(-1).t, 'done')
  await session.close()
})

test('Claude control_cancel_request closes the pending card and sends no late answer', async () => {
  let shown: string | null = null
  const permissions = new PermissionQueue(request => { shown = request?.id ?? null })
  const child = new Child((m, c) => {
    claudeInit(m, c)
    if (m.type === 'user') c.emitMessage({ type: 'control_request', request_id: 'perm', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo hi' } } })
  })
  const session = await new ClaudeAdapter(() => child.asChild()).open(options('claude'))
  session.onPermission(permissions.request)
  const events = collect(session.send('hi'))
  await tick(); assert.equal(shown, 'perm')
  child.emitMessage({ type: 'control_cancel_request', request_id: 'perm' })
  await tick(); assert.equal(shown, null)
  assert.equal(child.sent.some(m => m.type === 'control_response' && m.response.request_id === 'perm'), false)
  child.emitMessage({ type: 'result', result: 'ok' })
  assert.equal((await events).at(-1).t, 'done')
  await session.close()
})

for (const [label, answer, expected] of [
  ['accept', { decision: 'allow', content: { name: 'x' } }, { action: 'accept', content: { name: 'x' } }],
  ['decline', { decision: 'deny' }, { action: 'decline' }],
] as const) test(`Claude elicitation ${label} uses the requested schema and the official ElicitResult`, async () => {
  let card: ElicitationCard | undefined
  const child = new Child((m, c) => {
    claudeInit(m, c)
    if (m.type === 'user') c.emitMessage({ type: 'control_request', request_id: 'el', request: { subtype: 'elicitation', mcp_server_name: 'srv', message: 'Who?', mode: 'form', requested_schema: schema, property_order: ['count', 'name'] } })
    if (m.type === 'control_response' && m.response.request_id === 'el') {
      assert.deepEqual(m.response, { subtype: 'success', request_id: 'el', response: expected })
      c.emitMessage({ type: 'result', result: 'ok' })
    }
  })
  const session = await new ClaudeAdapter(() => child.asChild()).open(options('claude'))
  session.onPermission(async (request: PermissionRequest) => { if (request.card?.type === 'elicitation') card = request.card; return answer as PermissionAnswer })
  assert.equal((await collect(session.send('hi'))).at(-1).t, 'done')
  assert.deepEqual(card, { type: 'elicitation', serverName: 'srv', message: 'Who?', mode: 'form', schema, order: ['count', 'name'] })
  await session.close()
})

test('Claude elicitation with an unexpected shape is declined without a card', async () => {
  let asked = false
  const child = new Child((m, c) => {
    claudeInit(m, c)
    if (m.type === 'user') c.emitMessage({ type: 'control_request', request_id: 'el', request: { subtype: 'elicitation', mcp_server_name: 'srv', message: 'Who?', mode: 'form' } })
    if (m.type === 'control_response' && m.response.request_id === 'el') { assert.deepEqual(m.response.response, { action: 'decline' }); c.emitMessage({ type: 'result', result: 'ok' }) }
  })
  const session = await new ClaudeAdapter(() => child.asChild()).open(options('claude'))
  session.onPermission(async () => { asked = true; return 'allow' })
  assert.equal((await collect(session.send('hi'))).at(-1).t, 'done')
  assert.equal(asked, false)
  await session.close()
})

// ---------- 4. Codex elicitation ----------

for (const [label, answer, expected] of [
  ['accept', { decision: 'allow', content: { name: 'x', count: 2 } }, { action: 'accept', content: { name: 'x', count: 2 } }],
  ['decline', { decision: 'deny' }, { action: 'decline', content: null }],
] as const) test(`Codex mcpServer/elicitation/request ${label} answers McpServerElicitationRequestResponse`, async () => {
  let card: ElicitationCard | undefined
  const child = new Child((m, c) => {
    if (codexBase(m, c)) {
      c.reply(m, { turn: { id: 'turn' } })
      c.emitMessage({ id: 'el', method: 'mcpServer/elicitation/request', params: { serverName: 'srv', threadId: 'thread', turnId: 'turn', message: 'Who?', mode: 'form', requestedSchema: schema } })
    }
    if (m.id === 'el' && m.result) { assert.deepEqual(m.result, expected); c.emitMessage({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn' } } }) }
  })
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => noCodexFeatures()).open(options('codex'))
  session.onPermission(async request => { if (request.card?.type === 'elicitation') card = request.card; return answer as PermissionAnswer })
  assert.equal((await collect(session.send('hi'))).at(-1).t, 'done')
  assert.equal(card?.mode, 'form'); assert.deepEqual(card?.schema, schema)
  await session.close()
})

test('Codex elicitation resolved by the server closes the card and ignores the late answer', async () => {
  let shown: string | null = null
  const permissions = new PermissionQueue(request => { shown = request?.id ?? null })
  const child = new Child((m, c) => {
    if (codexBase(m, c)) {
      c.reply(m, { turn: { id: 'turn' } })
      c.emitMessage({ id: 'el', method: 'mcpServer/elicitation/request', params: { serverName: 'srv', threadId: 'thread', turnId: 'turn', elicitationId: 'e1', message: 'Sign in', mode: 'url', url: 'https://example.test/auth' } })
    }
  })
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => noCodexFeatures()).open(options('codex'))
  session.onPermission(permissions.request)
  const events = collect(session.send('hi'))
  await tick(); assert.ok(shown)
  assert.equal(permissions.current()?.card?.type, 'elicitation')
  child.emitMessage({ method: 'serverRequest/resolved', params: { threadId: 'thread', requestId: 'el' } })
  await tick(); assert.equal(shown, null)
  assert.equal(child.sent.some(m => m.id === 'el'), false)
  child.emitMessage({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn' } } })
  assert.equal((await events).at(-1).t, 'done')
  await session.close()
})

test('PermissionQueue accepts elicitation content only for elicitation cards', async () => {
  const queue = new PermissionQueue(() => undefined)
  const base = { provider: 'codex' as const, accountId: 'a', sessionId: 's', kind: 'mcp' as const, tool: 'srv/elicitation', detail: '', raw: {} }
  const plain = queue.request({ ...base, id: 'q', card: { type: 'question', questions: [] } })
  assert.throws(() => queue.answer('q', { decision: 'allow', content: { a: 1 } }))
  queue.answer('q', { decision: 'deny' }); await plain
  const answered = queue.request({ ...base, id: 'e', card: { type: 'elicitation', serverName: 'srv', message: 'm', mode: 'form', schema } })
  assert.throws(() => queue.answer('e', { decision: 'allow', content: { a: { nested: 1 } } as any }))
  queue.answer('e', { decision: 'allow', content: { a: 1, b: ['x'], c: true } })
  assert.deepEqual(await answered, { decision: 'allow', content: { a: 1, b: ['x'], c: true } })
})

test('elicitation card fields come only from the schema and build official content', () => {
  const card: ElicitationCard = { type: 'elicitation', serverName: 's', message: 'm', mode: 'form', schema, order: ['count'] }
  const fields = elicitationFields(card)
  assert.deepEqual(fields.map(f => [f.key, f.kind]), [['count', 'number'], ['name', 'text'], ['token', 'text'], ['ok', 'boolean'], ['color', 'select'], ['tags', 'multi']])
  assert.equal(fields.find(f => f.key === 'token')?.inputType, 'password')
  assert.deepEqual(fields.find(f => f.key === 'color')?.options, [{ value: 'r', label: 'Red' }])
  assert.equal(elicitationContent(fields, {}), null) // name is required
  assert.equal(elicitationContent(fields, { name: 'n', count: '0' }), null) // below minimum
  assert.deepEqual(elicitationContent(fields, { name: 'n', count: '3', tags: ['a'] }), { count: 3, name: 'n', ok: true, tags: ['a'] })
  const odd = elicitationFields({ ...card, schema: { type: 'object', properties: { x: { type: 'object' } }, required: ['x'] } })
  assert.equal(odd[0].kind, 'unsupported'); assert.equal(elicitationContent(odd, {}), null)
})

// ---------- 8. 진행 알림 ----------

test('Claude compact_boundary and api_retry become notices with official values', async () => {
  const child = new Child((m, c) => {
    claudeInit(m, c)
    if (m.type === 'user') {
      c.emitMessage({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 500, error_status: 529, error: 'overloaded', uuid: 'u', session_id: 's' })
      c.emitMessage({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 1000, post_tokens: 100 } })
      c.emitMessage({ type: 'result', result: 'ok' })
    }
  })
  const session = await new ClaudeAdapter(() => child.asChild()).open(options('claude'))
  const notices = (await collect(session.send('hi'))).filter(e => e.t === 'notice')
  assert.deepEqual(notices, [
    { t: 'notice', kind: 'api_retry', label: '다시 시도', text: 'error=overloaded error_status=529', detail: 'attempt=2 max_retries=10 retry_delay_ms=500' },
    { t: 'notice', kind: 'compact_boundary', label: '대화 압축', text: 'trigger=auto pre_tokens=1000 post_tokens=100' },
  ])
  await session.close()
})

test('Codex warning, configWarning, model/rerouted, retrying error and thread/compacted become notices', async () => {
  let history = 0
  const child = new Child((m, c) => {
    if (codexBase(m, c)) {
      c.reply(m, { turn: { id: 'turn' } })
      c.emitMessage({ method: 'warning', params: { message: 'slow tool', threadId: null } })
      c.emitMessage({ method: 'configWarning', params: { summary: 'bad key', details: 'unknown field x', path: '/cfg.toml' } })
      c.emitMessage({ method: 'model/rerouted', params: { threadId: 'thread', turnId: 'turn', fromModel: 'a', toModel: 'b', reason: 'highRiskCyberActivity' } })
      c.emitMessage({ method: 'error', params: { threadId: 'thread', turnId: 'turn', willRetry: true, error: { message: 'stream disconnected', additionalDetails: 'retry 1/5' } } })
      c.emitMessage({ method: 'thread/compacted', params: { threadId: 'thread', turnId: 'turn' } })
      c.emitMessage({ method: 'warning', params: { message: 'other thread', threadId: 'other' } })
      c.emitMessage({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn' } } })
    }
  })
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => noCodexFeatures()).open(options('codex'))
  session.onHistoryChanged!(() => { history++ })
  const events = await collect(session.send('hi'))
  assert.deepEqual(events.filter(e => e.t === 'notice'), [
    { t: 'notice', kind: 'warning', label: '경고', text: 'slow tool' },
    { t: 'notice', kind: 'configWarning', label: '설정 경고', text: 'bad key', detail: 'details=unknown field x path=/cfg.toml' },
    { t: 'notice', kind: 'model/rerouted', label: '모델 변경', text: 'a → b', detail: 'highRiskCyberActivity' },
    { t: 'notice', kind: 'error', label: '다시 시도', text: 'stream disconnected', detail: 'retry 1/5' },
    { t: 'notice', kind: 'thread/compacted', label: '대화 압축', text: '' },
  ])
  assert.equal(events.at(-1).t, 'done'); assert.equal(history, 1)
  await session.close()
})

test('notice replaces the progress card step and progress line', () => {
  const state = progressReducer([], { t: 'begin', id: 'c', who: '리드', at: 0 })
  assert.equal(progressReducer(state, { t: 'notice', id: 'c', text: noticeLine({ label: '대화 압축', text: '' }), at: 1 })[0].step, '대화 압축')
  assert.equal(noticeLine({ label: '다시 시도', text: 'overloaded' }), '다시 시도: overloaded')
})

// ---------- 10. Codex 기록의 파일 칩 ----------

test('reopened Codex history shows changed-file chips from official fileChange items', () => {
  const cwd = path.resolve(logDir, 'proj')
  const messages = parseCodexTurns([{ id: 't', items: [
    { type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'make files' }] },
    { type: 'fileChange', id: 'f1', status: 'completed', changes: [{ path: path.join(cwd, 'a.ts'), kind: { type: 'add' } }, { path: path.join(cwd, 'b.ts'), kind: { type: 'update' } }] },
    { type: 'fileChange', id: 'f2', status: 'failed', changes: [{ path: path.join(cwd, 'c.ts'), kind: { type: 'delete' } }] },
    { type: 'agentMessage', id: 'r', text: 'done' },
  ] }], 'acc', cwd)
  assert.deepEqual(messages.find(m => m.role === 'lead')?.files, [{ path: 'a.ts', change: 'create' }, { path: 'b.ts', change: 'edit' }])
  assert.equal(parseCodexTurns([{ id: 't', items: [{ type: 'agentMessage', id: 'r', text: 'x' }] }], 'acc', cwd)[0].files, undefined)
})
