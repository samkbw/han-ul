import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { leadInstructions } from '../src/main/conversation/instructions'
import { fixture, tick, waitFor } from './fakes'

test('new conversations use the selected provider and reuse its default account', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const first = service.create(f.project.id, 'Claude 대화', 'claude')
    const second = service.create(f.project.id, 'Claude 또 대화', 'claude')
    const codex = service.create(f.project.id, 'Codex 대화', 'codex')
    assert.equal(first.leadAccountId, second.leadAccountId)
    assert.notEqual(first.leadAccountId, codex.leadAccountId)
    assert.equal(service.snapshot(first.id).account?.provider, 'claude')
    assert.equal(service.snapshot(codex.id).account?.provider, 'codex')
    assert.equal(service.snapshot(first.id).account?.home, path.join(homedir(), '.claude'))
    assert.equal(service.snapshot(codex.id).account?.home, path.join(homedir(), '.codex'))
    assert.equal((f.db.prepare('SELECT COUNT(*) AS count FROM accounts').get() as { count: number }).count, 2)
    assert.equal(f.adapters.claude.opens.length + f.adapters.codex.opens.length, 0)
  } finally { await f.cleanup() }
})

for (const provider of ['claude', 'codex'] as const) {
  test(`${provider} reads authored session history and resumes its provider session after service restart`, async () => {
    const f = fixture()
    try {
      const service = f.createService()
      const conversation = service.create(f.project.id, '대화', provider)
      service.send(conversation.id, 'hello')
      const adapter = f.adapters[provider]
      await waitFor(() => Boolean(adapter.sessions[0]?.sent.length))
      const session = adapter.sessions[0]
      session.emit({ t: 'text', id: 'reply-1', delta: 'h' })
      await waitFor(() => service.snapshot(conversation.id).messages.some(m => m.id === 'reply-1' && m.text === 'h'))
      session.emit({ t: 'tool', name: 'npm test', phase: 'start' })
      await waitFor(() => service.snapshot(conversation.id).progress.includes('npm test'))
      session.emit({ t: 'text', id: 'reply-1', delta: 'i' })
      session.emit({ t: 'done', text: 'hi' })
      await waitFor(() => !service.snapshot(conversation.id).active)
      const firstHistory = service.snapshot(conversation.id).messages
      assert.deepEqual(firstHistory.map(m => [m.role, m.text, m.provider]), [['user', 'hello', provider], ['lead', 'hi', provider]])
      assert.equal(firstHistory[1].accountId, conversation.leadAccountId)
      assert.equal(adapter.opens[0].cwd, f.cwd)
      assert.equal(adapter.opens[0].role, 'lead')
      assert.equal(adapter.opens[0].instructions, leadInstructions(f.dir, true))
      assert.equal(readFileSync(adapter.opens[0].instructionsFile!, 'utf8'), adapter.opens[0].instructions)
      await service.close()
      assert.equal(session.closeCount, 1)
      f.reopenDatabase()
      const reopened = f.createService()
      conversation.id = session.sessionId
      await reopened.list(f.project.id)
      await reopened.refreshHistory(conversation.id)
      assert.deepEqual(reopened.snapshot(conversation.id).messages, firstHistory)
      reopened.send(conversation.id, 'what was asked?')
      await waitFor(() => Boolean(adapter.sessions[1]?.sent.length))
      assert.equal(adapter.opens[1].resumeId, session.sessionId)
      assert.equal(adapter.sessions[1].sessionId, session.sessionId)
      adapter.sessions[1].emit({ t: 'done', text: 'You asked hello.' })
      await waitFor(() => !reopened.snapshot(conversation.id).active)
      assert.deepEqual(reopened.snapshot(conversation.id).messages.map(m => m.text), ['hello', 'hi', 'what was asked?', 'You asked hello.'])
      assert.equal((f.db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE conversation_id=?').get(conversation.id) as { count: number }).count, 0)
    } finally { await f.cleanup() }
  })
}

test('later sends reuse the existing session', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '대화', 'claude')
    service.send(conversation.id, 'one')
    await waitFor(() => Boolean(f.adapters.claude.sessions[0]?.sent.length))
    assert.deepEqual(service.snapshot(conversation.id).messages.map(m => m.text), ['one'])
    f.adapters.claude.sessions[0].emit({ t: 'done', text: 'first' })
    await waitFor(() => !service.snapshot(conversation.id).active)
    service.send(conversation.id, 'two')
    await waitFor(() => f.adapters.claude.sessions[0].sent.length === 2)
    assert.equal(f.adapters.claude.opens.length, 1)
    assert.deepEqual(f.adapters.claude.sessions[0].sent, ['one', 'two'])
    f.adapters.claude.sessions[0].emit({ t: 'done', text: 'second' })
    await waitFor(() => !service.snapshot(conversation.id).active)
  } finally { await f.cleanup() }
})

test('멈춤은 살아 있는 AI 프로그램을 닫지 않고 이어 쓰며 오류로 보이지 않는다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '대화', 'claude')
    for (const alive of [true, false]) {
      const count = f.adapters.claude.sessions.length || 1
      const sent = f.adapters.claude.sessions.at(-1)?.sent.length ?? 0
      service.send(conversation.id, 'work')
      await waitFor(() => (f.adapters.claude.sessions.at(-1)?.sent.length ?? 0) > sent && service.snapshot(conversation.id).active)
      const session = f.adapters.claude.sessions.at(-1)!
      Object.assign(session, { alive: () => alive })
      const idles = f.notifications.filter(n => n.event.t === 'idle').length
      await service.cancel(conversation.id)
      session.emit({ t: 'error', code: 'unknown', message: 'ede_diagnostic' } as never)
      await waitFor(() => f.notifications.filter(n => n.event.t === 'idle').length > idles)
      assert.equal(f.adapters.claude.sessions.length, count)
      assert.equal(session.closeCount, alive ? 0 : 1)
      assert.ok(!JSON.stringify(f.notifications).includes('ede_diagnostic') || !alive)
    }
  } finally { await f.cleanup() }
})

test('AI에 들어가기 전에 멈춘 글은 입력칸으로 되돌리고, 들어간 글은 되돌리지 않는다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '대화', 'claude')
    const unsent = () => f.notifications.filter(n => n.event.t === 'unsent').map(n => (n.event as { text: string }).text)
    const idles = () => f.notifications.filter(n => n.event.t === 'idle').length
    // 준비 중(보내기 전)에 멈춤
    service.send(conversation.id, '첫 글')
    await service.cancel(conversation.id)
    await waitFor(() => idles() === 1 && unsent().length === 1)
    assert.deepEqual(unsent(), ['첫 글'])
    assert.ok(f.adapters.claude.sessions.every(s => !s.sent.length))
    // 받은 것을 되돌려준 뒤 멈춤
    service.send(conversation.id, '둘째 글')
    await waitFor(() => f.adapters.claude.sessions.some(s => s.sent.length))
    const session = f.adapters.claude.sessions.find(s => s.sent.length)!
    const sent = (session.sendOpts[0] as { userMessageId: string }).userMessageId
    session.emit({ t: 'user', id: sent, text: '둘째 글' } as never)
    await new Promise(ok => setTimeout(ok, 20))
    await service.cancel(conversation.id)
    await waitFor(() => idles() === 2)
    await new Promise(ok => setTimeout(ok, 50))
    assert.deepEqual(unsent(), ['첫 글'])
  } finally { await f.cleanup() }
})

for (const when of ['during turn', 'while idle'] as const) test(`Claude reopens a process that exited ${when}`, async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { id } = service.create(f.project.id, '대화', 'claude')
    service.send(id, 'first')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const first = f.adapters.claude.sessions[0]
    let alive = true
    first.alive = () => alive
    if (when === 'during turn') {
      alive = false
      first.emit({ t: 'error', code: 'process', message: 'process exited' })
    } else first.emit({ t: 'done', text: 'finished' })
    await waitFor(() => !service.snapshot(id).active)
    assert.equal(first.closeCount, when === 'during turn' ? 1 : 0)
    alive = false
    const open = f.adapters.claude.open.bind(f.adapters.claude)
    f.adapters.claude.open = async options => {
      assert.deepEqual(service.snapshot(id).pendingSends, ['next'])
      return open(options)
    }
    service.send(id, 'next')
    await waitFor(() => !!f.adapters.claude.sessions[1]?.sent.length)
    assert.equal(first.closeCount, 1)
    assert.equal(f.adapters.claude.opens[1].resumeId, first.sessionId)
    f.adapters.claude.sessions[1].emit({ t: 'done', text: 'continued' })
    await waitFor(() => !service.snapshot(id).active)
  } finally { await f.cleanup() }
})

test('cancel interrupts its session, denies its pending permission, and reuses the live session', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '대화', 'codex')
    service.send(conversation.id, 'work')
    await waitFor(() => Boolean(f.adapters.codex.sessions[0]?.sent.length))
    const session = f.adapters.codex.sessions[0]
    const approval = session.handler({ id: 'permission', provider: 'codex', accountId: conversation.leadAccountId!, sessionId: session.sessionId,
      kind: 'command', tool: 'command', detail: 'npm test', raw: {} })
    await service.cancel(conversation.id)
    assert.equal(await approval, 'deny')
    await waitFor(() => f.notifications.some(n => n.id === service.currentId(conversation.id) && n.event.t === 'idle'))
    assert.equal(session.cancelCount, 1)
    assert.equal(session.closeCount, 0)
    assert.equal(service.snapshot(conversation.id).active, false)
    service.send(conversation.id, 'continue')
    await waitFor(() => session.sent.length === 2)
    assert.equal(f.adapters.codex.sessions.length, 1)
    session.emit({ t: 'done', text: 'continued' })
    await waitFor(() => !service.snapshot(conversation.id).active)
  } finally { await f.cleanup() }
})

test('close finishes active turns, closes children, and rejects new sends', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '대화', 'claude')
    service.send(conversation.id, 'work')
    await waitFor(() => Boolean(f.adapters.claude.sessions[0]?.sent.length))
    await service.close()
    assert.equal(f.adapters.claude.sessions[0].closeCount >= 1, true)
    assert.equal(service.snapshot(conversation.id).active, false)
    assert.throws(() => service.send(conversation.id, 'again'), /종료/)
  } finally { await f.cleanup() }
})

test('close waits for a session still opening and closes it before returning', async () => {
  const f = fixture()
  let release!: () => void
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '대화', 'codex')
    f.adapters.codex.opening = new Promise<void>(resolve => { release = resolve })
    service.send(conversation.id, 'work')
    let closed = false
    const closing = service.close().then(() => { closed = true })
    await tick()
    assert.equal(closed, false, 'open 중인 세션의 정리를 기다려야 합니다.')
    release()
    await closing
    assert.ok(f.adapters.codex.sessions[0].closeCount >= 1)
    assert.deepEqual(f.adapters.codex.sessions[0].sent, [])
    assert.equal(service.snapshot(conversation.id).active, false)
  } finally { release?.(); await tick(); await f.cleanup() }
})

for (const outcome of ['done', 'error'] as const) {
  test(`${outcome} turn clears stale permissions while preserving another session's request`, async () => {
    const f = fixture()
    try {
      const service = f.createService()
      const conversation = service.create(f.project.id, '대화', 'codex')
      service.send(conversation.id, 'work')
      await waitFor(() => Boolean(f.adapters.codex.sessions[0]?.sent.length))
      const session = f.adapters.codex.sessions[0]
      const stale = session.handler({ id: 'stale', provider: 'codex', accountId: conversation.leadAccountId!, sessionId: session.sessionId,
        kind: 'file', tool: 'fileChange', detail: 'test.txt', raw: {} })
      const unrelated = f.permissions.request({ id: 'other', provider: 'claude', accountId: 'other-account', sessionId: 'other-session',
        kind: 'command', tool: 'Bash', detail: 'npm test', raw: {} })
      assert.equal(f.permissions.current()?.id, 'stale')
      session.emit(outcome === 'done' ? { t: 'done', text: 'finished' } : { t: 'error', code: 'process', message: 'process failed' })
      await waitFor(() => f.notifications.some(n => n.id === service.currentId(conversation.id) && n.event.t === 'idle'))
      assert.equal(f.permissions.current()?.id, 'other')
      assert.equal(await stale, 'deny')
      assert.equal(session.closeCount, 0)
      if (outcome === 'error') {
        assert.deepEqual(service.snapshot(conversation.id).followUp?.modes, [])
        service.send(conversation.id, 'continue')
        await waitFor(() => session.sent.length === 2)
        assert.equal(f.adapters.codex.sessions.length, 1)
        session.emit({ t: 'done', text: 'continued' })
        await waitFor(() => !service.snapshot(conversation.id).active)
      }
      assert.ok(service.snapshot(conversation.id).messages.some(m => m.text === (outcome === 'done' ? 'finished' : 'process failed')))
      f.permissions.answer('other', 'deny')
      assert.equal(await unrelated, 'deny')
      assert.equal(f.permissions.current(), null)
    } finally { await f.cleanup() }
  })
}

test('Claude refreshes the official summary after a streamed context event', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, 'context', 'claude')
    service.send(conversation.id, 'hello')
    await waitFor(() => Boolean(f.adapters.claude.sessions[0]?.sent.length))
    const session = f.adapters.claude.sessions[0]
    const summary = { usedTokens: 1000, maxTokens: 200000, breakdown: { totalTokens: 1000, maxTokens: 200000, percentage: 1, categories: [{ name: 'Official row', tokens: 1000 }] } }
    Object.assign(session, { readContext: async () => summary })
    session.emit({ t: 'context', context: { usedTokens: 900, maxTokens: 200000 } })
    session.emit({ t: 'done', text: 'hi' })
    await waitFor(() => Boolean(service.snapshot(conversation.id).context?.breakdown))
    assert.deepEqual(service.snapshot(conversation.id).context, summary)
    Object.assign(session, { readContext: async () => undefined })
    service.send(conversation.id, 'again')
    await waitFor(() => session.sent.length === 2)
    session.emit({ t: 'done', text: 'hi again' })
    await waitFor(() => !service.snapshot(conversation.id).context?.breakdown)
    assert.deepEqual(service.snapshot(conversation.id).context, { usedTokens: 1000, maxTokens: 200000 })
  } finally { await f.cleanup() }
})

for (const provider of ['claude', 'codex'] as const) test(`${provider} command output pieces are ${provider === 'codex' ? 'batched into the live row before the next event' : 'not sent to the chat'}`, async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '대화', provider)
    service.send(conversation.id, 'run')
    const adapter = f.adapters[provider]
    await waitFor(() => Boolean(adapter.sessions[0]?.sent.length))
    const session = adapter.sessions[0]
    const activity = { type: 'commandExecution', name: 'commandExecution', command: 'npm test' }
    const row = () => service.snapshot(conversation.id).messages.find(message => message.id === 'cmd')
    session.emit({ t: 'activity', id: 'cmd', activity: { ...activity, status: 'inProgress' } })
    for (let index = 0; index < 100; index++) session.emit({ t: 'toolOutput', id: 'cmd', text: `${index}\n`, append: true })
    const all = Array.from({ length: 100 }, (_, index) => `${index}\n`).join('')
    // 다음 이벤트가 없어도 모은 출력이 나온다
    if (provider === 'codex') await waitFor(() => row()?.activity?.output === all)
    session.emit({ t: 'toolOutput', id: 'cmd', text: 'end', append: true })
    session.emit({ t: 'activity', id: 'cmd', activity: { ...activity, status: 'completed' } })
    session.emit({ t: 'done', text: '', turnStatus: 'completed' })
    await waitFor(() => !service.snapshot(conversation.id).active)
    const sent = f.notifications.filter(notification => notification.event.t === 'toolOutput').length
    if (provider === 'claude') assert.equal(sent, 0)
    else {
      assert.ok(sent >= 2 && sent < 10, `${sent}`)
      const events = f.notifications.map(notification => notification.event).filter(event => event.t === 'toolOutput' || event.t === 'activity')
      assert.deepEqual(events.slice(-2).map(event => event.t), ['toolOutput', 'activity'])
    }
  } finally { await f.cleanup() }
})
