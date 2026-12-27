import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SubagentState } from '../src/main/adapters/types'
import { sessionService } from '../src/main/transcript/sessions'
import { fixture, waitFor } from './fakes'

test('Claude turn-end view refreshes reuse the official history, including after a usage limit error', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const adapter = f.adapters.claude
    const sessionId = 'existing-claude-session'
    adapter.records.set(sessionId, [{ type: 'user', uuid: 'previous', message: { content: '이전 질문' } }])
    const official = sessionService(f.db)
    const read = official.readMessages.bind(official)
    let reads = 0
    official.readMessages = (...args) => { reads++; return read(...args) }
    f.db.prepare('INSERT INTO accounts (id, provider, name, home) VALUES (?, ?, ?, ?)').run('claude', 'claude', 'Claude', f.dir)
    await service.list(f.project.id)

    const initial = await Promise.all([service.refreshForView(sessionId, true), service.refreshForView(sessionId, false)])
    assert.ok(initial.every(snapshot => snapshot.messages.some(message => message.id === 'previous')))
    assert.equal(reads, 1, '첫 공식 기록 읽기는 동시에 한 번만 실행한다')

    await service.send(sessionId, '한도에 걸리는 질문')
    await waitFor(() => !!adapter.sessions[0]?.sent.length)
    service.infoMessage(sessionId, service.snapshot(sessionId).account!.id, '상태 변경')
    assert.equal(f.notifications.at(-1)?.event.t, 'refresh')
    assert.equal((await service.refreshForView(sessionId, false)).active, true)
    assert.equal(reads, 1, 'refresh 알림은 턴 중에도 캐시를 사용한다')

    adapter.sessions[0].emit({ t: 'error', code: 'limit', message: '사용량 한도에 도달했습니다.' })
    await waitFor(() => f.notifications.at(-1)?.event.t === 'idle')
    assert.equal(reads, 2, '한도 오류 뒤 본체가 공식 기록을 한 번 갱신한다')
    const idle = await service.refreshForView(sessionId, false)
    assert.equal(idle.active, false)
    assert.ok(idle.messages.some(message => message.text === '한도에 걸리는 질문'))
    assert.ok(idle.messages.some(message => message.text === '사용량 한도에 도달했습니다.'))
    service.infoMessage(sessionId, idle.account!.id, '상태 갱신')
    await service.refreshForView(sessionId, false)
    assert.equal(reads, 2, 'idle과 이어지는 refresh는 공식 기록을 다시 읽지 않는다')

    await service.send(sessionId, '이어지는 질문')
    await waitFor(() => adapter.sessions[0].sent.length === 2)
    assert.equal(adapter.sessions[0].sessionId, sessionId)
    adapter.sessions[0].emit({ t: 'done', text: '이어지는 답변' })
    await waitFor(() => !service.snapshot(sessionId).active)
    const done = await service.refreshForView(sessionId, false)
    assert.ok(done.messages.some(message => message.text === '이어지는 답변'))
    assert.equal(reads, 3, '재개한 턴의 새 답변도 본체에서 한 번만 읽는다')

    adapter.records.get(sessionId)!.push({ type: 'user', uuid: 'external', message: { content: '외부 입력' } })
    adapter.revision++
    const reopened = await service.refreshForView(sessionId, true)
    assert.ok(reopened.messages.some(message => message.id === 'external'))
    assert.equal(reads, 4, '화면을 열거나 포커스할 때는 외부 변경을 확인한다')
  } finally {
    await f.cleanup()
  }
})

test('Codex late subagent results survive detaching the session without rereading cached history', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { id } = service.create(f.project.id, '서브에이전트', 'codex')
    const adapter = f.adapters.codex
    const states = new Map<string, SubagentState>([['child-1', 'started'], ['child-2', 'started']])
    let changed = () => {}
    const open = adapter.open.bind(adapter)
    adapter.open = async options => Object.assign(await open(options), {
      subagents: () => states, onSubagents: (handler: () => void) => { changed = handler }
    })
    const official = sessionService(f.db)
    const read = official.readMessages.bind(official)
    let reads = 0
    official.readMessages = (...args) => { reads++; return read(...args) }

    await service.send(id, '시작')
    await waitFor(() => !!adapter.sessions[0]?.sent.length)
    const lead = adapter.sessions[0]
    adapter.records.get(lead.sessionId)!.at(-1).items.push(
      { type: 'subAgentActivity', id: 'start', kind: 'started', agentThreadId: 'child-1' },
      { type: 'collabAgentToolCall', id: 'collab', status: 'completed', agentsStates: { 'child-1': { status: 'running' }, 'child-2': { status: 'running' } } }
    )
    lead.emit({ t: 'done', text: '리드 완료' })
    await waitFor(() => !service.snapshot(id).active)

    const status = async (row: string) => (await service.refreshForView(id, false)).messages.find(message => message.id === row)?.activity?.status
    const afterTurn = reads
    assert.equal(await status('start'), 'inProgress')
    assert.equal(await status('collab'), 'inProgress')
    states.set('child-1', 'completed'); changed()
    assert.equal(await status('start'), 'completed')
    assert.equal(await status('collab'), 'inProgress')
    await service.closeAccount(service.snapshot(id).account!.id)
    states.clear()
    assert.equal(await status('start'), 'completed')
    assert.equal(await status('collab'), 'interrupted')
    assert.equal(reads, afterTurn)
    await service.refreshHistory(id, lead.sessionId)
    assert.equal(await status('start'), 'completed')
    assert.equal(reads, afterTurn + 1)
  } finally {
    await f.cleanup()
  }
})
