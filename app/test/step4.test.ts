import './helpers/i18n'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'
import type { ActiveInputSession } from '../src/shared/ipc-types'
import { fixture, waitFor } from './fakes'

class Child extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null; signalCode = null
  messages: any[] = []
  emitMessage(message: unknown) { this.stdout.write(JSON.stringify(message) + '\n') }
  stdin = new Writable({ write: (chunk, _enc, done) => {
    const message = JSON.parse(String(chunk)); this.messages.push(message)
    queueMicrotask(() => {
      if (message.type === 'control_request') this.emitMessage({ type: 'control_response', response: { request_id: message.request_id, subtype: 'success', response: {} } })
      if (message.id !== undefined) this.emitMessage({ id: message.id, result: message.method === 'thread/start' ? { thread: { id: 'thread' } } : message.method === 'turn/start' ? { turn: { id: 'turn' } } : {} })
    }); done()
  } })
  kill() { this.exitCode = 0; this.emit('exit', 0); return true }
}

for (const provider of ['claude', 'codex'] as const) test(`${provider} delivers input to the running original process`, async () => {
  const child = new Child()
  const spawn: SpawnCli = () => child as unknown as ReturnType<SpawnCli>
  const adapter = provider === 'claude' ? new ClaudeAdapter(spawn) : new CodexAdapter(spawn)
  const session = await adapter.open({ acc: { id: 'a', name: 'a', home: 'synthetic', provider }, cwd: '.', role: 'lead', instructions: '' })
  try {
    const received: any[] = []
    const reading = (async () => { for await (const event of session.send('first')) received.push(event) })()
    await (session as typeof session & ActiveInputSession).enqueue('second')
    if (provider === 'claude') {
      assert.deepEqual(child.messages.filter(m => m.type === 'user').map(m => m.message.content), ['first', 'second'])
      child.emitMessage({ type: 'result', result: 'first reply' })
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(received.filter(e => e.t === 'done').length, 1)
      child.emitMessage({ type: 'result', result: 'second reply' })
    } else {
      { const { clientUserMessageId, ...params } = child.messages.find(m => m.method === 'turn/steer').params; assert.equal(typeof clientUserMessageId, 'string'); assert.deepEqual(params, { threadId: 'thread', expectedTurnId: 'turn', input: [{ type: 'text', text: 'second', text_elements: [] }] }) }
      assert.equal(child.messages.filter(m => m.method === 'turn/start').length, 1)
      child.emitMessage({ method: 'turn/completed', params: { threadId: 'thread', turn: {} } })
    }
    await reading
    assert.equal(child.messages.some(m => m.method === 'turn/interrupt' || m.request?.subtype === 'interrupt'), false)
  } finally { await session.close() }
})

for (const provider of ['claude', 'codex'] as const) test(`${provider} conversation accepts a second input and refreshes original history`, async () => {
  const f = fixture()
  try {
    const service = f.createService(), conversation = service.create(f.project.id, 'active', provider)
    service.send(conversation.id, 'first')
    const sending = service.send(conversation.id, 'second')
    await sending
    const session = f.adapters[provider].sessions[0]
    assert.deepEqual(session.sent, ['first', 'second'])
    assert.equal(service.snapshot(conversation.id).active, true)
    session.emit({ t: 'done', text: 'reply' })
    if (provider === 'claude') {
      assert.equal(service.snapshot(conversation.id).active, true)
      session.emit({ t: 'done', text: 'next reply' })
    }
    await waitFor(() => !service.snapshot(conversation.id).active)
    assert.deepEqual(service.snapshot(conversation.id).messages.filter(m => m.role === 'user').map(m => m.text), ['first', 'second'])
  } finally { await f.cleanup() }
})

test('Codex missing official queue falls back to steer without a local next-turn queue', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'queue', 'codex')
    service.send(id, 'first')
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const session = f.adapters.codex.sessions[0]
    assert.deepEqual((await service.queueFollowup(id, 'next')).items, [])
    await service.send(id, 'steer')
    assert.deepEqual(session.sent, ['first', 'next', 'steer'])
    session.emit({ t: 'done', text: 'first reply' })
    assert.deepEqual(session.sent, ['first', 'next', 'steer'])
    await waitFor(() => !service.snapshot(id).active && !service.snapshot(id).followups?.items.length)
  } finally { await f.cleanup() }
})

test('Codex 후속 입력이 steer로 대체되어도 사용자 메시지는 공식 기록에서 한 번씩만 보이고, 턴이 끝나면 기록을 다시 읽어 턴 중 항목을 바꾼다', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'once', 'codex')
    const users = () => service.snapshot(id).messages.filter(m => m.role === 'user').map(m => m.text)
    service.send(id, 'first')
    await waitFor(() => users().length === 1)
    const session = f.adapters.codex.sessions[0]
    await service.queueFollowup(id, 'next')
    await service.send(id, 'steer')
    await waitFor(() => users().length === 3)
    assert.deepEqual(users(), ['first', 'next', 'steer'], '공식 대기열이 없으면 steer로 보낸 입력을 한 번씩 그린다')
    session.emit({ t: 'done', text: 'first reply' })
    await waitFor(() => session.sent.length === 3)
    await waitFor(() => !service.snapshot(id).active)
    assert.deepEqual(users(), ['first', 'next', 'steer'])
    const ids = service.snapshot(id).messages.map(m => m.id)
    assert.equal(new Set(ids).size, ids.length, '같은 항목이 두 번 보이지 않는다')
    assert.deepEqual(service.snapshot(id).messages.filter(m => m.role === 'lead').map(m => m.text), ['first reply'])
  } finally { await f.cleanup() }
})
