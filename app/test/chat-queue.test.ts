import './helpers/i18n'
import assert from 'node:assert/strict'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { EventQueue } from '../src/main/adapters/process'
import { applyEchoMessages } from '../src/shared/ipc-types'
import { fixture, waitFor } from './fakes'

test('Claude keeps a message outside the transcript until echo, including when history is read early', async () => {
  const f = fixture()
  f.adapters.codex.readUsage = async () => ({ windows: [{ label: 'primary', percent: 20 }], checkedAt: Date.now() })
  const service = f.createService()
  const adapter = f.adapters.claude
  const open = adapter.open.bind(adapter)
  const delivery = new EventQueue()
  const sent: { id?: string; text: string }[] = []
  adapter.open = async options => Object.assign(await open(options), {
    async *send(text: string, opts?: { userMessageId?: string }) {
      sent.push({ id: opts?.userMessageId, text })
      yield* delivery.read()
    }
  })
  const { id } = service.create(f.project.id, '', 'claude')
  try {
    const { taskIds: [taskId] } = service.orchestra.dispatch(id, [{ title: '조회', prompt: '읽기 전용', files: [], readOnly: true, worker: 'codex' }])
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '결과' })
    await waitFor(() => sent.length === 1)

    const session = adapter.sessions[0]
    session.enqueue = async (text, opts) => { sent.push({ id: opts?.userMessageId, text }) }
    await service.send(id, '다음 질문')
    assert.deepEqual(service.claudePendingInput(id), { pendingSends: ['다음 질문'], pendingSendReason: undefined })
    assert.equal(service.snapshot(id).messages.some(message => message.role === 'user'), false)
    assert.equal(sent.length, 2)
    assert.equal(service.orchestra.status(id, taskId)[0].status, 'done')

    const userId = sent[1].id!
    const sessionId = adapter.sessions[0].sessionId
    adapter.records.get(sessionId)!.push(
      { type: 'user', uuid: userId, message: { content: sent[1].text } },
      { type: 'assistant', uuid: 'reply', message: { content: [{ type: 'text', text: '응답' }] } }
    )
    await service.refreshForView(id)
    const before = service.snapshot(id)
    assert.equal(before.messages.some(message => message.id === userId), false)
    const reply = before.messages.find(message => message.text === '응답')
    assert.ok(reply)
    const replay = { t: 'user', id: userId, text: sent[1].text } as const
    delivery.push({ ...replay })
    await waitFor(() => service.snapshot(id).pendingSends?.length === 0)
    const echo = f.notifications.map(({ event }) => event).find(event => event.t === 'user' && event.id === userId)
    assert.ok(echo?.t === 'user' && echo.display)
    assert.equal(echo.acknowledged, true)
    assert.deepEqual(echo.pendingSends, [])
    const order = [userId, reply.id]
    const relevantIds = (messages: typeof before.messages) => messages.map(message => message.id).filter(id => order.includes(id))
    const shown = applyEchoMessages(before.messages, echo.display, echo.beforeId)
    assert.deepEqual(relevantIds(shown), order)
    assert.deepEqual(relevantIds(applyEchoMessages(shown, echo.display, echo.beforeId)), order)
    assert.deepEqual(relevantIds(service.snapshot(id).messages), order)
  } finally {
    delivery.end()
    await f.cleanup()
  }
})

function streamingClaude(capabilities: string[] = []) {
  const f = fixture()
  const service = f.createService()
  const stdout = new PassThrough()
  const sent: { type: string; uuid: string; request_id?: string; request?: { subtype: string } }[] = []
  const child = Object.assign(new EventEmitter(), {
    stdout, stderr: new PassThrough(), exitCode: null as number | null, signalCode: null,
    stdin: new Writable({ write(chunk, _encoding, done) { sent.push(JSON.parse(String(chunk))); done() } }),
    kill() { child.exitCode = 0; child.emit('exit', 0, null); child.emit('close', 0, null); return true }
  })
  const emit = (message: object) => stdout.write(JSON.stringify(message) + '\n')
  const adapter = new ClaudeAdapter(() => child as unknown as ChildProcessWithoutNullStreams)
  f.adapters.claude.open = async opts => {
    const session = await adapter.open(opts)
    emit({ type: 'system', subtype: 'init', session_id: 'test-session', capabilities })
    return Object.assign(session, {
      async readSettings() { return { model: 'default', effort: 'default' } },
      readPermissionMode: undefined
    })
  }
  const respond = (request_id: string, response: object) => emit({ type: 'control_response', response: { subtype: 'success', request_id, response } })
  return { f, service, sent, emit, respond }
}

test('Claude queue reason follows official compaction status and clears at the boundary', async () => {
  const { f, service, sent, emit } = streamingClaude()
  try {
    const { id } = service.create(f.project.id, '', 'claude')
    await service.send(id, '질문')
    await waitFor(() => sent.some(message => message.type === 'user'))
    const uuid = sent.find(message => message.type === 'user')!.uuid
    emit({ type: 'system', subtype: 'status', status: 'compacting' })
    await waitFor(() => service.snapshot(id).pendingSendReason === 'compacting')
    assert.deepEqual(service.snapshot(id).pendingSends, ['질문'])
    assert.equal(service.snapshot(id).messages.some(message => message.role === 'user'), false)
    emit({ type: 'system', subtype: 'status', status: null })
    await waitFor(() => service.snapshot(id).pendingSendReason === undefined)
    emit({ type: 'system', subtype: 'status', status: 'compacting' })
    await waitFor(() => service.snapshot(id).pendingSendReason === 'compacting')
    emit({ type: 'system', subtype: 'compact_boundary' })
    await waitFor(() => service.snapshot(id).pendingSendReason === undefined)
    assert.deepEqual(service.snapshot(id).pendingSends, ['질문'])
    emit({ type: 'user', uuid, isReplay: true, message: { content: '질문' } })
    await waitFor(() => service.snapshot(id).pendingSends?.length === 0)
    assert.equal(service.snapshot(id).messages.filter(message => message.id === uuid).length, 1)
    emit({ type: 'result', result: '', user_message_uuid: uuid })
    await waitFor(() => !service.snapshot(id).active)
  } finally {
    await f.cleanup()
  }
})

for (const ending of ['result', 'error', 'interrupt'] as const) {
  test(`Claude keeps unstarted inputs after ${ending} and settles only the matching UUID`, async () => {
    const { f, service, sent, emit, respond } = streamingClaude()
    try {
      const { id } = service.create(f.project.id, '', 'claude')
      await service.send(id, '첫 질문')
      const users = () => sent.filter(message => message.type === 'user')
      await waitFor(() => users().length === 1)
      const lifecycle = (uuid: string, state: string) => emit({ type: 'command_lifecycle', command_uuid: uuid, state })
      const first = users()[0].uuid
      lifecycle(first, 'started')
      await waitFor(() => service.snapshot(id).messages.some(message => message.id === first))

      for (const prompt of ['시작 신호', '되돌림', '취소 대상', '폐기 대상', '거절 대상']) await service.send(id, prompt)
      const [, second, third, cancelled, discarded, refused] = users().map(message => message.uuid)
      for (const uuid of [second, third, cancelled, discarded, refused]) lifecycle(uuid, 'queued')
      const pending = () => service.snapshot(id).pendingSends
      const messages = () => service.snapshot(id).messages
      let interrupt: Promise<void> | undefined
      if (ending === 'interrupt') {
        const initialize = sent.find(message => message.request?.subtype === 'initialize')
        if (initialize?.request_id) respond(initialize.request_id, {})
        interrupt = service.cancel(id)
        await waitFor(() => sent.some(message => message.request?.subtype === 'interrupt'))
      }
      if (ending === 'result') emit({ type: 'result', user_message_uuid: first, result: '첫 답' })
      else emit({ type: 'error', message: '현재 턴 종료' })
      await waitFor(() => !service.snapshot(id).active)
      assert.deepEqual(pending(), ['시작 신호', '되돌림', '취소 대상', '폐기 대상', '거절 대상'])

      if (interrupt) {
        const request = sent.find(message => message.request?.subtype === 'interrupt')!
        assert.deepEqual(request.request, { subtype: 'interrupt' })
        respond(request.request_id!, { still_queued: [second, 'internal'], cancelled: [cancelled] })
        await interrupt
      } else lifecycle(cancelled, 'cancelled')
      lifecycle(discarded, 'discarded')
      lifecycle(refused, 'refused')
      await waitFor(() => pending()?.length === 2)
      assert.deepEqual(pending(), ['시작 신호', '되돌림'])
      assert.equal(messages().some(message => [cancelled, discarded, refused].includes(message.id)), false)

      lifecycle(second, 'started')
      await waitFor(() => messages().some(message => message.id === second))
      assert.deepEqual(pending(), ['되돌림'])
      emit({ type: 'user', uuid: second, isReplay: true, message: { content: '시작 신호' } })
      emit({ type: 'result', user_message_uuid: second, result: '둘째 답' })
      await waitFor(() => !service.snapshot(id).active)
      assert.equal(messages().filter(message => message.id === second).length, 1)
      assert.deepEqual(pending(), ['되돌림'])

      emit({ type: 'user', uuid: third, isReplay: true, message: { content: '되돌림' } })
      await waitFor(() => messages().some(message => message.id === third))
      assert.deepEqual(pending(), [])
      emit({ type: 'result', user_message_uuid: third, result: '셋째 답' })
      await waitFor(() => !service.snapshot(id).active)
    } finally {
      await f.cleanup()
    }
  })
}

test('Claude only exposes confirmed local inputs and restores the selected UUID during interrupt', async () => {
  const { f, service, sent, emit, respond } = streamingClaude(['lifecycle_idle_v1', 'interrupt_send_now_v1'])
  try {
    const { id } = service.create(f.project.id, '', 'claude')
    const users = () => sent.filter(m => m.type === 'user')
    const lifecycle = (uuid: string, state: string) => emit({ type: 'command_lifecycle', command_uuid: uuid, state })
    await service.send(id, 'first')
    await waitFor(() => users().length === 1)
    lifecycle(users()[0].uuid, 'queued')
    assert.equal(service.snapshot(id).queuedInputs, undefined)
    lifecycle(users()[0].uuid, 'started')
    await waitFor(() => service.snapshot(id).messages.length > 0)
    await service.send(id, 'same')
    const attachment = { path: f.project.path, name: 'folder', kind: 'folder' as const, size: 0 }
    await service.send(id, 'same', [attachment])
    const [, one, two] = users()
    lifecycle('remote', 'queued')
    lifecycle(one.uuid, 'queued')
    lifecycle(two.uuid, 'queued')
    await waitFor(() => service.snapshot(id).queuedInputs?.length === 2)
    const snapshot = service.snapshot(id)
    assert.deepEqual(snapshot.queuedInputs?.map(row => row.id), [one.uuid, two.uuid])
    const initialize = sent.find(m => m.request?.subtype === 'initialize')
    if (initialize?.request_id) respond(initialize.request_id, {})
    assert.equal(snapshot.sendNow, 'ready')
    assert.equal(await service.sendNow(id, one.uuid, snapshot.sessionId), undefined)
    assert.equal(await service.sendNow(id, two.uuid, 'other-session'), undefined)
    assert.equal(await service.cancelFollowup(id, two.uuid, true, 'other-session'), undefined)
    const edit = service.cancelFollowup(id, two.uuid, true, snapshot.sessionId)
    const stop = service.cancel(id)
    await waitFor(() => sent.some(m => m.request?.subtype === 'interrupt') && sent.some(m => m.request?.subtype === 'cancel_async_message'))
    const cancel = sent.find(m => m.request?.subtype === 'cancel_async_message')!
    assert.deepEqual(cancel.request, { subtype: 'cancel_async_message', message_uuid: two.uuid })
    assert.equal(service.snapshot(id).sendNow, 'blocked')
    assert.equal(await service.sendNow(id, two.uuid, snapshot.sessionId), undefined)
    respond(cancel.request_id!, { cancelled: false })
    respond(sent.find(m => m.request?.subtype === 'interrupt')!.request_id!, { still_queued: [one.uuid] })
    await stop
    lifecycle(two.uuid, 'cancelled')
    assert.deepEqual(await edit, { text: 'same', attachments: [attachment] })
    await waitFor(() => service.snapshot(id).pendingSends?.length === 1)
    assert.equal(service.snapshot(id).queuedInputs?.[0].id, one.uuid)
    const late = service.cancelFollowup(id, one.uuid, true, snapshot.sessionId)
    await waitFor(() => sent.filter(m => m.request?.subtype === 'cancel_async_message').length === 2)
    lifecycle(one.uuid, 'started')
    respond(sent.findLast(m => m.request?.subtype === 'cancel_async_message')!.request_id!, { cancelled: false })
    await assert.rejects(late, /이미 Claude에 전달된 메시지입니다/)
    emit({ type: 'result', result: 'done' })
  } finally { await f.cleanup() }
})

for (const ending of ['answered', 'cancelled'] as const) test(`a message sent during a worker delivery reaches Claude at once and holds a reserved lead switch until it is ${ending}`, async () => {
  const { f, service, sent, emit } = streamingClaude()
  f.adapters.codex.readUsage = async () => ({ windows: [{ label: 'primary', percent: 20 }], checkedAt: Date.now() })
  try {
    const { id } = service.create(f.project.id, '', 'claude')
    const users = () => sent.filter(message => message.type === 'user')
    const lifecycle = (uuid: string, state: string) => emit({ type: 'command_lifecycle', command_uuid: uuid, state })
    const { taskIds: [taskId] } = service.orchestra.dispatch(id, [{ title: '조회', prompt: '읽기 전용', files: [], readOnly: true, worker: 'codex' }])
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '결과' })
    await waitFor(() => users().length === 1)
    lifecycle(users()[0].uuid, 'started')
    await waitFor(() => service.snapshot(id).messages.some(message => message.taskId === taskId))

    await service.send(id, '다음 질문')
    assert.equal(users().length, 2)
    const { uuid } = users()[1]
    lifecycle(uuid, 'queued')
    await service.orchestra.call(id, 'switch_lead', { provider: 'codex' })
    emit({ type: 'result', user_message_uuid: users()[0].uuid, result: '결과 확인' })
    await waitFor(() => !service.snapshot(id).active)
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.deepEqual(service.snapshot(id).pendingSends, ['다음 질문'])
    assert.equal(service.snapshot(id).account?.provider, 'claude')

    if (ending === 'answered') {
      lifecycle(uuid, 'started')
      await waitFor(() => service.snapshot(id).messages.some(message => message.id === uuid))
      emit({ type: 'result', user_message_uuid: uuid, result: '답변' })
    } else lifecycle(uuid, 'cancelled')
    await waitFor(() => service.snapshot(id).account?.provider === 'codex' && !service.snapshot(id).switching)
    assert.equal(users().length, 2)
  } finally { await f.cleanup() }
})

test('a queued message taken back for editing is returned even if the lead changes meanwhile', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { id } = service.create(f.project.id, '', 'codex')
    await service.send(id, '첫 말')
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const session = f.adapters.codex.sessions[0]
    session.emit({ t: 'done', text: '답' })
    await waitFor(() => !service.snapshot(id).active)
    const draft = { text: '대기 글', attachments: [{ path: f.project.path, name: 'folder', kind: 'folder' as const, size: 0 }] }
    let deleted!: (value: typeof draft) => void
    Object.assign(session, { deleteFollowup: () => new Promise(resolve => { deleted = resolve }) })
    const edit = service.cancelFollowup(id, 'item', true, service.snapshot(id).sessionId)
    await service.switchLead(id, 'claude', 'default', undefined, true)
    deleted(draft)
    assert.deepEqual(await edit, draft)
  } finally { await f.cleanup() }
})
