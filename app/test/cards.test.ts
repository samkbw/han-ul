import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CodexAdapter } from '../src/main/adapters/codex'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { detectCodexFeatures, inspectCodexSchema, noCodexFeatures, type CodexFeatures } from '../src/main/adapters/codexFeatures'
import { PermissionQueue } from '../src/main/permission'
import { initLog } from '../src/main/log'
import type { PermissionAnswer } from '../src/main/adapters/types'

const logDir = mkdtempSync(path.join(tmpdir(), 'hanul-card-test-'))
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
const enabled = (): CodexFeatures => ({ ...noCodexFeatures(), version: 'test', enabled: { ...noCodexFeatures().enabled, 'item/tool/requestUserInput': true, collaborationMode: true, 'thread/prediction/request': true } })
const collect = async (stream: AsyncIterable<any>) => { const events = []; for await (const event of stream) events.push(event); return events }
const defaultReply = (m: any, child: Child) => {
  if (m.id === undefined || !m.method) return
  child.reply(m, m.method === 'thread/start' ? { thread: { id: 'thread' }, approvalPolicy: 'never' } : m.method === 'config/read' ? { config: { model: 'runtime-model' } } : { turn: { id: 'turn' } })
  if (m.method === 'turn/start') child.emitMessage({ method: 'turn/completed', params: { threadId: 'thread', turn: {} } })
}

test('missing experimental schema disables features and a normal turn completes', async () => {
  const features = inspectCodexSchema({}, {}, {}, {})
  assert.deepEqual(features.enabled, noCodexFeatures().enabled)
  const child = new Child(defaultReply), notices: string[] = []
  const adapter = new CodexAdapter(() => child.asChild(), undefined, m => notices.push(m), undefined, async () => features)
  const session = await adapter.open(options('codex'))
  assert.equal((await collect(session.send('hello', { ideContext: { openTabs: [{ label: 'test', path: 'test.ts' }] } }))).at(-1).t, 'done')
  assert.equal(session.ideContextAvailable, false)
  assert.equal('additionalContext' in child.sent.find(m => m.method === 'turn/start').params, false)
  assert.equal(child.sent[0].params.capabilities, undefined)
  assert.equal(notices.length, 3)
  await session.close()
})

test('experimental initialize rejection reconnects without capabilities and completes turn', async () => {
  const children: Child[] = [], features = enabled()
  const adapter = new CodexAdapter(() => {
    const index = children.length
    const child = new Child((m, c) => index === 0 && m.method === 'initialize' ? c.emitMessage({ id: m.id, error: { message: 'experimentalApi unsupported' } }) : defaultReply(m, c))
    children.push(child); return child.asChild()
  }, undefined, undefined, undefined, async () => features)
  const session = await adapter.open(options('codex'))
  assert.equal(children.length, 2); assert.equal(children[0].exitCode, 0)
  assert.equal(children[0].sent[0].params.capabilities.experimentalApi, true)
  assert.equal(children[1].sent[0].params.capabilities, undefined)
  assert.equal((await collect(session.send('hello'))).at(-1).t, 'done')
  // requestUserInput is in the default schema, so only experimental features turn off.
  assert.deepEqual(features.enabled, { ...noCodexFeatures().enabled, 'item/tool/requestUserInput': true })
  await session.close()
})

test('collaboration rejection retries identical turn once and persists only that feature off', async () => {
  const features = enabled(), notices: string[] = [], cache = path.join(logDir, 'fallback.json')
  const child = new Child((m, c) => m.params?.collaborationMode ? c.emitMessage({ id: m.id, error: { message: 'collaborationMode removed' } }) : defaultReply(m, c))
  const adapter = new CodexAdapter(() => child.asChild(), cache, m => notices.push(m), undefined, async () => features)
  const session = await adapter.open(options('codex')); await session.setPermissionMode!('plan')
  assert.equal((await collect(session.send('original'))).at(-1).t, 'done')
  const starts = child.sent.filter(m => m.method === 'turn/start')
  const { collaborationMode, ...plain } = starts[0].params
  assert.deepEqual(starts[1].params, plain); assert.equal(starts.length, 2)
  assert.equal(collaborationMode.mode, 'plan'); assert.equal(collaborationMode.settings.model, 'runtime-model')
  assert.equal(features.enabled.collaborationMode, false); assert.equal(features.enabled['item/tool/requestUserInput'], true)
  assert.equal(JSON.parse(readFileSync(path.join(logDir, 'codex-features.json'), 'utf8')).enabled.collaborationMode, false)
  assert.equal(notices.length, 1)
  await session.close()
})

const ideContextFeatures = () => inspectCodexSchema({}, {
  properties: { additionalContext: { type: ['object', 'null'], additionalProperties: { $ref: '#/definitions/AdditionalContextEntry' } } },
  definitions: {
    AdditionalContextKind: { enum: ['untrusted', 'application'], type: 'string' },
    AdditionalContextEntry: {
      properties: { kind: { $ref: '#/definitions/AdditionalContextKind' }, name: { type: ['string', 'null'] }, value: { type: 'string' } },
      required: ['kind', 'value']
    }
  }
}, {}, {})

test('IDE context uses the negotiated untrusted turn field and clears it when turned off', async () => {
  const features = ideContextFeatures(), child = new Child(defaultReply)
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => features).open(options('codex'))
  try {
    assert.equal(session.ideContextAvailable, true)
    assert.equal(child.sent[0].params.capabilities.experimentalApi, true)
    const openTabs = Array.from({ length: 6 }, (_, i) => ({ label: `tab ${i}`, path: `src/tab${i}.ts` }))
    assert.equal((await collect(session.send('hello', { ideContext: { activeFile: { path: 'src\\active.ts', selectedText: 'selected text' }, openTabs } }))).at(-1).t, 'done')
    assert.equal((await collect(session.send('without context'))).at(-1).t, 'done')
    const starts = child.sent.filter(m => m.method === 'turn/start')
    assert.equal(starts[0].params.input[0].text, 'hello')
    assert.deepEqual(starts[0].params.additionalContext, { ide_context: {
      kind: 'untrusted', name: 'ide_context',
      value: '# Context from my IDE setup:\n\n## Active file: src/active.ts\n\n## Active selection of the file:\nselected text\n## Open tabs:\n'
        + openTabs.slice(0, 5).map(tab => `- ${tab.label}: ${tab.path}\n`).join('')
    } })
    assert.deepEqual(starts[1].params.additionalContext, {})
  } finally { await session.close() }
})

test('runtime rejection disables IDE context and retries without changing the user input', async () => {
  const features = ideContextFeatures()
  const child = new Child((m, c) => m.method === 'turn/start' && Object.hasOwn(m.params, 'additionalContext')
    ? c.emitMessage({ id: m.id, error: { message: 'unknown field `additionalContext`' } }) : defaultReply(m, c))
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => features).open(options('codex'))
  try {
    assert.equal((await collect(session.send('with context', { ideContext: { openTabs: [{ label: 'context', path: 'context.ts' }] } }))).at(-1).t, 'done')
    assert.equal(session.ideContextAvailable, false)
    assert.equal((await collect(session.send('next'))).at(-1).t, 'done')
    const starts = child.sent.filter(m => m.method === 'turn/start')
    const { additionalContext, ...plain } = starts[0].params
    assert.equal(additionalContext.ide_context.kind, 'untrusted')
    assert.equal(starts.length, 3)
    assert.deepEqual(starts[1].params, plain)
    assert.equal(Object.hasOwn(starts[2].params, 'additionalContext'), false)
  } finally { await session.close() }
})

test('requestUserInput ignores unknown fields, preserves question fields and returns official answer shape', async () => {
  const question = { id: 'color', header: 'Color', question: 'Choose?', options: [{ label: 'Blue', description: 'Sky', future: 1 }], isOther: true, isSecret: true, future: {} }
  const child = new Child((m, c) => {
    if (m.method === 'turn/start') { c.reply(m, { turn: { id: 'turn' } }); c.emitMessage({ id: 999, method: 'item/tool/requestUserInput', params: { threadId: 'thread', itemId: 'item', turnId: 'turn', isBlocking: true, questions: [question], future: true } }) }
    else if (m.id === 999) { assert.deepEqual(m.result, { answers: { color: { answers: ['custom'] } } }); c.emitMessage({ method: 'turn/completed', params: { turn: {} } }) }
    else defaultReply(m, c)
  })
  const adapter = new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => enabled())
  const session = await adapter.open(options('codex'))
  session.onPermission(async request => { assert.deepEqual(request.card, { type: 'question', questions: [question] }); return { decision: 'allow', answers: { color: ['custom'] } } })
  assert.equal((await collect(session.send('ask'))).at(-1).t, 'done')
  await session.close()
})

test('inject_items failure falls back for that turn and completes', async () => {
  const child = new Child((m, c) => m.method === 'thread/inject_items' ? c.emitMessage({ id: m.id, error: { message: 'inject_items unavailable' } }) : defaultReply(m, c))
  const adapter = new CodexAdapter(() => child.asChild())
  const session = await adapter.open(options('codex'))
  assert.equal((await collect(session.send('original', { note: 'memo' }))).at(-1).t, 'done')
  assert.equal(child.sent.find(m => m.method === 'turn/start').params.input[0].text, '[HANUL:note]memo[/HANUL:note]\n\noriginal')
  await session.close()
})

test('completed Codex plans are visible chat replies without inventing an approval request', async () => {
  const child = new Child((m, c) => {
    if (m.method === 'turn/start') {
      c.reply(m, { turn: { id: 'turn' } })
      c.emitMessage({ method: 'item/completed', params: { item: { type: 'plan', id: 'plan-1', text: 'Use Blue.' } } })
      c.emitMessage({ method: 'turn/completed', params: { turn: {} } })
    } else defaultReply(m, c)
  })
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => enabled()).open(options('codex'))
  session.onPermission(async () => { assert.fail('No actionable official request was sent') })
  const events = await collect(session.send('plan'))
  assert.deepEqual(events, [{ t: 'reply', id: 'plan-1', text: 'Use Blue.' }, { t: 'done', text: 'Use Blue.' }])
  await session.close()
})

test('schema probe failure is cached per version and never prevents a conversation', async () => {
  const cache = path.join(logDir, 'probe-failure.json')
  let calls = 0
  const spawn = (_bin: string, args: string[]) => {
    calls++
    const child = new Child(() => undefined)
    queueMicrotask(() => { if (args[0] === '--version') child.stdout.write('codex-cli failed-probe'); child.exitCode = args[0] === '--version' ? 0 : 1; child.stdout.end(); child.emit('close', child.exitCode) })
    return child.asChild()
  }
  const features = await detectCodexFeatures(spawn, options('codex').acc, cache)
  assert.deepEqual(features.enabled, noCodexFeatures().enabled)
  assert.deepEqual((await detectCodexFeatures(spawn, options('codex').acc, cache)).enabled, features.enabled)
  assert.equal(calls, 2, 'one version read and one schema attempt per process')
  assert.equal(JSON.parse(readFileSync(cache, 'utf8')).version, 'codex-cli failed-probe')
  const child = new Child(defaultReply)
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => features).open(options('codex'))
  assert.equal((await collect(session.send('hello'))).at(-1).t, 'done')
  await session.close()
})

test('installed schema shapes enable only understood features, including required settings', () => {
  const server = { oneOf: [{ properties: { method: { enum: ['item/tool/requestUserInput'] } } }] }
  const turn = { properties: { collaborationMode: {} }, definitions: { ModeKind: { enum: ['plan', 'default'] }, Settings: { properties: { model: { type: 'string' } }, required: ['model'] }, CollaborationMode: { properties: { mode: {}, settings: {} } } } }
  const request = { properties: { questions: { type: 'array' } }, definitions: { ToolRequestUserInputQuestion: { properties: { id: { type: 'string' }, header: { type: 'string' }, question: { type: 'string' } } } } }
  const response = { required: ['answers'], properties: { answers: { additionalProperties: {} } }, definitions: { ToolRequestUserInputAnswer: { properties: { answers: { type: 'array', items: { type: 'string' } } } } } }
  const prediction = {
    client: { oneOf: [{ properties: { method: { enum: ['thread/prediction/request'] } } }], definitions: { ThreadPredictionRequestParams: { required: ['sourceTurnId', 'threadId'] as string[], properties: { sourceTurnId: { type: 'string' }, threadId: { type: 'string' } } } } },
    notification: { oneOf: [{ properties: { method: { enum: ['thread/prediction/updated'] } } }], definitions: { ThreadPredictionUpdatedNotification: { properties: { result: {}, sourceTurnId: { type: 'string' }, threadId: { type: 'string' } } }, ThreadPredictionResult: { oneOf: [{ properties: { text: { type: ['string', 'null'] }, type: { enum: ['completed'] } } }] } } }
  }
  assert.deepEqual(inspectCodexSchema(server, turn, request, response, undefined, prediction).enabled, enabled().enabled)
  assert.equal(inspectCodexSchema(server, turn, request, response).enabled['thread/prediction/request'], false, 'missing prediction request/notification hides the feature')
  prediction.client.definitions.ThreadPredictionRequestParams.required.push('futureField')
  assert.equal(inspectCodexSchema(server, turn, request, response, undefined, prediction).enabled['thread/prediction/request'], false)
  turn.definitions.Settings.required.push('newRequiredSetting')
  assert.equal(inspectCodexSchema(server, turn, request, response).enabled.collaborationMode, false)
  response.required.push('futureRequiredAnswerField')
  assert.equal(inspectCodexSchema(server, turn, request, response).enabled['item/tool/requestUserInput'], false)
})

for (const [tool, input, answer, expected] of [
  ['AskUserQuestion', { questions: [{ question: 'Pick?', header: 'Pick', options: [], multiSelect: true }], extra: 42 }, { decision: 'allow', answers: { 'Pick?': ['One', 'Two', 'custom'] } }, { behavior: 'allow', updatedInput: { questions: [{ question: 'Pick?', header: 'Pick', options: [], multiSelect: true }], extra: 42, answers: { 'Pick?': 'One, Two, custom' } } }],
  ['ExitPlanMode', { plan: 'AI plan', planFilePath: '/given/path', extra: 42 }, { decision: 'allow' }, { behavior: 'allow', updatedInput: { plan: 'AI plan', planFilePath: '/given/path', extra: 42 } }],
  ['ExitPlanMode', { plan: 'AI plan' }, { decision: 'deny', message: 'Use SQLite' }, { behavior: 'deny', message: 'Use SQLite' }],
] as const) test(`Claude ${tool} ${answer.decision} uses supplied data`, async () => {
  const child = new Child((m, c) => {
    if (m.type === 'control_request') c.emitMessage({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })
    if (m.type === 'user') c.emitMessage({ type: 'control_request', request_id: 'card', request: { subtype: 'can_use_tool', tool_name: tool, input } })
    if (m.type === 'control_response' && m.response.request_id === 'card') {
      assert.deepEqual(m.response.response, expected)
      c.emitMessage({ type: 'system', subtype: 'status', permissionMode: 'acceptEdits', status: null })
      c.emitMessage({ type: 'result', result: 'done' })
    }
  })
  const session = await new ClaudeAdapter(() => child.asChild()).open(options('claude'))
  session.onPermission(async request => { assert.equal(request.card?.type, tool === 'AskUserQuestion' ? 'question' : 'plan'); return answer as PermissionAnswer })
  assert.equal((await collect(session.send('ask'))).at(-1).t, 'done')
  assert.equal((await session.readPermissionMode!()).mode, 'acceptEdits')
  assert.equal(session.permissionModeFromEvent, true)
  await session.close()
})

test('fault cases write required feature off logs', () => {
  const now = new Date(), day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const logs = readFileSync(path.join(logDir, `app-${day}.log`), 'utf8')
  for (const text of ['codex feature collaborationMode off:', 'codex feature item/tool/requestUserInput off:', 'initialize rejected experimentalApi', 'collaborationMode removed', 'codex feature thread/inject_items off:']) assert.ok(logs.includes(text), text)
})

for (const resolution of ['resolved', 'completed', 'interrupted', 'cancel', 'close', 'exit'] as const) test(`Codex question cleanup on ${resolution} settles permission and ignores late answers`, async () => {
  let requestId = '', settled = false
  let ready!: () => void
  const shown = new Promise<void>(resolve => { ready = resolve })
  const permissions = new PermissionQueue(request => { if (request) { requestId = request.id; ready() } })
  const child = new Child((m, c) => {
    if (m.method === 'turn/start') {
      c.reply(m, { turn: { id: 'turn' } })
      c.emitMessage({ id: 'question-request', method: 'item/tool/requestUserInput', params: { threadId: 'thread', turnId: 'turn', questions: [{ id: 'q', header: 'Pick', question: 'Pick?' }] } })
    } else defaultReply(m, c)
  })
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => enabled()).open(options('codex'))
  session.onPermission(async request => { const answer = await permissions.request(request); settled = true; return answer })
  const result = collect(session.send('ask'))
  await shown
  if (resolution === 'resolved') child.emitMessage({ method: 'serverRequest/resolved', params: { threadId: 'thread', requestId: 'question-request' } })
  else if (resolution === 'cancel') await session.cancel()
  else if (resolution === 'close') await session.close()
  else if (resolution === 'exit') child.kill()
  else child.emitMessage({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: resolution } } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(permissions.current(), null)
  assert.equal(settled, true)
  permissions.answer(requestId, { decision: 'allow', answers: { q: ['late'] } })
  assert.equal(child.sent.some(m => m.id === 'question-request'), false)
  if (resolution === 'resolved' || resolution === 'cancel') child.emitMessage({ method: 'turn/completed', params: { turn: { id: 'turn' } } })
  await result
  await session.close()
})

for (const message of ['Codex turn/start timed out', 'Authentication required', 'Model unavailable', 'Network connection lost', 'Invalid params: input is empty', 'collaborationMode: model invalid', 'collaborationMode: network unavailable']) test(`Codex does not retry an ambiguous turn failure: ${message}`, async () => {
  const features = enabled()
  const child = new Child((m, c) => m.method === 'turn/start' ? c.emitMessage({ id: m.id, error: { message } }) : defaultReply(m, c))
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => features).open(options('codex'))
  await session.setPermissionMode!('plan')
  const events = await collect(session.send('once'))
  assert.equal(child.sent.filter(m => m.method === 'turn/start').length, 1)
  assert.equal(features.enabled.collaborationMode, true)
  assert.ok(events.some(event => event.t === 'error'))
  await session.close()
})

for (const message of ['turn/start.collaborationMode requires experimentalApi capability', 'Invalid params: unknown field `collaborationMode`']) test(`Codex retries an explicit collaboration field rejection: ${message}`, async () => {
  const features = enabled()
  const child = new Child((m, c) => m.params?.collaborationMode ? c.emitMessage({ id: m.id, error: { message } }) : defaultReply(m, c))
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => features).open(options('codex'))
  await session.setPermissionMode!('plan')
  await collect(session.send('once'))
  assert.equal(child.sent.filter(m => m.method === 'turn/start').length, 2)
  assert.equal(features.enabled.collaborationMode, false)
  await session.close()
})

test('Codex sends default after repeated permission changes between turns', async () => {
  const child = new Child(defaultReply)
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => enabled()).open(options('codex'))
  await session.setPermissionMode!('plan')
  await collect(session.send('plan'))
  const normal = (await session.readPermissionMode!()).modes.find(mode => mode !== 'plan')!
  await session.setPermissionMode!(normal)
  await session.setPermissionMode!(normal)
  await session.setPermissionMode!('plan')
  await session.setPermissionMode!(normal)
  await session.setPermissionMode!(normal)
  await collect(session.send('execute'))
  assert.deepEqual(child.sent.filter(m => m.method === 'turn/start').map(m => m.params.collaborationMode.mode), ['plan', 'default'])
  await session.close()
})

test('Codex merges concurrent version probes with a valid feature cache per account home', async () => {
  const { writeFileSync } = await import('node:fs')
  const cache = path.join(logDir, 'valid-features.json')
  writeFileSync(cache, JSON.stringify({ ...enabled(), shapes: { remoteControl: false, methods: [] }, version: 'codex-cli cached' }))
  let calls = 0
  const spawn = () => {
    calls++
    const child = new Child(() => undefined)
    setImmediate(() => { child.stdout.write('codex-cli cached'); child.stdout.end(); child.exitCode = 0; child.emit('close', 0) })
    return child.asChild()
  }
  const acc = options('codex').acc
  await Promise.all([detectCodexFeatures(spawn, acc, cache), detectCodexFeatures(spawn, acc, cache)])
  await detectCodexFeatures(spawn, acc, cache)
  assert.equal(calls, 1)
  await detectCodexFeatures(spawn, { ...acc, home: path.join(logDir, 'other') }, cache)
  assert.equal(calls, 2)
})

const predictionReply = (text: string | null, extra?: (m: any, c: Child) => boolean) => (m: any, c: Child) => {
  if (extra?.(m, c)) return
  if (m.id === undefined || !m.method) return
  if (m.method === 'thread/prediction/request') { c.reply(m, {}); c.emitMessage({ method: 'thread/prediction/updated', params: { threadId: m.params.threadId, sourceTurnId: m.params.sourceTurnId, result: { type: 'completed', text } } }); return }
  c.reply(m, m.method === 'thread/start' ? { thread: { id: 'thread' }, approvalPolicy: 'never' } : { turn: { id: 'turn-1' } })
  if (m.method === 'turn/start') c.emitMessage({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn-1', status: 'completed' } } })
}
const settle = () => new Promise(r => setTimeout(r, 20))

test('codex composer prediction: official request after a completed turn delivers the predicted text', async () => {
  const child = new Child(predictionReply('  run the tests  '))
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => enabled()).open(options('codex'))
  const got = [] as string[]
  session.onPromptSuggestion!(t => got.push(t))
  assert.equal((await collect(session.send('say hi'))).at(-1).t, 'done')
  await settle()
  const req = child.sent.find(m => m.method === 'thread/prediction/request')
  assert.deepEqual(req.params, { threadId: 'thread', sourceTurnId: 'turn-1' })
  assert.deepEqual(got, ['run the tests'])
  await session.close()
})

test('codex composer prediction: null text or feature off shows nothing', async () => {
  const child = new Child(predictionReply(null))
  const session = await new CodexAdapter(() => child.asChild(), undefined, undefined, undefined, async () => enabled()).open(options('codex'))
  const got = [] as string[]
  session.onPromptSuggestion!(t => got.push(t))
  await collect(session.send('say hi')); await settle()
  assert.equal(got.length, 0)
  await session.close()
  const off = new Child(predictionReply('x'))
  const offSession = await new CodexAdapter(() => off.asChild(), undefined, undefined, undefined, async () => noCodexFeatures()).open(options('codex'))
  offSession.onPromptSuggestion!(t => got.push(t))
  assert.equal((await collect(offSession.send('say hi'))).at(-1).t, 'done'); await settle()
  assert.equal(off.sent.some(m => m.method === 'thread/prediction/request'), false)
  assert.equal(got.length, 0)
  await offSession.close()
})

test('codex composer prediction: missing method turns the feature off without breaking the conversation', async () => {
  const features = enabled(), notices: string[] = []
  const child = new Child(predictionReply('x', (m, c) => m.method === 'thread/prediction/request' ? (c.emitMessage({ id: m.id, error: { code: -32601, message: 'Method not found' } }), true) : false))
  const session = await new CodexAdapter(() => child.asChild(), path.join(logDir, 'predict-off.json'), m => notices.push(m), undefined, async () => features).open(options('codex'))
  const got = [] as string[]
  session.onPromptSuggestion!(t => got.push(t))
  assert.equal((await collect(session.send('say hi'))).at(-1).t, 'done'); await settle()
  assert.equal(features.enabled['thread/prediction/request'], false)
  assert.equal(features.enabled['item/tool/requestUserInput'], true)
  assert.equal(got.length, 0)
  assert.equal((await collect(session.send('again'))).at(-1).t, 'done'); await settle()
  assert.equal(child.sent.filter(m => m.method === 'thread/prediction/request').length, 1)
  await session.close()
})
