import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { initLog } from '../src/main/log'
const logDir = mkdtempSync(path.join(tmpdir(), 'hanul-gaps2-'))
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

test('Claude background completion starts an unsolicited stream and keeps CLI ordering for queued input', async () => {
  const child = new Child((m, c) => { claudeInit(m, c); if (m.type === 'user' && c.sent.filter(v => v.type === 'user').length === 1) { c.emitMessage({ type: 'assistant', uuid: 'started', message: { content: [{ type: 'text', text: 'STARTED' }] } }); c.emitMessage({ type: 'result', subtype: 'success', result: 'STARTED' }) } })
  const session = await new ClaudeAdapter(() => child.asChild()).open(options('claude'))
  await session.ready
  const turns: Promise<any[]>[] = []
  const notices: any[] = []
  session.onNotice!(event => notices.push(event))
  session.onUnsolicited!(stream => { turns.push(collect(stream)) })
  assert.equal((await collect(session.send('background', { note: 'private memo' }))).at(-1).text, 'STARTED')
  for (const subtype of ['task_updated', 'task_notification', 'background_tasks_changed', 'init']) child.emitMessage({ type: 'system', subtype, task_id: 'bg', summary: 'finished', status: 'completed' })
  child.emitMessage({ type: 'assistant', uuid: 'read', message: { content: [{ type: 'tool_use', id: 'read-tool', name: 'Read', input: {} }] } })
  await tick()
  await (session as any).enqueue('user during background reply', { userMessageId: 'queued-user' })
  // VS Code's host keeps a command pending only while the CLI reports its UUID as queued.
  child.emitMessage({ type: 'command_lifecycle', state: 'queued', command_uuid: 'queued-user' })
  child.emitMessage({ type: 'control_request', request_id: 'hook', request: { subtype: 'hook_callback', callback_id: 'hanul-note' } })
  child.emitMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read-tool', content: 'BGDONE' }] } })
  child.emitMessage({ type: 'stream_event', event: { type: 'message_start', message: { id: 'stream' } } })
  child.emitMessage({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'BGDONE' } } })
  child.emitMessage({ type: 'assistant', uuid: 'reply', message: { id: 'stream', content: [{ type: 'text', text: 'BGDONE' }] } })
  child.emitMessage({ type: 'result', subtype: 'success' })
  child.emitMessage({ type: 'command_lifecycle', state: 'started', command_uuid: 'queued-user' })
  child.emitMessage({ type: 'assistant', uuid: 'queued', message: { content: [{ type: 'text', text: 'queued reply' }] } })
  child.emitMessage({ type: 'result', subtype: 'success', user_message_uuid: 'queued-user' })
  assert.equal(turns.length, 2)
  const [background, queued] = await Promise.all(turns)
  assert.equal(background.filter(e => e.t === 'done').length, 1)
  assert.equal(background.find(e => e.t === 'text').delta, 'BGDONE')
  assert.equal(background.filter(e => e.t === 'tool').length, 2)
  assert.deepEqual(queued.find(e => e.t === 'user'), { t: 'user', id: 'queued-user', text: 'user during background reply' })
  assert.equal(queued.filter(e => e.t === 'done').length, 1)
  assert.ok(!notices.some(e => e.kind === 'task_notification'))
  assert.deepEqual(child.sent.find(m => m.type === 'control_response' && m.response.request_id === 'hook').response.response, {})
  let suggestion = ''
  session.onPromptSuggestion!(s => { suggestion = s })
  child.emitMessage({ type: 'prompt_suggestion', suggestion: 'wrong' })
  await tick(); assert.equal(suggestion, '')
  await session.close()
})

for (const suppressed of [false, true]) test(`Claude official permission suggestions and display metadata, suppressed=${suppressed}`, async () => {
  const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'echo:*' }], behavior: 'allow', destination: 'session' }]
  const child = new Child((m, c) => {
    claudeInit(m, c)
    if (m.type === 'user') c.emitMessage({ type: 'control_request', request_id: 'permission', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'echo hi' }, title: 'Title', display_name: 'Shell', description: 'Description', decision_reason: '\u001b[31mReason\u001b[0m', blocked_path: '/blocked', permission_suggestions: suggestions, suppress_always_allow_rule: suppressed } })
    if (m.type === 'control_response' && m.response.request_id === 'permission') c.emitMessage({ type: 'result', subtype: 'success' })
  })
  const session = await new ClaudeAdapter(() => child.asChild()).open(options('claude'))
  session.onPermission(async request => {
    assert.equal(request.title, 'Title'); assert.equal(request.displayName, 'Shell')
    assert.equal(request.description, 'Description'); assert.equal(request.decisionReason, 'Reason'); assert.equal(request.blockedPath, '/blocked')
    assert.equal(request.canAlwaysAllow, !suppressed)
    return 'always'
  })
  await collect(session.send('hi'))
  const response = child.sent.find(m => m.type === 'control_response' && m.response.request_id === 'permission').response.response
  assert.equal(response.behavior, suppressed ? 'deny' : 'allow')
  assert.deepEqual(response.updatedPermissions, suppressed ? undefined : suggestions)
  await session.close()
})

import { fixture, waitFor } from './fakes'
import { EventQueue } from '../src/main/adapters/process'
import type { AiEvent } from '../src/main/adapters/types'
test('conversation renders unsolicited turns without a user bubble and refreshes history', async () => {
  const f = fixture()
  try {
    let receive: ((stream: AsyncIterable<AiEvent>) => void) | undefined
    const open = f.adapters.claude.open.bind(f.adapters.claude)
    f.adapters.claude.open = async options => {
      const session = await open(options)
      session.onUnsolicited = handler => { receive = handler }
      return session
    }
    const service = f.createService()
    const conversation = service.create(f.project.id, 'background', 'claude')
    service.send(conversation.id, 'start')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const session = f.adapters.claude.sessions[0]
    session.emit({ t: 'done', text: 'STARTED' })
    // Deliberately start while the previous turn is still finalizing.
    const queue = new EventQueue()
    receive!(queue.read())
    await waitFor(() => service.snapshot(conversation.id).active && service.snapshot(conversation.id).startedAt !== undefined && !(service as any).state(conversation.id).unsolicitedReady)
    queue.push({ t: 'text', id: 'bg-stream', delta: 'BG' })
    queue.push({ t: 'tool', id: 'read', name: 'Read', phase: 'start' })
    await waitFor(() => service.snapshot(conversation.id).progress.includes('Read'))
    assert.equal(service.snapshot(conversation.id).messages.filter(m => m.role === 'user').length, 1)
    const records = f.adapters.claude.records.get(session.sessionId)!
    records.push({ type: 'assistant', uuid: 'bg-history', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text: 'BGDONE' }] } })
    f.adapters.claude.revision++
    queue.push({ t: 'reply', id: 'bg-history', replaces: 'bg-stream', text: 'BGDONE' })
    queue.push({ t: 'done', text: 'BGDONE' }); queue.end()
    await waitFor(() => !service.snapshot(conversation.id).active)
    const snapshot = service.snapshot(conversation.id)
    assert.equal(snapshot.messages.filter(m => m.text.includes('BGDONE')).length, 1)
    assert.deepEqual(session.sent, ['start'])
    assert.equal(snapshot.progress, '')
  } finally { await f.cleanup() }
})

test('an unsolicited turn arriving during user-turn preparation shares the CLI queue', async () => {
  const f = fixture()
  try {
    let receive: ((stream: AsyncIterable<AiEvent>) => void) | undefined
    const open = f.adapters.claude.open.bind(f.adapters.claude)
    f.adapters.claude.open = async options => {
      const session = await open(options)
      session.onUnsolicited = handler => { receive = handler }
      return session
    }
    const service = f.createService()
    const conversation = service.create(f.project.id, 'race', 'claude')
    service.send(conversation.id, 'first')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const session = f.adapters.claude.sessions[0]
    session.emit({ t: 'done', text: 'STARTED' })
    await waitFor(() => !service.snapshot(conversation.id).active)
    let release: () => void = () => undefined
    const gate = new Promise<void>(resolve => { release = resolve })
    const refresh = (service as any).refreshSettings.bind(service)
    ;(service as any).refreshSettings = async (...args: any[]) => { await gate; return refresh(...args) }
    const queue = new EventQueue()
    const enqueued: string[] = []
    session.enqueue = async text => { enqueued.push(text) }
    service.send(conversation.id, 'second')
    receive!(queue.read())
    queue.push({ t: 'reply', id: 'background', text: 'BGDONE' })
    queue.push({ t: 'done', text: 'BGDONE' })
    release()
    await waitFor(() => enqueued.length === 1)
    queue.push({ t: 'reply', id: 'second-reply', text: 'second reply' })
    queue.push({ t: 'done', text: 'second reply' }); queue.end()
    await waitFor(() => !service.snapshot(conversation.id).active)
    assert.deepEqual(enqueued, ['second'])
    assert.deepEqual(session.sent, ['first'])
    assert.equal(service.snapshot(conversation.id).messages.filter(m => m.text === 'BGDONE').length, 1)
    assert.equal(service.snapshot(conversation.id).messages.filter(m => m.text === 'second reply').length, 1)
  } finally { await f.cleanup() }
})

test('Claude task messages add no conversation lines (official webview) and a missing permission suggestion disables always allow', async () => {
  const child = new Child((m, c) => {
    claudeInit(m, c)
    if (m.type === 'user') {
      for (const subtype of ['task_started', 'task_progress', 'task_notification']) c.emitMessage({ type: 'system', subtype, description: 'Running', summary: 'Summary', status: 'completed' })
      c.emitMessage({ type: 'control_request', request_id: 'no-suggestions', request: { subtype: 'can_use_tool', tool_name: 'Read', input: { file_path: 'test.txt' } } })
    }
    if (m.type === 'control_response' && m.response.request_id === 'no-suggestions') c.emitMessage({ type: 'result', subtype: 'success' })
  })
  const session = await new ClaudeAdapter(() => child.asChild()).open(options('claude'))
  session.onPermission(async request => { assert.equal(request.canAlwaysAllow, false); assert.equal(request.title, undefined); assert.equal(request.detail, 'test.txt'); return 'allow' })
  const events = await collect(session.send('test'))
  assert.deepEqual(events.filter(event => event.t === 'notice'), [])
  const response = child.sent.find(m => m.type === 'control_response' && m.response.request_id === 'no-suggestions').response.response
  assert.equal(response.behavior, 'allow'); assert.equal(response.updatedPermissions, undefined)
  await session.close()
})

test('Claude history hides AI-initiated user records (official origin kind) but keeps the reply', async () => {
  const { mapClaudeMessages } = await import('../src/main/transcript/index')
  const out = mapClaudeMessages([
    { type: 'user', uuid: 'u1', origin: { kind: 'human' }, message: { role: 'user', content: 'run it in background' } },
    { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'STARTED' }] } },
    { type: 'user', uuid: 'u2', origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification><status>completed</status></task-notification>' } },
    { type: 'assistant', uuid: 'a2', message: { content: [{ type: 'text', text: 'output is BGDONE' }] } },
  ], 'acc')
  const texts = out.map(m => m.text)
  assert.ok(!texts.some(t => t.includes('task-notification')))
  assert.deepEqual(texts.filter(t => /STARTED|BGDONE/.test(t)), ['STARTED', 'output is BGDONE'])
})

test('plan approval card never gets the AI-settings-folder warning for the plan file path', async () => {
  const { protect } = await import('../src/main/permission/index')
  const os = await import('node:os')
  const planFile = path.join(os.homedir(), '.claude', 'plans', 'x.md')
  const base = { id: 'p', provider: 'claude', tool: 'ExitPlanMode', kind: 'other', detail: planFile, raw: { tool_name: 'ExitPlanMode', input: { plan: '# p', planFilePath: planFile } } } as any
  assert.equal(protect({ ...base, card: { type: 'plan', input: base.raw.input } }).warning, undefined)
  assert.ok(protect({ ...base, tool: 'Write', kind: 'file', card: undefined }).warning)
})
