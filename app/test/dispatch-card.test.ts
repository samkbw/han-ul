import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DISPATCH_LABEL, dispatchView, progressReducer, type ProgressState } from '../src/renderer/src/progress'
import { claudeToolState } from '../src/renderer/src/claudeToolDisplay'
import type { Message } from '../src/shared/ipc-types'
import { fixture, waitFor } from './fakes'

const msg = (m: Partial<Message>): Message => ({ id: m.id ?? 'x', role: 'system', kind: null, text: '', accountId: null, provider: null, createdAt: 0, ...m })

test('dispatch notice uses the existing task card and result by task id', () => {
  let cards: ProgressState = progressReducer([], { t: 'begin', id: 't1', taskId: 't1', who: '리드가 Codex에게 맡겼습니다', title: '고치기', at: 0 })
  const notice = msg({ id: 'n', kind: 'task_dispatch', taskId: 't1', text: '팀에 맡김 · 고치기' })
  const result = msg({ id: 'r', role: 'worker', kind: 'task_result', taskId: 't1', text: '끝' })
  assert.equal(dispatchView(notice, cards, [notice])?.card?.status, 'running')
  cards = progressReducer(cards, { t: 'end', id: 't1', status: 'question', at: 5 })
  assert.equal(DISPATCH_LABEL[dispatchView(notice, cards, [notice])!.card!.status], '확인 필요')
  cards = progressReducer(cards, { t: 'end', id: 't1', status: 'done', at: 9 })
  const view = dispatchView(notice, cards, [notice, result])!
  assert.equal(view.card?.status, 'question') // end는 실행 중일 때만 바뀐다
  assert.equal(view.result?.text, '끝')
})

test('dispatch notice without task id or matching card stays a plain line', () => {
  assert.equal(dispatchView(msg({ kind: 'task_dispatch', text: '팀에 맡김 · a' }), [], []), undefined)
  assert.equal(dispatchView(msg({ kind: 'task_dispatch', taskId: 'z' }), [], []), undefined)
  assert.equal(DISPATCH_LABEL.error, '실패')
})

test('dispatch links the running task and retains its card when official history is reread', async () => {
  const f = fixture()
  try {
    for (const adapter of Object.values(f.adapters)) {
      adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 30 }], checkedAt: Date.now() })
    }
    const service = f.createService()
    const id = service.create(f.project.id, '총괄', 'claude').id
    service.send(id, '첫 질문')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const lead = f.adapters.claude.sessions[0]
    const { taskIds: [taskId] } = service.orchestra.dispatch(id, [{ title: '고치기', prompt: 'Write ok.', files: ['note.txt'], worker: 'codex' }])
    const messages = service.snapshot(id).messages
    const notice = messages.find(message => message.kind === 'task_dispatch')
    assert.equal(notice?.taskId, taskId)
    assert.equal(notice?.taskTitle, '고치기')
    const cards = progressReducer([], { t: 'begin', id: taskId, taskId, who: 'Codex', title: '고치기', at: 0 })
    assert.equal(dispatchView(notice!, cards, messages)?.card?.status, 'running')

    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '끝' })
    await waitFor(() => service.orchestra.status(id, taskId)[0]?.status === 'done')
    lead.emit({ t: 'done', text: '첫 답' })
    await waitFor(() => lead.sent.length === 2)
    lead.emit({ t: 'done', text: '확인' })
    await waitFor(() => !service.snapshot(id).active)
    await service.refreshHistory(id)

    const refreshed = service.snapshot(id).messages
    const refreshedNotice = refreshed.find(message => message.id === notice!.id)
    assert.ok(refreshedNotice)
    const result = dispatchView(refreshedNotice, [], refreshed)?.result
    assert.equal(result?.taskId, taskId)
    assert.match(result!.text, /끝/)
  } finally { await f.cleanup() }
})

test('Claude tool rows map status like the extension timeline dot', () => {
  assert.equal(claudeToolState('inProgress', true), 'progress')
  assert.equal(claudeToolState('inProgress', false), 'stopped')
  assert.equal(claudeToolState('failed', true), 'failure')
  assert.equal(claudeToolState('completed', false), 'success')
})
