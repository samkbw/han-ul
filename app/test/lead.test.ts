import './helpers/i18n'
// 모델 고르기·바꾸기와 총괄 AI 바꾸기 (PLAN 2장, DESIGN 7장)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Conversations } from '../src/main/conversation'
import { BASE_INSTRUCTIONS } from '../src/main/conversation/instructions'
import type { DB } from '../src/main/store/db'
import { type FakeSession, fixture, waitFor } from './fakes'

const count = (db: DB, sql: string, ...args: unknown[]) => (db.prepare(sql).get(...args) as { count: number }).count

async function finishTurn(service: Conversations, id: string, session: () => FakeSession | undefined, text: string, sentCount: number) {
  await waitFor(() => session()?.sent.length === sentCount)
  session()!.emit({ t: 'done', text })
  await waitFor(() => !service.snapshot(id).active)
}

test('model lists keep only account models with default first, and fall back to default with a note', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    f.adapters.codex.models = ['gpt-a', '', 'default', 'gpt-a', 'gpt-b']
    assert.deepEqual(await service.models('codex'), { models: ['default', 'gpt-a', 'gpt-b'] })
    f.adapters.claude.models = new Error('logged out')
    const failed = await service.models('claude')
    assert.deepEqual(failed.models, ['default'])
    assert.match(failed.note ?? '', /기본 모델만/)
    await assert.rejects(service.checkModel('codex', 'not-listed'), /쓸 수 없는 모델/)
    await service.checkModel('codex', 'gpt-b')
    const conversation = service.create(f.project.id, '대화', 'codex', 'gpt-b')
    assert.equal(conversation.leadModel, 'default')
    assert.equal(service.snapshot(conversation.id).model, 'default')
    await assert.rejects(service.setModel(conversation.id, 'not-listed'), /쓸 수 없는 모델/)
    assert.equal(service.snapshot(conversation.id).model, 'default')
  } finally { await f.cleanup() }
})

test('claude model change uses the running session without restart', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const claude = f.adapters.claude
    claude.models = ['opus', 'sonnet', 'haiku']
    const conversation = service.create(f.project.id, '대화', 'claude', 'sonnet')
    service.send(conversation.id, 'one')
    await waitFor(() => Boolean(claude.sessions[0]?.sent.length))
    assert.equal(claude.opens[0].model, undefined)
    await service.setModel(conversation.id, 'haiku')
    assert.equal(service.snapshot(conversation.id).active, true)
    assert.equal(claude.sessions[0].closeCount, 0, '답변 중에는 프로세스를 다시 띄우지 않는다')
    await finishTurn(service, conversation.id, () => claude.sessions[0], 'first', 1)
    assert.equal(claude.opens.length, 1)
    service.send(conversation.id, 'two')
    await finishTurn(service, conversation.id, () => claude.sessions[0], 'second', 2)
    assert.equal(claude.sessions[0].closeCount, 0)
    assert.equal(claude.sessions[0].settings.model, 'haiku')
    assert.equal(count(f.db, 'SELECT COUNT(*) AS count FROM sessions WHERE conversation_id=?', conversation.id), 0)
  } finally { await f.cleanup() }
})

test('codex model change is passed on the next turn of the same session', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const codex = f.adapters.codex
    const conversation = service.create(f.project.id, '대화', 'codex')
    service.send(conversation.id, 'one')
    await waitFor(() => Boolean(codex.sessions[0]?.sent.length))
    assert.equal(codex.opens[0].model, undefined)
    await service.setModel(conversation.id, 'account-model')
    await finishTurn(service, conversation.id, () => codex.sessions[0], 'first', 1)
    service.send(conversation.id, 'two')
    await finishTurn(service, conversation.id, () => codex.sessions[0], 'second', 2)
    assert.equal(codex.opens.length, 1)
    assert.deepEqual(codex.sessions[0].sendOpts.map((o: any) => o?.model), [undefined, undefined])
    service.send(conversation.id, 'three')
    await finishTurn(service, conversation.id, () => codex.sessions[0], 'third', 3)
    assert.equal((codex.sessions[0].sendOpts[2] as any)?.model, undefined, '한 번 바꾼 뒤에는 다시 보내지 않는다')
  } finally { await f.cleanup() }
})

test('switching is refused while a turn runs, and a failed handoff keeps the current lead', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { claude, codex } = f.adapters
    const conversation = service.create(f.project.id, '대화', 'claude')
    service.send(conversation.id, 'work')
    await waitFor(() => Boolean(claude.sessions[0]?.sent.length))
    assert.throws(() => service.switchLead(conversation.id, 'codex', 'default'), /답변 중/)
    await finishTurn(service, conversation.id, () => claude.sessions[0], 'done', 1)
    assert.throws(() => service.switchLead(conversation.id, 'claude', 'default'), /이미 Claude/)
    codex.opening = Promise.reject(new Error('logged out'))
    codex.opening.catch(() => {})
    service.switchLead(conversation.id, 'codex', 'default')
    assert.equal(claude.sessions[0].sent.length, 1)
    await waitFor(() => !service.snapshot(conversation.id).active)
    const snap = service.snapshot(conversation.id)
    assert.equal(snap.account?.provider, 'claude')
    assert.match(snap.messages.at(-1)!.text, /리드를 바꾸지 못했습니다/)
    service.send(conversation.id, 'again')
    await waitFor(() => Boolean(claude.sessions[1]?.sent.length))
    assert.equal(claude.opens[1].resumeId, claude.sessions[0].sessionId)
    await finishTurn(service, conversation.id, () => claude.sessions[1], 'ok', 1)
  } finally { await f.cleanup() }
})

test('a session that ever appeared in the official list is resumed by the CLI', async () => {
  const f = fixture()
  try {
    const service = f.createService(), codex = f.adapters.codex
    const conversation = service.create(f.project.id, '대화', 'codex')
    service.send(conversation.id, 'first')
    await finishTurn(service, conversation.id, () => codex.sessions[0], 'ok', 1)
    const cli = await service.enterCli(conversation.id)
    assert.equal(cli.resumeId, codex.sessions[0].sessionId)
    service.leaveCli(conversation.id)
  } finally { await f.cleanup() }
})

test('a failed delete does not leave the conversation stuck as deleting', async () => {
  const f = fixture()
  try {
    const service = f.createService(), claude = f.adapters.claude
    const conversation = service.create(f.project.id, '대화', 'claude')
    service.send(conversation.id, 'first')
    await finishTurn(service, conversation.id, () => claude.sessions[0], 'ok', 1)
    const close = claude.sessions[0].close.bind(claude.sessions[0])
    claude.sessions[0].close = async () => { throw new Error('close failed') }
    await assert.rejects(service.delete(conversation.id), /close failed/)
    claude.sessions[0].close = close
    service.send(conversation.id, 'still here')
    await finishTurn(service, conversation.id, () => claude.sessions[0], 'ok again', 2)
  } finally { await f.cleanup() }
})


for (const failure of ['history', 'event'] as const) test(`handoff ${failure} failure respects whether the lead was committed`, async () => {
  const f = fixture()
  const { events } = await import('../src/main/events')
  const failEvent = () => { throw new Error('event failed') }
  let unsubscribe: (() => void) | undefined
  try {
    const service = f.createService(), c = service.create(f.project.id, 'handoff failure', 'claude')
    if (failure === 'history') service.refreshHistory = async () => { throw new Error('history failed') }
    if (failure === 'event') unsubscribe = events.on('lead.changed', failEvent)
    service.switchLead(c.id, 'codex', 'default')
    await waitFor(() => !!f.adapters.codex.sessions[0] && !service.snapshot(c.id).switching)
    assert.equal(f.adapters.codex.sessions[0].sent.length, 0)
    await waitFor(() => !service.snapshot(c.id).active)
    const session = f.adapters.codex.sessions[0]
    if (failure === 'history') assert.ok(service.snapshot(c.id).messages.some(m => m.text.includes('기록을 읽지 못했습니다')))
  } finally { unsubscribe?.(); await f.cleanup() }
})

/** Codex: a conversation whose thread has no official history yet (before the first user message) */
async function emptyCodexConversation(f: ReturnType<typeof fixture>) {
  const service = f.createService(), codex = f.adapters.codex
  const conversation = service.create(f.project.id, '빈 대화', 'codex')
  service.warm(conversation.id)
  await waitFor(() => codex.sessions.length === 1 && service.snapshot(conversation.id).account?.provider === 'codex')
  const empty = codex.sessions[0].sessionId
  codex.records.delete(empty)
  return { service, codex, conversation, empty }
}

test('CLI on an empty Codex conversation opens a new session and follows the hook session id', async () => {
  const f = fixture()
  try {
    const { service, codex, conversation } = await emptyCodexConversation(f)
    const cli = await service.enterCli(conversation.id)
    assert.equal(cli.resumeId, undefined, '기록이 없는 세션은 이어 열지 않는다')
    service.cliSession(conversation.id, '')
    codex.records.set('cli-thread', [])
    service.cliSession(conversation.id, 'cli-thread')
    service.leaveCli(conversation.id)
    await waitFor(() => !service.snapshot(conversation.id).active && codex.opens.some(o => o.resumeId === 'cli-thread'))
    service.send(conversation.id, 'back in chat')
    const session = () => codex.sessions.find(s => s.sessionId === 'cli-thread')
    await finishTurn(service, conversation.id, session, 'still works', 1)
    assert.deepEqual(service.snapshot('cli-thread').messages.map(m => m.text), ['back in chat', 'still works'], '대화 번호가 CLI 세션 번호로 바뀐다')
    service.cliSession(conversation.id, 'late-thread')
    assert.ok(service.snapshot('cli-thread').messages.length === 2 && !codex.opens.some(o => o.resumeId === 'late-thread'), 'CLI가 닫힌 뒤 온 번호는 따르지 않는다')
  } finally { await f.cleanup() }
})

test('Codex thread without turns: resume "no rollout found" opens a new thread and keeps its id', async () => {
  const f = fixture()
  try {
    const { service, codex, conversation, empty } = await emptyCodexConversation(f)
    const open = codex.open.bind(codex)
    codex.open = async options => {
      if (options.resumeId === empty) { codex.opens.push(options); throw new Error(`thread/resume: no rollout found for thread id ${empty}`) }
      return open(options)
    }
    await service.enterCli(conversation.id) // closes the running lead
    service.leaveCli(conversation.id)
    service.send(conversation.id, 'hi')
    await waitFor(() => Boolean(codex.sessions[1]?.sent.length))
    assert.ok(codex.opens.some(o => o.resumeId === empty), '먼저 이어 열기를 시도한다')
    assert.equal(codex.opens.at(-1)!.resumeId, undefined, '이어 열기 실패 뒤 새로 연다')
    await finishTurn(service, conversation.id, () => codex.sessions[1], 'hello', 1)
    const next = codex.sessions[1].sessionId
    assert.deepEqual(service.snapshot(next).messages.map(m => [m.role, m.text]), [['user', 'hi'], ['lead', 'hello']])
    assert.ok((await service.list(f.project.id)).some(s => s.id === next))
  } finally { await f.cleanup() }
})

test('a thread that had history is not replaced when resume fails', async () => {
  const f = fixture()
  try {
    const service = f.createService(), codex = f.adapters.codex
    const conversation = service.create(f.project.id, '대화', 'codex')
    service.send(conversation.id, 'first')
    await finishTurn(service, conversation.id, () => codex.sessions[0], 'ok', 1)
    const used = codex.sessions[0].sessionId
    await service.close()
    const open = codex.open.bind(codex)
    codex.open = async options => { if (options.resumeId === used) throw new Error(`no rollout found for thread id ${used}`); return open(options) }
    const again = f.createService()
    await again.list(f.project.id)
    again.send(used, 'second')
    await waitFor(() => !again.snapshot(used).active)
    assert.equal(codex.sessions.length, 1, '기록이 있던 세션은 새 세션으로 바꾸지 않는다')
    assert.ok((await again.list(f.project.id)).some(s => s.id === used))
  } finally { await f.cleanup() }
})


test('external Codex turn card waits for its own input and follows the previous answer', async () => {
  const f = fixture()
  try {
    const { EventQueue } = await import('../src/main/adapters/process')
    const { progressReducer, cardsByRequest } = await import('../src/renderer/src/progress')
    let receive: ((events: AsyncIterable<import('../src/main/adapters/types').AiEvent>) => void) | undefined
    const open = f.adapters.codex.open.bind(f.adapters.codex)
    f.adapters.codex.open = async options => {
      const session = await open(options)
      session.onUnsolicited = handler => { receive = handler }
      return session
    }
    const service = f.createService(), c = service.create(f.project.id, 'external', 'codex')
    service.send(c.id, 'desktop')
    await finishTurn(service, c.id, () => f.adapters.codex.sessions[0], 'desktop answer', 1)
    const oldRequest = service.snapshot(c.id).requestId
    const queue = new EventQueue()
    receive!(queue.read())
    await waitFor(() => service.snapshot(c.id).active && !(service as any).state(c.id).unsolicitedReady)
    assert.equal(service.snapshot(c.id).requestId, undefined)
    queue.push({ t: 'user', id: 'phone-input', text: 'phone' })
    await waitFor(() => service.snapshot(c.id).requestId === 'phone-input')
    queue.push({ t: 'reply', id: 'phone-answer', text: 'phone answer' })
    queue.push({ t: 'done', text: 'phone answer' }); queue.end()
    await waitFor(() => !service.snapshot(c.id).active)
    const messages = service.snapshot(c.id).messages
    assert.deepEqual(messages.filter(m => m.role !== 'system').map(m => m.text), ['desktop', 'desktop answer', 'phone', 'phone answer'])
    const cards = progressReducer([], { t: 'begin', id: 'phone-card', requestId: 'phone-input', who: 'Codex', at: 1 })
    const groups = cardsByRequest(cards, messages)
    assert.equal(groups.has(oldRequest!), false)
    assert.equal(groups.get('phone-input')?.[0].id, 'phone-card')
  } finally { await f.cleanup() }
})

for (const target of ['codex', 'claude'] as const) test(`handoff to ${target} is instructions only and survives reopen before user input`, async () => {
  const f = fixture()
  try {
    let service = f.createService()
    const source = target === 'codex' ? 'claude' : 'codex'
    const c = service.create(f.project.id, 'handoff', source)
    service.send(c.id, 'original')
    await finishTurn(service, c.id, () => f.adapters[source].sessions[0], 'original answer', 1)
    const oldId = f.adapters[source].sessions[0].sessionId
    service.switchLead(c.id, target, 'default')
    await waitFor(() => !service.snapshot(c.id).switching)
    const next = f.adapters[target].sessions[0]
    assert.deepEqual(next.sent, [])
    const options = f.adapters[target].opens[0]
    assert.match(options.instructions!, /\[HANUL:handoff\]/)
    assert.ok(options.instructions!.includes(oldId))
    assert.doesNotMatch(options.instructions!, /Reply briefly that you are ready/)
    assert.equal(readFileSync(options.instructionsFile!, 'utf8'), options.instructions)
    const expected = ['original', 'original answer', `리드가 ${target === 'codex' ? 'Codex' : 'Claude'}로 바뀌었습니다`]
    assert.deepEqual(service.snapshot(next.sessionId).messages.filter(m => m.role !== 'system' || m.kind === 'lead_change').map(m => m.text), expected)
    await service.close(); f.reopenDatabase(); service = f.createService()
    await service.list(f.project.id); await service.refreshHistory(next.sessionId)
    assert.deepEqual(service.snapshot(next.sessionId).messages.map(m => m.text), expected)
    service.send(next.sessionId, 'real first input')
    await finishTurn(service, next.sessionId, () => f.adapters[target].sessions.at(-1), 'answer', 1)
    assert.deepEqual(f.adapters[target].sessions.at(-1)!.sent, ['real first input'])
    assert.match(f.adapters[target].opens.at(-1)!.instructions!, /\[HANUL:handoff\]/)
  } finally { await f.cleanup() }
})


for (const target of ['codex', 'claude'] as const) test(`empty ${target} handoff restores the last lead when no official session file exists`, async () => {
  const f = fixture()
  try {
    const { saveLastConversation } = await import('../src/main/store/workspace')
    const { sessionService } = await import('../src/main/transcript/sessions')
    let service = f.createService()
    const source = target === 'codex' ? 'claude' : 'codex'
    const c = service.create(f.project.id, 'empty handoff', source)
    service.send(c.id, 'original')
    await finishTurn(service, c.id, () => f.adapters[source].sessions[0], 'original answer', 1)
    service.switchLead(c.id, target, 'default')
    await waitFor(() => !service.snapshot(c.id).switching)
    const id = f.adapters[target].sessions[0].sessionId
    const account = service.snapshot(id).account!
    saveLastConversation(f.db, f.project.id, { id, accountId: account.id, provider: target })
    await service.close(); f.reopenDatabase(); service = f.createService()
    f.adapters[target].records.delete(id)
    sessionService(f.db).findSession = async () => null
    const restored = await service.findConversation(f.project.id, id)
    assert.equal(restored?.provider, target)
    await service.refreshHistory(id)
    assert.ok(service.snapshot(id).messages.some(m => m.kind === 'lead_change'))
    const open = f.adapters[target].open.bind(f.adapters[target])
    f.adapters[target].open = async options => {
      if (options.resumeId === id) throw new Error(target === 'codex' ? 'no rollout found' : 'No conversation found with session ID')
      return open(options)
    }
    service.send(id, 'first real message')
    await finishTurn(service, id, () => f.adapters[target].sessions.at(-1), 'answer', 1)
    assert.match(f.adapters[target].opens.at(-1)!.instructions!, /\[HANUL:handoff\]/)
    assert.ok(service.snapshot(id).messages.some(m => m.text === 'original answer'))
    assert.deepEqual(f.adapters[target].sessions.at(-1)!.sent, ['first real message'])
    const used = service.currentId(id)
    await service.close(); f.reopenDatabase(); service = f.createService()
    f.adapters[target].records.delete(used)
    sessionService(f.db).findSession = async () => null
    assert.equal(await service.findConversation(f.project.id, used), null, '입력 후 지우거나 보관한 세션은 다시 만들지 않는다')
  } finally { await f.cleanup() }
})
