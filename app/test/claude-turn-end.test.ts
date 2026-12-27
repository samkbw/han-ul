import './helpers/i18n'
import assert from 'node:assert/strict'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { ClaudeAdapter, claudeTaskActivity } from '../src/main/adapters/claude'
import type { AiEvent, LeadInput } from '../src/main/adapters/types'
import { mapClaudeMessages } from '../src/main/transcript'
import { applyTranscriptEvent, mergeTranscript, type Message } from '../src/shared/ipc-types'
import { fixture } from './fakes'

async function open(role: 'lead' | 'worker' = 'lead', capabilities = ['msg_lifecycle_v1']) {
  const child = new EventEmitter()
  const stdout = new PassThrough()
  const emit = (message: unknown) => stdout.write(JSON.stringify(message) + '\n')
  const requests: any[] = []
  const respond = (requestId: string, error?: string) => emit({ type: 'control_response',
    response: error ? { subtype: 'error', request_id: requestId, error } : { subtype: 'success', request_id: requestId } })
  const cli = Object.assign(child, {
    stdout, stderr: new PassThrough(),
    stdin: new Writable({ write(chunk, _encoding, done) {
      const message = JSON.parse(String(chunk))
      requests.push(message)
      if (message.request?.subtype === 'initialize') queueMicrotask(() => respond(message.request_id))
      done()
    } })
  })
  const session = await new ClaudeAdapter(() => cli as unknown as ChildProcessWithoutNullStreams).open({
    acc: { id: 'claude', home: process.cwd(), name: 'Claude', provider: 'claude' },
    cwd: process.cwd(), role, instructions: ''
  })
  emit({ type: 'system', subtype: 'init', capabilities })
  return { session, emit, requests, respond, cli }
}

async function collect(events: AsyncIterable<AiEvent>) {
  const all: AiEvent[] = []
  for await (const event of events) all.push(event)
  return all
}

const lifecycle = (id: string, state: string) => ({ type: 'command_lifecycle', command_uuid: id, state })
const replay = (id: string) => ({ type: 'user', isReplay: true, uuid: id, message: { content: id } })

test('Claude answers the prompt hook with the original error when leadNote fails', async () => {
  const f = fixture()
  const { session, emit, requests } = await open()
  const { orchestra } = f.createService()
  let failure: Error | undefined
  let delivered = false
  try {
    const turn = collect(session.send('question', {
      userMessageId: 'question',
      async leadNote(onDelivery) {
        onDelivery(() => { delivered = true })
        try { return await orchestra.leadNote('missing-conversation') }
        catch (error) { failure = error as Error; throw error }
      }
    }))
    emit(lifecycle('question', 'started'))
    emit({ type: 'control_request', request_id: 'hook-error', request: {
      subtype: 'hook_callback', callback_id: 'hanul-note', input: { hook_event_name: 'UserPromptSubmit', prompt: 'question' }
    } })
    await new Promise(resolve => setImmediate(resolve))
    emit({ type: 'result', user_message_uuid: 'question', result: 'ok' })
    await turn
    assert.ok(failure)
    assert.deepEqual(requests.filter(m => m.response?.request_id === 'hook-error'), [{
      type: 'control_response', response: { subtype: 'error', request_id: 'hook-error', error: failure.message }
    }])
    assert.equal(delivered, false)
  } finally { await f.cleanup() }
})

test('Claude sends the mode note once for the started input, even across a turn boundary', async () => {
  const { session, emit, requests } = await open()
  const turns: Promise<AiEvent[]>[] = []
  session.onUnsolicited?.(stream => { turns.push(collect(stream)) })
  const delivered: string[] = []
  const input = (id: string): LeadInput => ({
    userMessageId: id,
    async leadNote(onDelivery) {
      onDelivery(() => delivered.push(id))
      return 'private mode note'
    }
  })
  const hook = async (prompt: string) => {
    emit({ type: 'control_request', request_id: prompt, request: {
      subtype: 'hook_callback', callback_id: 'hanul-note', input: { hook_event_name: 'UserPromptSubmit', prompt }
    } })
    await new Promise(resolve => setImmediate(resolve))
    return requests.at(-1).response.response
  }
  const first = collect(session.send('first', input('first')))
  emit(lifecycle('first', 'started'))
  const enqueue = (session as typeof session & { enqueue(text: string, options: LeadInput): Promise<void> }).enqueue
  await enqueue('cancelled', input('cancelled'))
  emit(lifecycle('cancelled', 'queued'))
  emit(lifecycle('cancelled', 'cancelled'))
  await enqueue('next', input('next'))
  emit(lifecycle('next', 'queued'))
  emit({ type: 'result', user_message_uuid: 'first', result: 'ok' })
  await first
  assert.deepEqual(delivered, [])
  assert.deepEqual(await hook('unrelated'), {})
  emit(lifecycle('next', 'started'))
  assert.deepEqual(await hook('next'), { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'private mode note' } })
  assert.deepEqual(delivered, ['next'])
  assert.deepEqual(await hook('next'), {})
  emit({ type: 'result', user_message_uuid: 'next', result: 'ok' })
  const events = await turns[0]
  assert.deepEqual(events.filter(e => e.t === 'user').map(e => e.text), ['next'])
  assert.equal(requests.find(m => m.uuid === 'next').message.content, 'next')
})

test('one official result ends a turn with two absorbed inputs', { timeout: 2000 }, async () => {
  const { session, emit } = await open()
  const running = collect(session.send('first', { userMessageId: 'first' }))
  emit(lifecycle('first', 'started'))
  emit(replay('first'))
  for (const id of ['second', 'third']) {
    await (session as typeof session & { enqueue(text: string, options: { userMessageId: string }): Promise<void> }).enqueue(id, { userMessageId: id })
    emit(lifecycle(id, 'queued'))
  }
  emit({ type: 'result', num_turns: 0, origin: { kind: 'task-notification' } })
  for (const id of ['second', 'third']) {
    emit(replay(id))
    emit(lifecycle(id, 'started'))
    emit(lifecycle(id, 'completed'))
  }
  emit({ type: 'result', result: 'all answered', user_message_uuid: 'first', user_message_uuids: ['first', 'second', 'third'] })
  const events = await running
  assert.deepEqual(events.flatMap(event => event.t === 'user' ? [event.id] : []), ['first', 'second', 'third'])
  assert.deepEqual(events.filter(event => event.t === 'done'), [{ t: 'done', text: 'all answered' }])
  const next = collect(session.send('next', { userMessageId: 'next' }))
  emit({ ...lifecycle('first', 'completed'), idle: true })
  emit(lifecycle('next', 'started'))
  emit({ type: 'result', result: 'next answered', user_message_uuid: 'next' })
  assert.deepEqual((await next).filter(event => event.t === 'done'), [{ t: 'done', text: 'next answered' }])
})

test('a result ends the current Claude turn while queued input can start its own turn', { timeout: 2000 }, async () => {
  const { session, emit } = await open()
  const followups: Promise<AiEvent[]>[] = []
  session.onUnsolicited?.(stream => { followups.push(collect(stream)) })
  const stream = session.send('first', { userMessageId: 'first' })[Symbol.asyncIterator]()
  const first = stream.next()
  emit(lifecycle('first', 'started'))
  await (session as typeof session & { enqueue(text: string, options: { userMessageId: string }): Promise<void> }).enqueue('queued', { userMessageId: 'queued' })
  emit(lifecycle('queued', 'queued'))
  emit({ type: 'result', result: 'first answer', user_message_uuid: 'first' })
  assert.deepEqual((await first).value, { t: 'user', id: 'first', text: 'first' })
  assert.equal((await stream.next()).value?.t, 'inputSettled')
  assert.equal((await stream.next()).value?.t, 'done')
  assert.equal((await stream.next()).done, true)
  assert.equal(followups.length, 0)
  emit(replay('queued'))
  emit(lifecycle('queued', 'started'))
  emit({ type: 'result', result: 'queued answer', user_message_uuid: 'queued' })
  assert.equal(followups.length, 1)
  assert.deepEqual((await followups[0]).filter(event => event.t === 'user' || event.t === 'done'), [
    { t: 'user', id: 'queued', text: 'queued' },
    { t: 'done', text: 'queued answer' }
  ])
})

test('Claude interrupt waits for its matching control response and propagates errors', { timeout: 2000 }, async () => {
  const { session, requests, respond } = await open()
  let completed = false
  const interrupt = session.cancel().then(() => { completed = true })
  await new Promise(r => setImmediate(r))
  const request = requests.at(-1)
  assert.deepEqual(request.request, { subtype: 'interrupt' })
  respond('another-request')
  await new Promise(r => setImmediate(r))
  assert.equal(completed, false)
  respond(request.request_id)
  await interrupt
  assert.equal(completed, true)

  const rejected = assert.rejects(session.cancel(), /interrupt rejected/)
  await new Promise(r => setImmediate(r))
  respond(requests.at(-1).request_id, 'interrupt rejected')
  await rejected
})

test('unsolicited thinking settles into one history item using the official duration', { timeout: 2000 }, async () => {
  const { session, emit } = await open()
  let running: Promise<AiEvent[]> | undefined
  session.onUnsolicited?.(stream => { running = collect(stream) })
  const stream = (event: unknown) => emit({ type: 'stream_event', event })
  stream({ type: 'message_start', message: { id: 'm' } })
  stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
  stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'partial' } })
  const assistant = {
    type: 'assistant', uuid: 'a', thinking_duration_ms: 8137,
    message: { id: 'm', content: [{ type: 'thinking', thinking: 'final thought' }] }
  }
  emit(assistant)
  stream({ type: 'content_block_stop', index: 0 })
  emit({ type: 'result', result: 'done' })
  assert.ok(running)
  const activities = (await running).filter(event => event.t === 'activity')
  assert.equal(activities[0].activity.status, 'inProgress')
  assert.equal(activities[1].activity.thinking, 'partial')
  const live = activities.reduce<Message[]>((items, event) => applyTranscriptEvent(items, event, 'claude', 'claude'), [])
  const history = mapClaudeMessages([{ ...assistant, thinking_duration_ms: undefined, thinkingDurationMs: 8137 }], 'claude')
  assert.equal(live.length, 1)
  assert.deepEqual(live[0].activity, history[0].activity)
  assert.deepEqual(mergeTranscript(history, live), history)
})

// 실제 CLI 출력 순서(run_in_background): background_tasks_changed[1] → result → task_updated/notification → background_tasks_changed[] → 알림 턴 result
const bgTurn = (emit: (m: unknown) => void) => {
  emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1', task_type: 'local_bash' }] })
  emit({ type: 'system', subtype: 'task_started', task_id: 'b1', is_backgrounded: true })
  emit({ type: 'result', result: '끝나면 답하겠습니다', user_message_uuid: 'w' })
}
const bgDone = (emit: (m: unknown) => void) => {
  emit({ type: 'system', subtype: 'task_notification', task_id: 'b1', status: 'completed' })
  emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  emit({ type: 'result', result: '최종 답', num_turns: 1, origin: { kind: 'task-notification' } })
}

test('a failed result preserves the live Claude session, its background task and remote connection', async () => {
  const { session, emit, requests, cli } = await open()
  await session.ready
  const connecting = session.remoteControl!.toggle()
  await new Promise(resolve => setImmediate(resolve))
  emit({ type: 'control_response', response: { subtype: 'success', request_id: requests.at(-1).request_id,
    response: { session_url: 'https://example.invalid/session' } } })
  await connecting
  const first = collect(session.send('first'))
  await new Promise(resolve => setImmediate(resolve))
  emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'shell', task_type: 'local_bash' }] })
  emit({ type: 'result', is_error: true, result: 'rate limit' })
  assert.ok((await first).some(event => event.t === 'error'))
  assert.equal(session.alive!(), true)
  assert.equal(claudeTaskActivity(session)?.background, 1)
  assert.equal(session.remoteControl!.state.status, 'connected')
  const next = collect(session.send('next'))
  await new Promise(resolve => setImmediate(resolve))
  emit({ type: 'result', result: 'continued' })
  assert.ok((await next).some(event => event.t === 'done'))
  cli.emit('exit', 1)
  assert.equal(session.alive!(), false)
  assert.equal(claudeTaskActivity(session)?.background, 0)
  assert.equal(session.remoteControl!.state.status, 'disconnected')
})

for (const role of ['lead', 'worker'] as const) test(`${role} stops every background task before ending the process`, async () => {
  const { session, emit, requests, respond, cli } = await open(role)
  await session.ready
  emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'one' }, { task_id: 'two' }] })
  let killed = false
  Object.assign(cli, { exitCode: null, signalCode: null, kill() { killed = true; cli.emit('exit', 1) } })
  const closing = session.close()
  await new Promise(resolve => setImmediate(resolve))
  const stops = requests.filter(m => m.request?.subtype === 'stop_task')
  assert.deepEqual(stops.map(m => m.request.task_id), ['one', 'two'])
  respond(stops[0].request_id)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(killed, false)
  respond(stops[1].request_id)
  await closing
  assert.equal(killed, true)
  assert.equal(session.alive!(), false)
})

test('worker turn waits for background task notification turn and ends with its result', { timeout: 2000 }, async () => {
  const { session, emit } = await open('worker')
  const running = collect(session.send('w', { userMessageId: 'w' }))
  bgTurn(emit); bgDone(emit)
  assert.deepEqual((await running).filter(event => event.t === 'done'), [{ t: 'done', text: '최종 답' }])
})

test('lead turn still ends at the first official result even with background tasks', { timeout: 2000 }, async () => {
  const { session, emit } = await open('lead')
  const running = collect(session.send('w', { userMessageId: 'w' }))
  bgTurn(emit)
  assert.deepEqual((await running).filter(event => event.t === 'done'), [{ t: 'done', text: '끝나면 답하겠습니다' }])
})

test('cancel while a worker waits for background tasks ends the turn with the held reply', { timeout: 2000 }, async () => {
  const { session, emit, requests, respond } = await open('worker')
  const running = collect(session.send('w', { userMessageId: 'w' }))
  bgTurn(emit)
  await new Promise(r => setImmediate(r))
  const interrupt = session.cancel()
  await new Promise(r => setImmediate(r))
  respond(requests.at(-1).request_id)
  await interrupt
  assert.deepEqual((await running).filter(event => event.t === 'done'), [{ t: 'done', text: '끝나면 답하겠습니다' }])
})

test('queued lifecycle alone cannot enable cancellation without capability', async () => {
  const { session, emit } = await open()
  const running = collect(session.send('first', { userMessageId: 'first' }))
  emit(lifecycle('first', 'queued'))
  assert.equal(session.queuedInput?.('first'), false)
  emit(lifecycle('first', 'started'))
  emit({ type: 'result', result: 'done', user_message_uuid: 'first' })
  await running
})

test('Claude ignores remote and synthetic queue entries and settles cancellation before a late start', async () => {
  const { session, emit, requests } = await open('lead', ['lifecycle_idle_v1'])
  const running = collect(session.send('first', { userMessageId: 'first' }))
  emit(lifecycle('first', 'started'))
  const enqueue = (session as typeof session & { enqueue: (text: string, opts: object) => Promise<void> }).enqueue
  await enqueue('team', { userMessageId: 'team', synthetic: true })
  await enqueue('local', { userMessageId: 'local' })
  emit(lifecycle('remote', 'queued'))
  emit(lifecycle('team', 'queued'))
  emit(lifecycle('local', 'queued'))
  assert.equal(session.queuedInput?.('remote'), false)
  assert.equal(session.queuedInput?.('team'), false)
  assert.equal(session.queuedInput?.('local'), true)
  const action = session.cancelInput!('local')
  await new Promise(resolve => setImmediate(resolve))
  const request = requests.find(m => m.request?.subtype === 'cancel_async_message')
  emit({ type: 'control_response', response: { subtype: 'success', request_id: request.request_id, response: { cancelled: true } } })
  assert.equal(await action, 'cancelled')
  emit(lifecycle('local', 'started'))
  emit({ type: 'result', result: 'done', user_message_uuid: 'first' })
  assert.equal((await running).some(e => e.t === 'user' && e.id === 'local'), false)
})

test('unsupported cancel hides the actions and leaves the queued input intact', async () => {
  const { session, emit, requests, respond } = await open('lead', ['lifecycle_idle_v1'])
  const running = collect(session.send('first', { userMessageId: 'first' }))
  emit(lifecycle('first', 'queued'))
  const action = session.cancelInput!('first')
  await new Promise(resolve => setImmediate(resolve))
  respond(requests.find(m => m.request?.subtype === 'cancel_async_message').request_id, 'unsupported request')
  assert.equal(await action, 'settled')
  assert.equal(session.queuedInput?.('first'), false)
  emit(lifecycle('first', 'started'))
  emit({ type: 'result', result: 'done', user_message_uuid: 'first' })
  assert.equal((await running).some(e => e.t === 'user' && e.id === 'first'), true)
})

for (const outcome of ['nothing_waiting', 'delivering', 'stopped']) {
  test(`Claude send_now ${outcome} is independent of stop and cancellation`, async () => {
    const { session, emit, requests } = await open('lead', ['lifecycle_idle_v1', 'interrupt_send_now_v1'])
    const running = collect(session.send('first', { userMessageId: 'first' }))
    emit(lifecycle('first', 'started'))
    const enqueue = (session as typeof session & { enqueue: (text: string, opts: object) => Promise<void> }).enqueue
    for (const id of ['one', 'two']) {
      await enqueue(id, { userMessageId: id })
      emit(lifecycle(id, 'queued'))
    }
    const sending = session.sendNow!('two')
    assert.equal(session.sendNowState?.(), 'sending')
    assert.equal(await session.cancelInput!('one'), 'settled')
    const stop = session.cancel()
    await new Promise(resolve => setImmediate(resolve))
    const controls = requests.filter(m => m.request?.subtype === 'interrupt')
    assert.deepEqual(controls.map(m => m.request), [{ subtype: 'interrupt', send_now: true, message_uuid: 'two' }, { subtype: 'interrupt' }])
    const reply = (i: number, response: object) => emit({ type: 'control_response', response: { subtype: 'success', request_id: controls[i].request_id, response } })
    reply(1, { still_queued: ['two'], cancelled: ['one'] })
    await stop
    reply(0, { send_now: outcome, cancelled: ['two'] })
    assert.equal(await sending, outcome === 'nothing_waiting' ? '이미 Claude에 전달된 메시지입니다.' : '지금 보내는 중입니다.')
    assert.equal(session.queuedInput?.('one'), false)
    assert.equal(session.queuedInput?.('two'), true)
    assert.equal(session.sendNowState?.(), outcome === 'nothing_waiting' ? 'ready' : 'sending')
    emit({ type: 'result', result: 'done', user_message_uuid: 'first' })
    await running
    assert.equal(session.sendNowState?.(), 'ready')
  })
}

test('an aborted tool result ends the previous turn without losing the next queued message', async () => {
  const { session, emit } = await open('lead', ['lifecycle_idle_v1', 'interrupt_send_now_v1'])
  const turns: Promise<AiEvent[]>[] = []
  session.onUnsolicited?.(stream => { turns.push(collect(stream)) })
  const running = collect(session.send('first', { userMessageId: 'first' }))
  emit(lifecycle('first', 'started'))
  await (session as typeof session & { enqueue: (text: string, opts: object) => Promise<void> }).enqueue('next', { userMessageId: 'next' })
  emit(lifecycle('next', 'queued'))
  emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['tool failure'],
    terminal_reason: 'aborted_streaming', stop_reason: 'tool_use', user_message_uuid: 'first' })
  const first = await running
  assert.equal(first.some(e => e.t === 'error'), false)
  assert.equal(first.at(-1)?.t, 'done')
  emit(lifecycle('next', 'started'))
  emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['tool failure'],
    terminal_reason: 'api_error', user_message_uuid: 'next' })
  assert.equal((await turns[0]).at(-1)?.t, 'error')
})

test('Claude send now requires its own capability and is blocked by questions and permissions', async () => {
  const unsupported = await open('lead', ['lifecycle_idle_v1'])
  assert.equal(unsupported.session.sendNowState?.(), undefined)
  const { session, emit, requests } = await open('lead', ['lifecycle_idle_v1', 'interrupt_send_now_v1'])
  const running = collect(session.send('first', { userMessageId: 'first' }))
  emit(lifecycle('first', 'started'))
  await (session as typeof session & { enqueue: (text: string, opts: object) => Promise<void> }).enqueue('next', { userMessageId: 'next' })
  emit(lifecycle('next', 'queued'))
  for (const tool of ['AskUserQuestion', 'Bash']) {
    emit({ type: 'control_request', request_id: tool, request: { subtype: 'can_use_tool', tool_name: tool, input: {} } })
    assert.equal(session.sendNowState?.(), 'blocked')
    assert.equal(await session.sendNow!('next'), undefined)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(session.sendNowState?.(), 'ready')
  }
  assert.equal(requests.some(m => m.request?.send_now), false)
  emit({ type: 'result', result: 'done', user_message_uuid: 'first' })
  await running
})
