import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { ClaudeFollowupTurnEnded } from '../src/main/adapters/claude'
import { EventQueue } from '../src/main/adapters/process'
import type { AiEvent } from '../src/main/adapters/types'
import { events } from '../src/main/events'
import { mapClaudeMessages } from '../src/main/transcript'
import { sessionService, setSessionService } from '../src/main/transcript/sessions'
import { fixture, tick, waitFor } from './fakes'
import { readSetting } from '../src/main/store/settings'

test('after handoff a Claude background turn and a worker delivery both accept input, and the background turn can be stopped', async () => {
  const f = fixture()
  let receive!: (stream: AsyncIterable<AiEvent>) => void
  const open = f.adapters.claude.open.bind(f.adapters.claude)
  f.adapters.claude.open = async options => Object.assign(await open(options), {
    onUnsolicited(handler: typeof receive) { receive = handler }
  })
  for (const adapter of Object.values(f.adapters)) {
    adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 20 }], checkedAt: Date.now() })
  }
  const started: string[] = [], finished: { conversationId: string; status: string }[] = []
  const offStart = events.on('turn.started', event => started.push(event.conversationId))
  const offFinish = events.on('turn.finished', event => finished.push(event))
  const service = f.createService()
  const { id } = service.create(f.project.id, '기존 제목', 'codex')
  const queue = new EventQueue()
  try {
    await service.switchLead(id, 'claude', 'default', undefined, true)
    const current = service.currentId(id)
    const lead = f.adapters.claude.sessions[0]
    const enqueued: string[] = []
    const enqueue = lead.enqueue.bind(lead)
    let queuedId!: string
    lead.enqueue = async (text, opts) => { enqueued.push(text); queuedId = opts!.userMessageId! }
    lead.cancel = async () => {
      lead.cancelCount++
      queue.push({ t: 'inputSettled', ids: [queuedId] })
      queue.push({ t: 'done', text: '' })
      queue.end()
    }
    receive(queue.read())
    queue.push({ t: 'tool', name: 'Read', phase: 'start' })
    await waitFor(() => service.snapshot(id).progress.includes('Read'))
    assert.equal(service.snapshot(id).requestId, undefined)
    assert.equal(service.snapshot(id).awaitingFirstUserEcho, false)

    const { taskIds: [taskId] } = service.orchestra.dispatch(id, [{ title: '조회', prompt: '읽기 전용', files: [], readOnly: true, worker: 'codex' }])
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '워커 결과 본문' })
    await waitFor(() => service.orchestra.status(id, taskId)[0].status === 'done')
    await tick()
    const duringNotification = service.send(id, '알림 중 질문')
    await waitFor(() => enqueued.length === 1)
    await duringNotification
    assert.deepEqual(enqueued, ['알림 중 질문'])
    assert.deepEqual(lead.sent, [])
    assert.equal(service.snapshot(id).requestId, undefined)
    assert.equal(service.snapshot(id).awaitingFirstUserEcho, false)
    await service.cancel(id)
    assert.equal(lead.cancelCount, 1)
    lead.enqueue = enqueue

    await waitFor(() => lead.sent.length === 1)
    assert.equal(f.adapters.claude.sessions.length, 1)
    assert.deepEqual(started, [current, current])
    assert.deepEqual(finished, [{ conversationId: current, status: 'cancelled' }])
    assert.match(lead.sent[0], /^\[HANUL:task_result\]/)
    assert.equal(service.snapshot(id).awaitingFirstUserEcho, false)
    await service.send(id, '다음 질문')
    assert.equal(lead.sent[1], '다음 질문')
    await waitFor(() => !service.snapshot(id).pendingSends?.length)
    lead.emit({ t: 'done', text: '확인' })
    await tick()
    assert.equal(service.snapshot(id).active, true)
    lead.emit({ t: 'done', text: '답변' })
    await waitFor(() => !service.snapshot(id).active)
    await waitFor(() => finished.length === 2 && f.notifications.filter(item => item.event.t === 'idle').length >= 2)
    const messages = service.snapshot(id).messages
    assert.deepEqual(messages.filter(message => message.role === 'worker').map(message => message.taskId), [taskId])
    assert.equal(service.snapshot(id).progress, '')
    assert.deepEqual(f.notifications.filter(item => item.event.t === 'idle').slice(-2).map(item => item.id), [current, current])
  } finally { queue.end(); offStart(); offFinish(); await f.cleanup() }
})

test('Claude sends to the same session while the interrupt response is pending', async () => {
  const f = fixture()
  const service = f.createService()
  const { id } = service.create(f.project.id, '', 'claude')
  try {
    service.send(id, 'first')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const lead = f.adapters.claude.sessions[0]
    Object.assign(lead, { alive: () => true })
    let acknowledge!: () => void
    lead.cancel = () => new Promise<void>(resolve => { acknowledge = resolve })
    const stopping = service.cancel(id)
    await service.send(id, 'after stop')
    assert.deepEqual(lead.sent, ['first', 'after stop'])
    assert.equal(f.adapters.claude.sessions.length, 1)
    acknowledge()
    await stopping
    lead.emit({ t: 'done', text: '' })
    lead.emit({ t: 'done', text: '' })
    await waitFor(() => !service.snapshot(id).active)
  } finally { await f.cleanup() }
})

test('Claude acknowledges each pending send with its own official echo UUID', async () => {
  const f = fixture()
  const queue = new EventQueue()
  const sent: { id: string; text: string }[] = []
  const open = f.adapters.claude.open.bind(f.adapters.claude)
  f.adapters.claude.open = async options => Object.assign(await open(options), {
    async *send(text: string, opts?: { userMessageId?: string }) {
      assert.ok(opts?.userMessageId)
      sent.push({ id: opts.userMessageId, text })
      yield* queue.read()
    },
    async enqueue(text: string, opts?: { userMessageId?: string }) {
      assert.ok(opts?.userMessageId)
      sent.push({ id: opts.userMessageId, text })
    }
  })
  const service = f.createService()
  const { id } = service.create(f.project.id, '', 'claude')
  const echo = (index: number) => queue.push({ t: 'user', ...sent[index] })
  try {
    service.send(id, '첫 입력')
    await waitFor(() => sent.length === 1)
    await service.send(id, '둘째 입력')
    await service.send(id, '셋째 입력')
    echo(2)
    await waitFor(() => service.snapshot(id).pendingSends?.length === 2)
    assert.deepEqual(service.snapshot(id).pendingSends, ['첫 입력', '둘째 입력'])
    queue.push({ t: 'user', id: 'phone-user', text: '폰 입력' })
    echo(2)
    await waitFor(() => f.notifications.filter(item => item.event.t === 'user').length === 3)
    assert.deepEqual(service.snapshot(id).pendingSends, ['첫 입력', '둘째 입력'])
    echo(0)
    echo(1)
    await waitFor(() => service.snapshot(id).pendingSends?.length === 0)
  } finally { queue.end(); await f.cleanup() }
})

test('lead handoff retains the conversation title when the new provider lists a different title', async () => {
  const f = fixture()
  const service = f.createService()
  const { id } = service.create(f.project.id, '원래 제목', 'claude')
  try {
    await service.switchLead(id, 'codex', 'default', undefined, true)
    const current = service.currentId(id)
    assert.equal((await service.list(f.project.id)).find(item => item.id === current)?.title, '원래 제목')
    const renames: string[] = []
    sessionService(f.db).rename = async (_account, session, _cwd, title) => { renames.push(session, title) }
    service.send(id, '새 리드에게 질문')
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '답변' })
    await waitFor(() => !service.snapshot(id).active)
    assert.deepEqual(renames, [current, '원래 제목'])
  } finally { await f.cleanup() }
})

test('a Claude remote prompt with a repeated worker prefix keeps the question and only the original worker card', () => {
  const prompt = '[HANUL:task_result]{"taskId":"worker-task","title":"조회","provider":"codex","status":"done"}\n결과 내용'
  for (const workerInput of [prompt, prompt.replace('"status":"done"', '"status":"done","bodyLength":5')]) {
    const records = [
      { type: 'user', uuid: 'worker', message: { content: workerInput } },
      { type: 'user', uuid: 'remote', origin: { kind: 'human' }, message: { content: workerInput + '\n\n다음 질문' } }
    ]
    assert.deepEqual(mapClaudeMessages(records, 'lead').map(message => [message.id, message.role, message.text]), [
      ['worker:0', 'worker', '결과 내용'], ['remote', 'user', '다음 질문']
    ])
  }
})

test('a worker result fetched when status becomes terminal skips automatic delivery', async () => {
  const f = fixture()
  f.adapters.codex.readUsage = async () => ({ windows: [{ label: 'primary', percent: 20 }], checkedAt: Date.now() })
  const service = f.createService()
  const { id } = service.create(f.project.id, '워커 결과', 'claude')
  let fetched: Promise<unknown> | undefined
  const off = events.on('task.finished', event => {
    if (event.conversationId === id) fetched = service.orchestra.call(id, 'task_status', { taskId: event.taskId })
  })
  try {
    service.orchestra.dispatch(id, [{ title: '조회', prompt: '읽기 전용', files: [], readOnly: true, worker: 'codex' }])
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '조회 결과' })
    await waitFor(() => !!fetched)
    assert.equal((await fetched as { result: string }[])[0].result, '조회 결과')
    await tick()
    assert.equal(f.adapters.claude.sessions.length, 0)
  } finally { off(); await f.cleanup() }
})

/** Claude 리드 대화에 워커 하나를 맡겨 끝낸다(결과는 orchestra가 대화에 넘긴다). */
async function finishWorker(f: ReturnType<typeof fixture>, service: ReturnType<ReturnType<typeof fixture>['createService']>, id: string, text = '워커 결과 본문') {
  f.adapters.codex.readUsage = async () => ({ windows: [{ label: 'primary', percent: 20 }], checkedAt: Date.now() })
  const before = f.adapters.codex.sessions.length
  const { taskIds: [taskId] } = service.orchestra.dispatch(id, [{ title: '조회', prompt: '읽기 전용', files: [], readOnly: true, worker: 'codex' }])
  await waitFor(() => !!f.adapters.codex.sessions[before]?.sent.length)
  f.adapters.codex.sessions[before].emit({ t: 'done', text })
  await waitFor(() => service.orchestra.status(id, taskId)[0].status === 'done')
  return taskId
}
const pendingOf = (service: object, id: string) => ((service as any).pending.get(id) ?? []) as { message: { task: { id: string } } }[]

test('Claude saves the mode for a synthetic turn only after its prompt hook', async () => {
  const f = fixture()
  f.adapters.claude.readUsage = f.adapters.codex.readUsage = async () => ({ windows: [{ label: 'primary', percent: 20 }], checkedAt: Date.now() })
  const service = f.createService()
  try {
    const { id, leadAccountId } = service.create(f.project.id, '워커 결과', 'claude')
    service.send(id, 'first')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const lead = f.adapters.claude.sessions[0]
    lead.emit({ t: 'done', text: 'ok' })
    await waitFor(() => !service.snapshot(id).active)
    const key = `orchestra.announced.${JSON.stringify([leadAccountId, lead.sessionId])}`
    await service.orchestra.setKeepTeam(id, true)
    await finishWorker(f, service, service.currentId(id))
    await waitFor(() => service.snapshot(id).messages.some(m => m.kind === 'task_result'))
    assert.equal(lead.sendOpts.at(-1)?.synthetic, true)
    assert.equal(readSetting(f.db, key), JSON.stringify({ solo: false, keep: false }))
    assert.match(await lead.submitPrompt() ?? '', /authorized continued team use/)
    assert.equal(readSetting(f.db, key), JSON.stringify({ solo: false, keep: true }))
  } finally { await f.cleanup() }
})

test('B: a worker delivery that fails before the lead answers keeps the result and retries after the next turn', async () => {
  const f = fixture()
  const open = f.adapters.claude.open.bind(f.adapters.claude)
  let failNext = false
  f.adapters.claude.open = async options => {
    const session = await open(options)
    if (!failNext) return session
    failNext = false
    return Object.assign(session, { alive: () => false, async *send(): AsyncIterable<AiEvent> { throw new Error('연결 실패') } })
  }
  const service = f.createService()
  const { id } = service.create(f.project.id, '전달 실패', 'claude')
  try {
    failNext = true
    const taskId = await finishWorker(f, service, id)
    await waitFor(() => f.notifications.some(item => item.event.t === 'error'))
    await waitFor(() => !service.snapshot(id).active)
    await tick(); await tick()
    assert.deepEqual(pendingOf(service, service.currentId(id)).map(item => item.message.task.id), [taskId])
    service.send(id, '다음 질문')
    await waitFor(() => !!f.adapters.claude.sessions[1]?.sent.length)
    const lead = f.adapters.claude.sessions[1]
    lead.emit({ t: 'done', text: '답변' })
    await waitFor(() => lead.sent.length === 2 || f.adapters.claude.sessions.length > 2)
    const delivered = f.adapters.claude.sessions.slice(1).flatMap(session => session.sent)
    assert.ok(delivered.some(text => text.startsWith('[HANUL:task_result]')))
  } finally { await f.cleanup() }
})

for (const ending of ['done', 'error'] as const) test(`B: a worker delivery stopped before the lead receives it keeps the result (${ending})`, async () => {
  const f = fixture()
  const open = f.adapters.claude.open.bind(f.adapters.claude)
  const queue = new EventQueue()
  let first = true, sent = false
  f.adapters.claude.open = async options => {
    const session = await open(options)
    const send = session.send.bind(session)
    return Object.assign(session, {
      // 첫 전달은 받았다는 신호 없이 멈춘다
      send(...args: Parameters<typeof send>): AsyncIterable<AiEvent> {
        if (!first) return send(...args)
        first = false; sent = true
        return queue.read()
      },
      async cancel() { queue.push(ending === 'done' ? { t: 'done', text: '' } : { t: 'error', code: 'other', message: 'interrupted' }); queue.end() }
    })
  }
  const service = f.createService()
  const { id } = service.create(f.project.id, '전달 멈춤', 'claude')
  const delivered = () => f.adapters.claude.sessions.flatMap(session => session.sent)
  try {
    const taskId = await finishWorker(f, service, id)
    await waitFor(() => sent)
    await service.cancel(id)
    await waitFor(() => !service.snapshot(id).active)
    await tick(); await tick()
    assert.deepEqual(delivered(), [])
    assert.deepEqual(pendingOf(service, service.currentId(id)).map(item => item.message.task.id), [taskId])
    service.send(id, '다음 질문')
    await waitFor(() => delivered().length === 1)
    f.adapters.claude.sessions.at(-1)!.emit({ t: 'done', text: '답변' })
    await waitFor(() => delivered().length === 2)
    assert.ok(delivered()[1].startsWith('[HANUL:task_result]'))
  } finally { await f.cleanup() }
})

test('C: a lead switch requested during a turn waits behind a queued notification turn', async () => {
  const f = fixture()
  let receive!: (stream: AsyncIterable<AiEvent>) => void
  const open = f.adapters.claude.open.bind(f.adapters.claude)
  f.adapters.claude.open = async options => Object.assign(await open(options), { onUnsolicited(handler: typeof receive) { receive = handler } })
  const service = f.createService()
  const { id } = service.create(f.project.id, '리드 전환', 'claude')
  try {
    service.send(id, '질문')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    service.orchestra.switchLead(id, 'codex', 'default')
    const queue = new EventQueue()
    receive(queue.read())
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '답변' })
    await waitFor(() => service.snapshot(id).active)
    await tick(); await tick()
    const switchedDuringNotification = service.snapshot(id).account?.provider === 'codex'
    queue.push({ t: 'done', text: '' }); queue.end()
    await waitFor(() => service.snapshot(id).account?.provider === 'codex')
    assert.equal(switchedDuringNotification, false)
  } finally { await f.cleanup() }
})

test('D: a result fetched by wait_task in a turn that is then cancelled is delivered afterwards', async () => {
  const f = fixture()
  const service = f.createService()
  const { id } = service.create(f.project.id, '취소', 'claude')
  try {
    service.send(id, '질문')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const taskId = await finishWorker(f, service, id)
    const got = await service.orchestra.call(id, 'wait_task', { taskId }) as { result: string }
    assert.equal(got.result, '워커 결과 본문')
    await service.cancel(id)
    await waitFor(() => f.adapters.claude.sessions.some(session => session.sent.some(text => text.startsWith('[HANUL:task_result]'))))
  } finally { await f.cleanup() }
})

test('D: a result fetched by wait_task in a finished turn is not delivered again', async () => {
  const f = fixture()
  const service = f.createService()
  const { id } = service.create(f.project.id, '완료', 'claude')
  try {
    service.send(id, '질문')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const taskId = await finishWorker(f, service, id)
    await service.orchestra.call(id, 'wait_task', { taskId })
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '받음' })
    await waitFor(() => !service.snapshot(id).active)
    await tick(); await tick()
    assert.equal(pendingOf(service, service.currentId(id)).length, 0)
    assert.deepEqual(f.adapters.claude.sessions[0].sent, ['질문'])
  } finally { await f.cleanup() }
})

test('E: calling task_status without an ID does not mark finished results as delivered', async () => {
  const f = fixture()
  const service = f.createService()
  const { id } = service.create(f.project.id, '목록', 'claude')
  try {
    service.send(id, '질문')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    await finishWorker(f, service, id)
    assert.deepEqual(await service.orchestra.call(id, 'task_status', {}), [])
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '답변' })
    await waitFor(() => f.adapters.claude.sessions.some(session => session.sent.some(text => text.startsWith('[HANUL:task_result]'))))
  } finally { await f.cleanup() }
})

test('F: a Claude notification turn accepts input immediately and clears it on its official echo', async () => {
  const f = fixture()
  const queue = new EventQueue()
  let receive!: (stream: AsyncIterable<AiEvent>) => void
  let enqueued: { id: string; text: string } | undefined
  const open = f.adapters.claude.open.bind(f.adapters.claude)
  f.adapters.claude.open = async options => Object.assign(await open(options), {
    onUnsolicited(handler: typeof receive) { receive = handler },
    async enqueue(text: string, opts?: { userMessageId?: string }) {
      assert.ok(opts?.userMessageId)
      enqueued = { id: opts.userMessageId, text }
    }
  })
  const service = f.createService()
  const { id } = service.create(f.project.id, '알림', 'claude')
  try {
    service.send(id, '처음')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const lead = f.adapters.claude.sessions[0]
    lead.emit({ t: 'done', text: '답' })
    await waitFor(() => !service.snapshot(id).active)
    receive(queue.read())
    await waitFor(() => service.snapshot(id).active)
    const sending = service.send(id, '알림 중 질문')
    await waitFor(() => !!enqueued)
    await sending
    assert.equal(service.snapshot(id).active, true)
    assert.equal(enqueued!.text, '알림 중 질문')
    assert.deepEqual(lead.sent, ['처음'])
    assert.deepEqual(service.snapshot(id).pendingSends, ['알림 중 질문'])
    queue.push({ t: 'user', ...enqueued! })
    await waitFor(() => service.snapshot(id).pendingSends?.length === 0)
    assert.equal(service.snapshot(id).requestId, enqueued!.id)
    queue.push({ t: 'done', text: '' }); queue.end()
    await waitFor(() => !service.snapshot(id).active)
  } finally { queue.end(); await f.cleanup() }
})

test('Claude sends input in a new turn if the notification ends just before enqueue', async () => {
  const f = fixture()
  const queue = new EventQueue()
  let receive!: (stream: AsyncIterable<AiEvent>) => void
  const open = f.adapters.claude.open.bind(f.adapters.claude)
  f.adapters.claude.open = async options => Object.assign(await open(options), { onUnsolicited(handler: typeof receive) { receive = handler } })
  const service = f.createService()
  const { id } = service.create(f.project.id, '대기', 'claude')
  try {
    service.send(id, '처음')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const lead = f.adapters.claude.sessions[0]
    lead.emit({ t: 'done', text: '답' })
    await waitFor(() => !service.snapshot(id).active)
    let enqueueAttempts = 0
    lead.enqueue = async () => {
      enqueueAttempts++
      queue.push({ t: 'done', text: '' }); queue.end()
      throw new ClaudeFollowupTurnEnded()
    }
    receive(queue.read())
    await waitFor(() => service.snapshot(id).active)
    const sending = service.send(id, '다음 질문')
    await waitFor(() => enqueueAttempts === 1)
    await sending
    await waitFor(() => lead.sent.length === 2)
    assert.deepEqual(lead.sent, ['처음', '다음 질문'])
    lead.emit({ t: 'done', text: '답' })
    await waitFor(() => !service.snapshot(id).active)
    assert.deepEqual(service.snapshot(id).pendingSends, [])
  } finally { queue.end(); await f.cleanup() }
})

test('G: Codex chat suggestions come back when the input is cleared, like Claude', () => {
  const renderer = readFileSync(path.join(__dirname, '../src/renderer/src/components/ChatPanel.tsx'), 'utf8')
  assert.doesNotMatch(renderer, /dismissedSuggestion/)
  assert.match(renderer, /const suggestion = canType && !active && !input \? snapshot\?\.suggestion : undefined/)
})

test('Codex 화면 갱신은 읽은 기록만 쓰고, 공식 변경 신호(턴 완료·목록 변경 알림)는 읽는 중이어도 놓치지 않는다', async () => {
  const f = fixture()
  // 실제 목록 변경 listener(생성자에서 붙음)를 잡아 둔다
  const listeners: ((account: any, cwd: string, changed: ReadonlySet<string>) => void)[] = []
  setSessionService(f.db, { async listSessions() { return [] }, async readMessages() { return [] }, onListChanged(listener) { listeners.push(listener); return () => undefined } })
  const service = f.createService()
  const { id } = service.create(f.project.id, 'Codex 조회', 'codex')
  try {
    service.send(id, 'hello')
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '답변' })
    await waitFor(() => !service.snapshot(id).active)
    await tick(); await tick()
    const svc = sessionService(f.db) as any
    const read = svc.readMessages.bind(svc), list = svc.listSessions.bind(svc)
    let reads = 0, lists = 0, gate: Promise<void> | undefined
    svc.readMessages = async (...args: any[]) => { reads++; await gate; return read(...args) }
    svc.listSessions = async (...args: any[]) => { lists++; return list(...args) }
    const sessionId = f.adapters.codex.sessions[0].sessionId
    await service.refreshForView(id)
    const first = reads
    assert.ok(first <= 1)
    await Promise.all([service.refreshForView(id), service.refreshForView(id), service.refreshForView(id)])
    assert.equal(reads, first, '같은 화면 갱신 반복은 기록을 다시 읽지 않는다')
    assert.equal(lists, 0, '일반 화면 갱신은 공식 목록도 부르지 않는다')
    // 읽는 중 턴 완료(force) 신호 여러 번 → 끝난 뒤 한 번만 더 읽는다
    let open!: () => void
    gate = new Promise(resolve => { open = resolve })
    let before = reads
    const a = service.refreshHistory(id, sessionId)
    await waitFor(() => reads === before + 1)
    const b = service.refreshHistory(id, sessionId), c = service.refreshHistory(id, sessionId), d = service.refreshForView(id)
    open(); gate = undefined
    await Promise.all([a, b, c, d])
    assert.equal(reads, before + 2, '읽는 중 들어온 force 신호들은 한 번의 추가 읽기로 합친다')
    // 읽는 중 실제 목록 변경 알림(기존 listener 경로) → force 없는 호출이라도 흡수되지 않고 한 번 더 읽는다
    gate = new Promise(resolve => { open = resolve })
    before = reads
    const e = service.refreshHistory(id, sessionId)
    await waitFor(() => reads === before + 1)
    f.adapters.codex.revision++
    const notified = f.notifications.length
    assert.equal(listeners.length, 1)
    const account = service.snapshot(id).account!
    listeners[0](account, f.cwd, new Set([sessionId]))
    open(); gate = undefined
    await e
    await waitFor(() => reads === before + 2 && f.notifications.length > notified)
    assert.equal(f.notifications.at(-1)?.event.t, 'refresh')
  } finally { await f.cleanup() }
})

test('turn.finished carries only the answer of its own turn, including worker delivery turns', async () => {
  const f = fixture()
  f.adapters.codex.readUsage = async () => ({ windows: [{ label: 'primary', percent: 20 }], checkedAt: Date.now() })
  const answers: (string | undefined)[] = []
  const off = events.on('turn.finished', event => { answers.push(event.answer) })
  try {
    const service = f.createService()
    const { id } = service.create(f.project.id, '알림', 'claude')
    const finish = async (count: number, text: string) => {
      await waitFor(() => f.adapters.claude.sessions[0]?.sent.length === count)
      f.adapters.claude.sessions[0].emit({ t: 'done', text })
      await waitFor(() => answers.length === count && !service.isTurnActive(id))
    }
    service.send(id, '질문'); await finish(1, '첫 답변')
    service.send(id, '/compact'); await finish(2, '')
    const { taskIds: [taskId] } = service.orchestra.dispatch(id, [{ title: '확인', prompt: '읽기', files: [], readOnly: true, worker: 'codex' }])
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '팀원 결과' })
    await waitFor(() => service.orchestra.status(id, taskId)[0].status === 'done')
    await finish(3, '결과를 정리했습니다')
    assert.deepEqual(answers, ['첫 답변', undefined, '결과를 정리했습니다'])
  } finally { off(); await f.cleanup() }
})
