import './helpers/i18n'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { events, type AppEvents } from '../src/main/events'
import { log } from '../src/main/log'

// Electron 앱을 시작하지 않고 IPC 모듈만 읽는다.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.endsWith('/main/ipc.ts') && !name.startsWith('node:') && name !== '../shared/i18n')
      return next('node:events', context)
    return next(name, context)
  }
})
const { ipcDescription, TranscriptReads } = require('../src/main/ipc') as typeof import('../src/main/ipc')
hooks.deregister()

test('모든 이벤트는 원본을 전달하고 이름과 UUID 식별값만 기록한다', t => {
  const debug = t.mock.method(log, 'debug', () => {})
  const names = {
    'task.started': true, 'task.finished': true, 'account.changed': true, 'rules.changed': true,
    'sessions.cleaned': true, 'conversation.created': true, 'turn.started': true, 'turn.finished': true,
    'model.changed': true, 'lead.changed': true, 'tool.used': true,
    'permission.requested': true, 'permission.answered': true
  } satisfies Record<keyof AppEvents, true>
  const id = '12345678-1234-1234-1234-123456789abc'
  for (const name of Object.keys(names) as (keyof AppEvents)[]) {
    const payload = { conversationId: id, taskId: 'private', question: id, detail: 'command',
      raw: { command: 'secret', input: 'text', output: 'result' }, sessionIds: ['secret'] }
    let received: unknown
    const off = events.on(name, value => { received = value })
    events.emit(name, payload)
    off()
    assert.equal(received, payload)
    assert.deepEqual(debug.mock.calls.at(-1)?.arguments, ['events', name + ' conversationId=' + id])
  }
  assert.equal(debug.mock.calls.length, Object.keys(names).length)
})

test('공통 로그는 UUID만 표시한다', () => {
  const id = '12345678-1234-1234-1234-123456789abc'
  for (const channel of ['chat.send', 'fs.write', 'new.channel'])
    assert.equal(ipcDescription(channel, [id, 'secret', { text: 'body' }, id + 'x']), channel + '(' + id + ')')
})

test('종료 중 새 읽기는 거절하고 진행 중인 읽기의 성공과 실패를 기다린다', async () => {
  const reads = new TranscriptReads()
  let resolve!: () => void, reject!: (error: Error) => void
  const first = reads.read(() => new Promise<void>(done => { resolve = done }))
  const second = assert.rejects(reads.read(() => new Promise<void>((_, fail) => { reject = fail })))
  let closed = false
  const done = reads.close().then(() => { closed = true })
  await assert.rejects(reads.read(async () => 1))
  resolve()
  await first
  assert.equal(closed, false)
  reject(new Error('CLI closed'))
  await Promise.all([second, done])
  assert.ok(closed)
})
