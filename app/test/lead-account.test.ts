import './helpers/i18n'
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { parseHandoff } from '../src/main/conversation/handoff'
import { readHandoffInstructions } from '../src/main/conversation/instructions'
import { sessionService, setSessionService } from '../src/main/transcript/sessions'
import { fixture, tick, waitFor } from './fakes'

test('같은 AI의 다른 계정으로 인계하고, 기본 계정으로 돌아갈 때 새 세션을 연다', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { codex } = f.adapters
    const extra = { id: 'codex-extra', provider: 'codex' as const, name: 'Codex 추가', home: path.join(f.dir, 'extra') }
    f.db.prepare('INSERT INTO accounts(id,provider,name,home,team_excluded) VALUES(?,?,?,?,1)').run(extra.id, extra.provider, extra.name, extra.home)
    const c = service.create(f.project.id, '대화', 'codex')
    service.send(c.id, '이전 내용')
    await waitFor(() => !!codex.sessions[0]?.sent.length)
    const original = codex.sessions[0].sessionId
    assert.throws(() => service.switchLead(c.id, 'codex', 'default', extra.id), /답변 중/)
    codex.sessions[0].emit({ t: 'done', text: '이전 답' })
    await waitFor(() => !service.snapshot(c.id).active)
    assert.throws(() => service.switchLead(c.id, 'claude', 'default', extra.id), /선택한 AI의 계정/)
    await service.switchLead(c.id, 'codex', 'default', extra.id, true)
    const snapshot = service.snapshot(c.id)
    assert.equal(snapshot.account?.id, extra.id)
    assert.equal(codex.opens[1].acc.home, extra.home)
    assert.equal(codex.opens[1].resumeId, undefined)
    const note = parseHandoff(readHandoffInstructions(f.dir, extra, snapshot.sessionId!))
    assert.equal(note?.previous[0].sessionId, original)
    assert.ok(snapshot.messages.some(message => message.text === '이전 답'))
    await service.switchLead(c.id, 'codex', 'default', undefined, true)
    assert.equal(service.snapshot(c.id).account?.id, c.leadAccountId)
    assert.equal(codex.opens[2].resumeId, undefined)
    assert.notEqual(service.snapshot(c.id).sessionId, original)
  } finally { await f.cleanup() }
})

test('switch_lead MCP의 계정 ID는 현재 턴이 끝난 뒤 같은 인계 경로에 전달된다', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { claude } = f.adapters
    f.db.prepare("INSERT INTO accounts(id,provider,name,home) VALUES('second','claude','두 번째 Claude',?)").run(path.join(f.dir, 'second'))
    const c = service.create(f.project.id, '대화', 'claude')
    service.send(c.id, '작업')
    await waitFor(() => !!claude.sessions[0]?.sent.length)
    await assert.rejects(service.orchestra.call(c.id, 'switch_lead', { provider: 'claude', account: c.leadAccountId }), /이미/)
    await service.orchestra.call(c.id, 'switch_lead', { provider: 'claude', account: 'second' })
    assert.equal(service.snapshot(c.id).account?.id, c.leadAccountId)
    claude.sessions[0].emit({ t: 'done', text: '완료' })
    await waitFor(() => service.snapshot(c.id).account?.id === 'second' && !service.snapshot(c.id).switching)
    assert.equal(claude.opens[1].acc.id, 'second')
  } finally { await f.cleanup() }
})

test('새 대화는 선택한 계정의 준비 세션만 이어서 쓴다', async () => {
  const f = fixture()
  try {
    const service = f.createService(), { codex } = f.adapters
    f.db.prepare("INSERT INTO accounts(id,provider,name,home) VALUES('second','codex','두 번째 Codex',?)").run(path.join(f.dir, 'second'))
    const first = service.prestart(f.project.id, 'codex')
    await waitFor(() => !!service.prestartInfo()?.ready)
    const second = service.prestart(f.project.id, 'codex', 'default', 'second')
    assert.notEqual(first.draftId, second.draftId)
    await waitFor(() => !!service.prestartInfo()?.ready && codex.sessions[0].closeCount === 1)
    const c = service.create(f.project.id, '대화', 'codex', 'default', second.draftId, 'second')
    assert.equal(c.leadAccountId, 'second')
    service.send(c.id, '첫 메시지')
    await waitFor(() => !!codex.sessions[1]?.sent.length)
    assert.equal(codex.opens.length, 2)
    assert.equal(codex.opens[1].acc.id, 'second')
    codex.sessions[1].emit({ t: 'done', text: '완료' })
    await waitFor(() => !service.snapshot(c.id).active)
  } finally { await f.cleanup() }
})

test('한도로 기록 없이 돌아온 리드: 다시 켜도 전환 줄은 제자리에 있고, 기록을 못 읽으면 알린 뒤 다시 읽는다', async () => {
  const f = fixture()
  let service = f.createService(), failed = ''
  // 공식과 같게: 말이 없는 세션은 목록에 없고 읽을 기록도 없다
  const official = () => {
    const base = sessionService(f.db), count = (provider: 'claude' | 'codex', id: string) => f.adapters[provider].records.get(id)?.length
    setSessionService(f.db, { ...base,
      listSessions: async (account, cwd, options) => (await base.listSessions(account, cwd, options))!.filter(s => count(account.provider, s.id)),
      readMessages: async (account, id, cwd) => id !== failed && count(account.provider, id) ? base.readMessages(account, id, cwd) : null })
  }
  official()
  const shown = (id: string) => service.snapshot(id).messages.map(m => m.kind === 'lead_change' ? '전환' : m.role === 'system' ? '' : m.text).filter(Boolean)
  try {
    const { id } = service.create(f.project.id, '대화', 'claude')
    const say = async (text: string, reply: string) => {
      const session = f.adapters.claude.sessions.at(-1), sent = session?.sent.length ?? 0
      service.send(service.currentId(id), text)
      await waitFor(() => (f.adapters.claude.sessions.at(-1)?.sent.length ?? 0) > (session ? sent : 0))
      f.adapters.claude.sessions.at(-1)!.emit({ t: 'done', text: reply })
      await waitFor(() => !service.snapshot(service.currentId(id)).active)
    }
    await say('질문1', '답1')
    const original = f.adapters.claude.sessions[0].sessionId
    await new Promise(resolve => setTimeout(resolve, 20))
    await service.switchLead(service.currentId(id), 'codex', 'default', undefined, true)
    await service.switchLead(service.currentId(id), 'claude', 'default', undefined, true)
    const current = service.currentId(id)
    assert.notEqual(current, original)
    await new Promise(resolve => setTimeout(resolve, 20))
    await say('질문2', '답2')
    await service.close(); f.reopenDatabase(); service = f.createService(); official()
    failed = current
    await service.list(f.project.id)
    const unread = await service.refreshForView(current, false)
    assert.ok(unread.messages.some(m => m.text.startsWith('대화 기록을 읽지 못했습니다')))
    failed = ''
    const read = await service.refreshForView(current, false)
    assert.ok(!read.messages.some(m => m.text.startsWith('대화 기록을 읽지 못했습니다')))
    await tick()
    const expected = ['질문1', '답1', '전환', '전환', '질문2', '답2']
    assert.deepEqual(shown(current), expected)
    failed = current
    await service.refreshHistory(current, current)
    assert.deepEqual(shown(current), expected)
    assert.ok(service.snapshot(current).messages.some(m => m.text.startsWith('대화 기록을 읽지 못했습니다')))
    failed = ''
    const recovered = await service.refreshForView(current, false)
    assert.ok(!recovered.messages.some(m => m.text.startsWith('대화 기록을 읽지 못했습니다')))
  } finally { await f.cleanup() }
})

for (const fail of [false, true]) test(`worker delivery waits for rewind (failure=${fail})`, async () => {
  const f = fixture()
  try {
    const service = f.createService(), { id } = service.create(f.project.id, 'rewind', 'claude')
    service.send(id, 'first')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const session = f.adapters.claude.sessions[0]
    session.emit({ t: 'done', text: 'ok' })
    await waitFor(() => !service.snapshot(id).active)
    const original = service.currentId(id)
    setSessionService(f.db, { ...sessionService(f.db), async forkBefore() {
      ;(service as any).workerMessage({ task: { id: 'task', conversation_id: original }, kind: 'task_result', text: 'result' })
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.equal(service.snapshot(original).active, false)
      assert.equal(session.sent.length, 1)
      if (fail) throw new Error('rewind failed')
      return 'fork'
    } })
    const rewind = service.rewind(id, 'message', 'conversation')
    if (fail) await assert.rejects(rewind, /rewind failed/)
    else assert.equal((await rewind).conversation?.id, 'fork')
    await waitFor(() => session.sent.length === 2)
    assert.match(session.sent[1], /result$/)
    if (!fail) assert.equal(service.snapshot('fork').active, false)
    session.emit({ t: 'done', text: 'ok' })
    await waitFor(() => !service.snapshot(original).active)
  } finally { await f.cleanup() }
})
