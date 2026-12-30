import './helpers/i18n'
import { fixture, waitFor } from './fakes'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileAttachment } from '../src/main/attachments'
import { defaultAccount } from '../src/main/conversation'
import { CodexQueue, type QueuedSubmission } from '../src/main/adapters/codexQueue'
import { CodexAdapter } from '../src/main/adapters/codex'
import { inspectCodexSchema, noCodexFeatures } from '../src/main/adapters/codexFeatures'
import { followUpMode, invertFollowUpKey } from '../src/shared/codexFollowups'
import type { SpawnCli } from '../src/main/adapters/process'
const tick = () => new Promise(resolve => setImmediate(resolve))
const item = (id: string): QueuedSubmission => ({ id, clientUserMessageId: `client-${id}`, input: [{ type: 'text', text: id }] })

test('official queue adds, reads every page, deletes one item, and resumes the first server item when idle', async () => {
  const calls: any[] = []
  let items = [item('phone')], idle = false
  const queue = new CodexQueue({ enabled: () => true, threadId: () => 'thread',  idle: () => idle,
    call: async (method, params: any) => {
      calls.push({ method, params })
      if (method === 'thread/queue/add') { items.push(item('desktop')); return { queuedSubmission: items[1] } }
      if (method === 'thread/queue/list') return { data: items.slice(params.cursor ? 1 : 0, params.cursor ? undefined : 1), nextCursor: !params.cursor && items.length > 1 ? 'page2' : null }
      if (method === 'thread/queue/delete') { items = items.filter(item => item.id !== params.queuedSubmissionId); return { deleted: true } }
      if (method === 'thread/queue/start') return { turn: { id: 'next' } }
    } })
  await queue.add('local')
  await queue.refresh()
  assert.deepEqual(queue.snapshot().items.map(item => item.id), ['phone', 'desktop'])
  assert.equal(calls[0].params.threadId, 'thread')
  assert.equal(typeof calls[0].params.clientUserMessageId, 'string')
  assert.deepEqual(calls[0].params.input, [{ type: 'text', text: 'local', text_elements: [] }])
  items.push(item('external')); await queue.refresh()
  assert.equal(queue.snapshot().items[2].text, 'external')
  queue.setPaused(true)
  await queue.delete('desktop'); await queue.resume()
  assert.equal(calls.some(call => call.method === 'thread/queue/start'), false)
  assert.deepEqual(queue.snapshot().items.map(item => item.id), ['phone', 'external'])
  idle = true; await queue.resume()
  assert.deepEqual(calls.findLast(call => call.method === 'thread/queue/start'), { method: 'thread/queue/start', params: { threadId: 'thread', queuedSubmissionId: 'phone' } })
  queue.close()
})

test('queue errors propagate without clearing the view', async () => {
  let changed = 0
  const queue = new CodexQueue({ enabled: () => true, threadId: () => 'thread', idle: () => false,
    call: async () => { throw Object.assign(new Error('Method not found'), { code: -32601 }) } })
  queue.onChange(() => changed++)
  await assert.rejects(queue.add('safe'), /Method not found/)
  assert.equal(changed, 0)
  assert.deepEqual(queue.snapshot().items, [])
  await assert.rejects(queue.refresh(), /Method not found/)
  queue.close()
})

test('follow-up routing follows the setting, inverts one message, and removes unavailable choices', () => {
  const modes = ['queue', 'steer', 'interrupt'] as const
  for (const mode of modes) assert.equal(followUpMode(mode, false, [...modes]), mode)
  assert.equal(followUpMode('queue', true, [...modes]), 'steer')
  assert.equal(followUpMode('steer', true, [...modes]), 'queue')
  assert.equal(followUpMode('interrupt', true, [...modes]), 'queue')
  assert.equal(followUpMode('queue', false, ['steer']), 'steer')
  assert.equal(followUpMode('steer', false, ['interrupt']), 'interrupt')
  assert.equal(followUpMode('queue', false, []), undefined)
  const key = { key: 'Enter', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false }
  assert.equal(invertFollowUpKey(key), true)
  assert.equal(invertFollowUpKey({ ...key, key: 'Tab' }), false)
  assert.equal(invertFollowUpKey({ ...key, shiftKey: false }), false)
})

test('schema detection hides a missing queue request and keeps steer and interrupt independent', () => {
  const methods = ['thread/queue/add', 'thread/queue/list', 'thread/queue/update', 'thread/queue/delete', 'thread/queue/reorder', 'thread/queue/start', 'turn/steer', 'turn/interrupt']
  const branch = (method: string) => ({ properties: { method: { enum: [method] } } })
  const shape = (fields: Record<string, string>) => ({ properties: Object.fromEntries(Object.entries(fields).map(([key, type]) => [key, { type }])), required: Object.keys(fields) })
  const definitions = {
    ThreadQueueAddParams: shape({ threadId: 'string', clientUserMessageId: 'string', input: 'array' }),
    ThreadQueueListParams: shape({ threadId: 'string' }), ThreadQueueDeleteParams: shape({ threadId: 'string', queuedSubmissionId: 'string' }),
    ThreadQueueStartParams: shape({ threadId: 'string', queuedSubmissionId: 'string' }),
    TurnSteerParams: shape({ threadId: 'string', expectedTurnId: 'string', input: 'array' }), TurnInterruptParams: shape({ threadId: 'string', turnId: 'string' })
  }
  const inspect = (names: string[]) => inspectCodexSchema({}, {}, {}, {}, {}, { client: { oneOf: names.map(branch), definitions }, notification: { oneOf: [branch('thread/queue/changed')] } }).enabled
  assert.equal(inspect(methods)['thread/queue'], true)
  const enabled = inspect(methods.filter(name => name !== 'thread/queue/add'))
  assert.equal(enabled['thread/queue'], false); assert.equal(enabled['turn/steer'], true); assert.equal(enabled['turn/interrupt'], true)
})

class Child extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); exitCode = null; signalCode = null
  failMethod = ''
  steerError?: { code: number; message: string }
  beforeSteerError?: () => void
  failListAfterAdd = false
  lastTurnStatus?: string
  beforeResumeResponse?: () => void
  messages: any[] = []; items: QueuedSubmission[] = []
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    for (const line of String(chunk).trim().split('\n')) {
      const message = JSON.parse(line); this.messages.push(message)
      queueMicrotask(() => {
        if (message.method === 'turn/steer' && this.steerError) {
          this.beforeSteerError?.()
          this.note({ id: message.id, error: this.steerError })
          return
        }
        if (message.method === 'thread/queue/list' && this.failListAfterAdd && this.items.length) {
          this.note({ id: message.id, error: { code: -32603, message: 'List failed' } })
          return
        }
        if (message.method === this.failMethod) { this.note({ id: message.id, error: { code: -32601, message: 'Method not found' } }); return }
        let result: any = {}
        if (message.method === 'turn/start') result = { turn: { id: 'running' } }
        if (message.method === 'thread/start') result = { thread: { id: 't' }, approvalPolicy: 'never' }
        if (message.method === 'thread/resume') {
          this.beforeResumeResponse?.()
          result = { thread: { id: 't' }, approvalPolicy: 'never' }
        }
        if (message.method === 'thread/turns/list') result = { data: this.lastTurnStatus ? [{ status: this.lastTurnStatus }] : [] }
        if (message.method === 'thread/queue/list') result = { data: this.items, nextCursor: null }
        if (message.method === 'thread/queue/add') { this.items.push(item('added')); result = { queuedSubmission: this.items[0] } }
        if (message.method === 'thread/queue/delete') { this.items = []; result = { deleted: true } }
        if (message.method === 'thread/queue/start') {
          this.items = this.items.filter(item => item.id !== message.params.queuedSubmissionId)
          result = { turn: { id: 'resumed' } }
        }
        this.note({ id: message.id, result })
      })
    }
    done()
  } })
  note(message: any) { this.stdout.write(JSON.stringify(message) + '\n') }
  kill() { this.emit('exit', 0); this.stdout.end(); this.stderr.end(); return true }
}

for (const route of ['start', 'steer', 'queue', 'unsolicited', 'send now', 'rejected', 'reverted', 'cancelled'] as const) {
  test(`Codex mode change via ${route}`, async () => {
    const f = fixture(), child = new Child(), features = noCodexFeatures()
    features.enabled['thread/queue'] = features.enabled['turn/steer'] = features.enabled.additionalContext = true
    const adapter = new CodexAdapter((() => child) as unknown as SpawnCli, undefined, () => {}, undefined, async () => features)
    f.adapters.codex.open = options => adapter.open(options)
    f.adapters.codex.readUsage = async () => ({ windows: [{ label: 'primary', percent: 10 }], checkedAt: Date.now() })
    f.adapters.claude.readUsage = async () => ({ windows: [{ label: 'primary', percent: 90 }], checkedAt: Date.now() })
    const service = f.createService(), { id } = service.create(f.project.id, 'mode', 'codex')
    const start = () => child.note({ method: 'turn/started', params: { threadId: 't', turn: { id: 'external' } } })
    const finish = () => child.note({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'running', status: 'completed' } } })
    try {
      service.send(id, 'first', [], undefined, { activeFile: { path: 'app.ts' }, openTabs: [] })
      await waitFor(() => child.messages.some(m => m.method === 'turn/start'))
      if (route === 'start' || route === 'unsolicited') {
        finish()
        await waitFor(() => !service.snapshot(id).active)
        if (route === 'unsolicited') {
          start()
          await waitFor(() => service.snapshot(id).active)
        }
      }
      assert.equal((await service.orchestra.setKeepTeam(id, true)).solo, false)
      if (route === 'reverted') await service.orchestra.setKeepTeam(id, false)
      if (route === 'rejected') {
        child.steerError = { code: -32603, message: 'steer rejected' }
        await assert.rejects(service.followup(id, 'rejected'), /steer rejected/)
        child.steerError = undefined
      }
      if (route === 'cancelled') {
        await service.cancel(id)
        await waitFor(() => !service.snapshot(id).active)
      }
      if (route === 'start' || route === 'cancelled') {
        service.send(id, 'next')
        await waitFor(() => child.messages.filter(m => m.method === 'turn/start').length === 2)
      } else if (route === 'send now') {
        await service.queueFollowup(id, 'added')
        await service.sendNow(service.currentId(id), 'added', 't')
      } else if (route === 'queue') {
        await service.queueFollowup(id, 'added')
        finish()
        await waitFor(() => !service.snapshot(id).active)
        start()
        child.note({ method: 'item/started', params: { threadId: 't', turnId: 'external', item: {
          id: 'queued-user', clientId: 'client-added', type: 'userMessage', content: [{ type: 'text', text: 'added' }]
        } } })
        await waitFor(() => service.snapshot(id).messages.some(m => m.text === 'added'))
      } else await service.followup(id, 'next')
      const calls = child.messages.filter(m => ['thread/inject_items', 'turn/start', 'turn/steer', 'thread/queue/add'].includes(m.method)).slice(1)
      assert.equal(calls.at(-1).params.input[0].text, route === 'queue' || route === 'send now' ? 'added' : 'next')
      const continued = /All available teammates reached the threshold.*highest usage window.*favoring a teammate on ties/
      if (route === 'queue') {
        // thread/queue/add와 start에는 입력별 추가 문맥이 없다. 다음 steer에서 전달한다.
        assert.doesNotMatch(JSON.stringify(calls), continued)
        await service.followup(id, 'after queue')
        assert.match(child.messages.find(m => m.method === 'turn/steer').params.additionalContext.hanul_mode.value, continued)
      } else if (route === 'reverted') {
        assert.doesNotMatch(JSON.stringify(calls), continued)
      } else if (route === 'start' || route === 'cancelled') {
        assert.deepEqual(calls.map(m => m.method), ['thread/inject_items', 'turn/start'])
        assert.match(calls[0].params.items[0].content[0].text, continued)
      } else {
        assert.equal(calls.at(-1).params.additionalContext.hanul_mode.kind, 'application')
        assert.match(calls.at(-1).params.additionalContext.hanul_mode.value, continued)
        const { ide_context } = calls.at(-1).params.additionalContext
        assert.match(ide_context.value, /app.ts/)
        await service.followup(id, 'again')
        assert.deepEqual(child.messages.at(-1).params.additionalContext, { ide_context })
      }
      child.note({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'external', status: 'completed' } } })
      await waitFor(() => !service.snapshot(id).active)
    } finally { await f.cleanup() }
  })
}

test('adapter queue changed notification exposes phone submissions during an active turn', async () => {
  const child = new Child(), features = noCodexFeatures()
  features.enabled['thread/queue'] = true; features.enabled['turn/steer'] = true; features.enabled['turn/interrupt'] = true
  const adapter = new CodexAdapter((() => child) as unknown as SpawnCli, undefined, () => {}, undefined, async () => features)
  const session = await adapter.open({ acc: { id: 'test', provider: 'codex', home: 'C:/test', name: 'test' }, cwd: 'C:/test', role: 'lead', model: 'default', instructions: '' })
  try {
    child.note({ method: 'turn/started', params: { threadId: 't', turn: { id: 'running' } } })
    let changed = 0
    session.onFollowups!(() => changed++)
    await tick(); await tick()
    const before = child.messages.filter(m => m.method === 'thread/queue/list').length
    child.items = [item('phone')]
    child.note({ method: 'thread/queue/changed', params: { threadId: 't' } })
    await tick(); await tick()
    assert.ok(child.messages.filter(m => m.method === 'thread/queue/list').length > before)
    assert.equal(session.followups!().items[0].text, 'phone'); assert.ok(changed > 0)
    await session.deleteFollowup!('phone')
    assert.deepEqual(session.followups!().items, [])
  } finally { await session.close() }
})

test('reopening an interrupted Codex thread displays its queue without starting it', async () => {
  const child = new Child(), features = noCodexFeatures()
  features.enabled['thread/queue'] = true
  child.lastTurnStatus = 'interrupted'
  child.items = [item('phone')]
  const adapter = new CodexAdapter((() => child) as unknown as SpawnCli, undefined, () => {}, undefined, async () => features)
  const session = await adapter.open({ acc: { id: 'test', provider: 'codex', home: 'C:/test', name: 'test' }, cwd: 'C:/test', role: 'lead', resumeId: 't', model: 'default', instructions: '' })
  try {
    session.onFollowups!(() => {})
    await waitFor(() => session.followups!().items.length === 1)
    assert.equal(session.followups!().paused, true)
    assert.equal(child.messages.some(message => message.method === 'thread/queue/start'), false)
    child.note({ method: 'turn/started', params: { threadId: 't', turn: { id: 'new' } } })
    await waitFor(() => !session.followups!().paused)
    assert.deepEqual(session.followups!().items.map(entry => entry.id), ['phone'])
    assert.equal(child.messages.some(message => message.method === 'thread/queue/start'), false)
  } finally { await session.close() }
})

test('reopening a Codex thread preserves the server queue turn that arrives before resume responds', async () => {
  const f = fixture(), child = new Child(), features = noCodexFeatures()
  features.enabled['thread/queue'] = true
  const adapter = new CodexAdapter((() => child) as unknown as SpawnCli, undefined, () => {}, undefined, async () => features)
  f.adapters.codex.open = options => adapter.open(options)
  f.adapters.codex.records.set('t', [])
  child.beforeResumeResponse = () => {
    child.note({ method: 'turn/started', params: { threadId: 't', turn: { id: 'cold-queue' } } })
    child.note({ method: 'item/started', params: { threadId: 't', turnId: 'cold-queue',
      item: { id: 'queued-user', type: 'userMessage', clientId: 'client-queued', content: [{ type: 'text', text: 'cold queue message' }] } } })
    child.note({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'cold-queue', status: 'completed' } } })
  }
  try {
    const service = f.createService()
    defaultAccount(f.db, 'codex')
    assert.ok((await service.list(f.project.id)).some(conversation => conversation.id === 't'))
    service.warm('t')
    const snapshot = () => service.snapshot('t')
    await waitFor(() => snapshot().messages.some(message => message.role === 'user' && message.text === 'cold queue message'))
    await waitFor(() => !snapshot().active)
    assert.equal(child.messages.some(message => /^turn\/start$|^thread\/queue\/start$/.test(message.method)), false)
  } finally { await f.cleanup() }
})

for (const status of ['completed', 'failed'] as const) test(`after ${status}, Codex queue waits for the server turn and shows its user item once`, async () => {
  const f = fixture(), child = new Child(), features = noCodexFeatures()
  features.enabled['thread/queue'] = true
  const adapter = new CodexAdapter((() => child) as unknown as SpawnCli, undefined, () => {}, undefined, async () => features)
  f.adapters.codex.open = options => adapter.open(options)
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'server queue', 'codex')
    const snapshot = () => service.snapshot(id)
    const queuedInChat = () => snapshot().messages.filter(message => message.role === 'user' && message.text === 'added')
    service.send(id, 'first')
    await waitFor(() => child.messages.some(message => message.method === 'turn/start'))
    await service.queueFollowup(id, 'added')
    assert.deepEqual(snapshot().followups?.items.map(entry => entry.text), ['added'])
    assert.equal(queuedInChat().length, 0)
    child.note({ method: 'turn/completed', params: { threadId: 't', turn: {
      id: 'running', status, ...(status === 'failed' ? { error: { message: 'turn failed' } } : {})
    } } })
    await waitFor(() => !snapshot().active)
    assert.deepEqual(snapshot().followups?.items.map(entry => entry.text), ['added'])

    const params = { threadId: 't', turnId: 'server-next', item: { id: 'queued-user', clientId: 'client-added', type: 'userMessage', content: [{ type: 'text', text: 'added' }] } }
    child.note({ method: 'turn/started', params: { threadId: 't', turn: { id: 'server-next' } } })
    child.note({ method: 'item/started', params })
    child.note({ method: 'item/completed', params })
    child.items = []
    child.note({ method: 'thread/queue/changed', params: { threadId: 't' } })
    await waitFor(() => queuedInChat().length === 1 && snapshot().followups?.items.length === 0)
    assert.equal(child.messages.some(message => message.method === 'thread/queue/start'), false)
    assert.equal(child.messages.filter(message => message.method === 'turn/start').length, 1)
    child.note({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'server-next', status: 'completed' } } })
    await waitFor(() => !snapshot().active)
    assert.equal(queuedInChat().length, 1)
  } finally { await f.cleanup() }
})


for (const method of ['turn/steer', 'turn/interrupt'] as const) test(`${method} uses the official parameters and stays available on missing-method rejection`, async () => {
  const child = new Child(), features = noCodexFeatures()
  features.enabled['thread/queue'] = true; features.enabled['turn/steer'] = true; features.enabled['turn/interrupt'] = true
  const session = await new CodexAdapter((() => child) as unknown as SpawnCli, undefined, () => {}, undefined, async () => features).open({ acc: { id: 'test', provider: 'codex', home: 'C:/test', name: 'test' }, cwd: 'C:/test', role: 'lead', model: 'default', instructions: '' })
  const stream = session.send('first')[Symbol.asyncIterator]()
  const next = stream.next()
  try {
    await tick(); await tick()
    if (method === 'turn/steer') await (session as any).enqueue('steer')
    child.failMethod = method
    if (method === 'turn/steer') await assert.rejects((session as any).enqueue('missing'), /Method not found/)
    else await assert.rejects(session.interruptFollowup!(), /Method not found/)
    const request = child.messages.find(m => m.method === method)
    assert.equal(request.params.threadId, 't')
    if (method === 'turn/steer') { assert.equal(request.params.expectedTurnId, 'running'); assert.equal(request.params.input[0].text, 'steer') }
    else assert.equal(request.params.turnId, 'running')
    assert.equal(session.followupModes!().includes(method === 'turn/steer' ? 'steer' : 'interrupt'), true)
    assert.equal(session.followupModes!().includes('queue'), true)
    child.note({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'running', status: 'completed' } } })
    await next
  } finally { await session.close() }
})

test('Codex interruption response ends the turn and pauses queued input until resumed', async () => {
  const f = fixture(), child = new Child(), features = noCodexFeatures()
  features.enabled['thread/queue'] = true; features.enabled['turn/interrupt'] = true; features.enabled['turn/steer'] = true
  const adapter = new CodexAdapter((() => child) as unknown as SpawnCli, undefined, () => {}, undefined, async () => features)
  f.adapters.codex.open = options => adapter.open(options)
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'stop', 'codex')
    service.send(id, 'first')
    await waitFor(() => child.messages.some(message => message.method === 'turn/start'))
    await service.queueFollowup(id, 'next')
    assert.equal(service.snapshot(id).followups?.paused, false)
    child.failMethod = 'turn/interrupt'
    await assert.rejects(service.cancel(id), /Method not found/)
    assert.equal(service.snapshot(id).active, true)
    assert.equal(service.snapshot(id).followups?.paused, false)
    await service.followup(id, 'after rejected stop')
    assert.equal(child.messages.some(message => message.method === 'turn/steer'), true)
    child.failMethod = ''
    await service.cancel(id)
    assert.deepEqual(child.messages.find(message => message.method === 'turn/interrupt')?.params, { threadId: 't', turnId: 'running' })
    await waitFor(() => !service.snapshot(id).active)
    assert.equal(service.snapshot(id).followups?.paused, true)
    assert.equal(service.snapshot(id).followups?.canSendNow, true)
    assert.equal(service.snapshot(id).followups?.items[0].id, 'added')

    child.note({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'running', status: 'interrupted' } } })
    child.note({ method: 'thread/queue/changed', params: { threadId: 't' } })
    await tick(); await tick()
    assert.equal(child.messages.some(message => message.method === 'thread/queue/start'), false)
    const resumed = await service.resumeFollowups(id)
    assert.deepEqual(resumed.items, [])
    assert.equal(child.messages.filter(message => message.method === 'thread/queue/start').length, 1)
    child.note({ method: 'turn/started', params: { threadId: 't', turn: { id: 'resumed' } } })
    await waitFor(() => service.snapshot(id).active && service.snapshot(id).followups?.paused === false)
    child.note({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'resumed', status: 'completed' } } })
    await waitFor(() => !service.snapshot(id).active)
  } finally { await f.cleanup() }
})

test('a queue start raced by another official client refreshes the list without failing', async () => {
  let listCalls = 0
  const queue = new CodexQueue({ enabled: () => true, threadId: () => 'thread', idle: () => true,
    call: async method => {
      if (method === 'thread/queue/list') return { data: ++listCalls === 1 ? [item('external')] : [] }
      throw new Error('queued submission not found: external')
    } })
  queue.setPaused(true)
  await queue.resume()
  assert.deepEqual(queue.snapshot().items, [])
  queue.close()
})


test('conversation routes queue, inverted queue, steer and interrupt through the official session', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'routing', 'codex')
    service.send(id, 'first')
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const session = f.adapters.codex.sessions[0] as any
    const queued: string[] = []
    let interrupted = 0
    session.followupModes = () => ['queue', 'steer', 'interrupt']
    session.queueFollowup = async (text: string) => { queued.push(text); return true }
    session.interruptFollowup = async () => { interrupted++; session.emit({ t: 'done', text: 'interrupted' }); return true }
    await service.followUpSettings('queue')
    await service.followup(id, 'queued')
    assert.deepEqual(queued, ['queued']); assert.deepEqual(session.sent, ['first'])
    await service.followup(id, 'inverted', [], true)
    assert.deepEqual(session.sent, ['first', 'inverted'])
    await service.followUpSettings('steer'); await service.followup(id, 'steered')
    assert.deepEqual(session.sent, ['first', 'inverted', 'steered'])
    await service.followUpSettings('interrupt'); await service.followup(id, 'after interruption')
    await waitFor(() => session.sent.includes('after interruption'))
    assert.equal(interrupted, 1)
    session.emit({ t: 'done', text: 'complete' })
    await waitFor(() => !service.snapshot(id).active)
  } finally { await f.cleanup() }
})

test('conversation silently retries a rejected official queue addition as steer', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'missing queue', 'codex')
    service.send(id, 'first')
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const session = f.adapters.codex.sessions[0] as any
    let missing = false
    session.followupModes = () => missing ? ['steer'] : ['queue', 'steer']
    session.queueFollowup = async () => { missing = true; return false }
    await service.followUpSettings('queue'); await service.followup(id, 'retry')
    assert.deepEqual(session.sent, ['first', 'retry'])
    assert.deepEqual(service.snapshot(id).followUp?.modes, ['steer'])
    session.emit({ t: 'done', text: 'complete' })
    await waitFor(() => !service.snapshot(id).active)
  } finally { await f.cleanup() }
})

test('an accepted official queue addition survives a failed list without resending', async () => {
  const f = fixture(), child = new Child(), features = noCodexFeatures()
  features.enabled['thread/queue'] = true; features.enabled['turn/steer'] = true
  child.failListAfterAdd = true
  const adapter = new CodexAdapter((() => child) as unknown as SpawnCli, undefined, () => {}, undefined, async () => features)
  f.adapters.codex.open = options => adapter.open(options)
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'list failure', 'codex')
    service.send(id, 'first')
    await waitFor(() => child.messages.some(message => message.method === 'turn/start'))
    await service.followUpSettings('queue')
    await service.followup(id, 'accepted')
    assert.equal(service.snapshot(id).followups?.items[0]?.id, 'added')
    const methods = child.messages.map(message => message.method)
    assert.equal(methods.filter(method => method === 'thread/queue/add').length, 1)
    assert.ok(methods.lastIndexOf('thread/queue/list') > methods.indexOf('thread/queue/add'))
    assert.equal(methods.filter(method => method === 'turn/start').length, 1)
    assert.equal(methods.includes('turn/steer'), false)
    assert.ok(!service.snapshot(id).pendingSends?.includes('accepted'))
    child.note({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'running', status: 'completed' } } })
    await waitFor(() => !service.snapshot(id).active)
  } finally { await f.cleanup() }
})

test('explicit queue action rejects while idle without starting a turn', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'idle queue', 'codex')
    await assert.rejects(service.queueFollowup(id, 'queue only'), /추가하려던 답변이 끝났습니다/)
    assert.equal(f.adapters.codex.sessions.length, 0)
    assert.equal(service.snapshot(id).active, false)
  } finally { await f.cleanup() }
})

test('a follow-up from a stale active UI starts one normal turn with its attachment', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'stale active', 'codex')
    service.send(id, 'first')
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const session = f.adapters.codex.sessions[0]
    session.emit({ t: 'done', text: 'complete' })
    await waitFor(() => !service.snapshot(id).active)
    const file = path.join(f.cwd, 'notes.txt')
    writeFileSync(file, 'attachment')
    await service.followup(id, 'next', [fileAttachment(file)], true)
    await waitFor(() => session.sent.length === 2)
    assert.match(session.sent[1], /next/)
    assert.match(session.sent[1], /notes\.txt/)
    assert.equal(session.sendOpts.length, 2)
    session.emit({ t: 'done', text: 'complete' })
    await waitFor(() => !service.snapshot(id).active)
    assert.equal(session.sent.length, 2)
  } finally { await f.cleanup() }
})

for (const scenario of ['before RPC', 'official rejection', 'ambiguous error', 'different active turn', 'newer turn completed', 'completion unconfirmed', 'explicit queue'] as const) test(`steer race: ${scenario}`, async () => {
  const f = fixture(), child = new Child(), features = noCodexFeatures()
  features.enabled['turn/steer'] = true
  const adapter = new CodexAdapter((() => child) as unknown as SpawnCli, undefined, () => {}, undefined, async () => features)
  const complete = () => child.note({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'running', status: 'completed' } } })
  const retry = scenario === 'before RPC' || scenario === 'official rejection'
  if (scenario !== 'before RPC') {
    child.steerError = scenario === 'ambiguous error' ? { code: -32603, message: 'no active turn to steer' }
      : scenario === 'different active turn' ? { code: -32600, message: 'expected active turn id `running` but found `newer`' }
      : { code: -32600, message: 'no active turn to steer' }
    if (scenario !== 'completion unconfirmed') child.beforeSteerError = () => {
      complete()
      if (scenario === 'newer turn completed') {
        child.note({ method: 'turn/started', params: { threadId: 't', turn: { id: 'newer' } } })
        child.note({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'newer', status: 'completed' } } })
      }
    }
  }
  f.adapters.codex.open = async options => {
    const session = await adapter.open(options) as Awaited<ReturnType<typeof adapter.open>> & import('../src/shared/ipc-types').ActiveInputSession
    if (scenario === 'before RPC') {
      const enqueue = session.enqueue.bind(session)
      session.enqueue = (prompt, options) => {
        const result = enqueue(prompt, options)
        complete()
        return result
      }
    }
    return session
  }
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'completion race', 'codex')
    service.send(id, 'first')
    const starts = () => child.messages.filter(message => message.method === 'turn/start')
    await waitFor(() => starts().length === 1)
    const paste = { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', name: 'paste.png', kind: 'image' as const, size: 8, path: '' }
    const followup = scenario === 'explicit queue' ? service.queueFollowup(id, 'next', [paste]) : service.followup(id, 'next', [paste])
    if (!retry) {
      await assert.rejects(followup, /no active turn to steer|expected active turn id|Codex가 답변 중이 아닙니다/)
      if (scenario === 'completion unconfirmed') complete()
    } else {
      await followup
      await waitFor(() => starts().length === 2)
      assert.match(starts()[1].params.input[0].text, /next/)
      const root = path.join(f.dir, 'attachments')
      const files = readdirSync(root, { recursive: true }).map(String).filter(file => file.endsWith('.png'))
      assert.equal(files.length, 1)
      assert.equal(starts()[1].params.input[1].path, path.join(root, files[0]))
      const steer = child.messages.find(message => message.method === 'turn/steer')
      if (steer) assert.equal(steer.params.input[1].path, starts()[1].params.input[1].path)
      complete()
    }
    await waitFor(() => !service.snapshot(id).active)
    assert.equal(starts().length, retry ? 2 : 1)
    assert.equal(child.messages.filter(message => message.method === 'turn/steer').length, scenario === 'before RPC' ? 0 : 1)
  } finally { await f.cleanup() }
})

test('edit deletes once and restores the official content only after successful deletion', async () => {
  const file = fileAttachment(process.cwd())
  const entry = item('edit')
  entry.input = [{ type: 'text', text: 'draft\n\n[HANUL:attachments]' + JSON.stringify([file.path]) },
    { type: 'image', url: 'data:image/png;base64,AAAA' }]
  const methods: string[] = []
  let deleted = false
  const queue = new CodexQueue({ enabled: () => true, threadId: () => 'thread', idle: () => false,
    call: async method => {
      methods.push(method)
      return method === 'thread/queue/list' ? { data: [entry] } : { deleted }
    } })
  await queue.refresh()
  await assert.rejects(queue.delete('edit', true), /삭제하지 못했습니다/)
  assert.equal(queue.snapshot().items.length, 1)
  deleted = true
  const draft = await queue.delete('edit', true)
  assert.equal(draft?.text, 'draft')
  assert.deepEqual(draft?.attachments[0], file)
  assert.equal(draft?.attachments[1].dataUrl, 'data:image/png;base64,AAAA')
  assert.deepEqual(methods, ['thread/queue/list', 'thread/queue/delete', 'thread/queue/delete'])
  assert.deepEqual(queue.snapshot().items, [])
})

test('send now steers the original submission before deletion, keeps failed input, and starts when idle', async () => {
  const child = new Child(), features = noCodexFeatures()
  features.enabled['thread/queue'] = true
  features.enabled['turn/steer'] = true
  const session = await new CodexAdapter((() => child) as unknown as SpawnCli, undefined, () => {}, undefined, async () => features).open({
    acc: { id: 'test', provider: 'codex', home: 'C:/test', name: 'test' }, cwd: 'C:/test', role: 'lead', model: 'default', instructions: ''
  })
  const original = item('phone')
  original.input.push({ type: 'image', url: 'data:image/jpeg;base64,AAAA' })
  child.items = [original]
  session.onFollowups!(() => {})
  const next = session.send('first')[Symbol.asyncIterator]().next()
  try {
    await tick(); await tick()
    const before = child.messages.length
    const compact = { threadId: 't', turnId: 'running', item: { id: 'compact', type: 'contextCompaction', source: 'manual' } }
    child.note({ method: 'item/started', params: compact })
    assert.equal(session.followups!().canSendNow, false)
    await session.sendNow!('phone')
    assert.equal(child.messages.length, before)
    child.note({ method: 'item/completed', params: compact })
    assert.equal(session.followups!().canSendNow, true)
    child.steerError = { code: -32603, message: 'steer failed' }
    await assert.rejects(session.sendNow!('phone'), /steer failed/)
    assert.deepEqual(child.messages.slice(before).map(m => m.method), ['turn/steer'])
    assert.equal(session.followups!().items[0].text, 'phone')
    assert.deepEqual(child.items, [original])
    child.steerError = undefined
    await session.sendNow!('phone')
    const actions = child.messages.slice(before + 1)
    assert.deepEqual(actions.map(m => m.method), ['turn/steer', 'thread/queue/delete'])
    assert.deepEqual(actions[0].params, { threadId: 't', expectedTurnId: 'running', clientUserMessageId: original.clientUserMessageId, input: original.input })
    assert.deepEqual(actions[1].params, { threadId: 't', queuedSubmissionId: 'phone' })
    assert.equal(session.followups!().items.length, 0)
    child.note({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'running', status: 'interrupted' } } })
    await next
    child.items = [item('idle')]
    child.note({ method: 'thread/queue/changed', params: { threadId: 't' } })
    await tick(); await tick()
    await session.sendNow!('idle')
    assert.equal(child.messages.at(-1).method, 'thread/queue/start')
    assert.deepEqual(child.messages.at(-1).params, { threadId: 't', queuedSubmissionId: 'idle' })
  } finally { await session.close() }
})

test('resume reports start errors and preserves accepted starts on list errors', async () => {
  let accepted = false
  const queue = new CodexQueue({ enabled: () => true, threadId: () => 't', idle: () => true,
    call: async method => {
      if (accepted) throw new Error('list failed')
      if (method === 'thread/queue/list') return { data: [item('first')] }
      if (fail) throw new Error('start failed')
      accepted = true
      return { turn: { id: 'turn' } }
    } })
  let fail = true
  queue.setPaused(true)
  await assert.rejects(queue.resume(), /start failed/)
  fail = false
  await queue.resume()
  assert.deepEqual(queue.snapshot().items, [])
  queue.close()
})
