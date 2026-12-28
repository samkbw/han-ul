import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, postMcp, tick, waitFor } from './fakes'

test('a teammate assigned at 89% can resume after the 5-hour or weekly window reaches 90%', async () => {
  const f = fixture()
  try {
    let primary = 89, weekly = 10
    f.adapters.claude.readUsage = async () => ({ windows: [{ label: 'primary', percent: 95 }], checkedAt: Date.now() })
    f.adapters.codex.readUsage = async () => ({
      windows: [{ label: 'primary', percent: primary }, { label: 'secondary', percent: weekly }], checkedAt: Date.now()
    })
    const service = f.createService()
    const { orchestra } = service
    const { id } = service.create(f.project.id, '리드', 'claude')
    const desktopNotices: string[] = []
    orchestra.onUsageSolo = conversationId => { desktopNotices.push(conversationId) }
    const task = { title: '기록', prompt: '기록을 수정하세요.', files: ['note.txt'], worker: 'codex' }
    const { taskIds: [taskId] } = await orchestra.call(id, 'dispatch_tasks', { tasks: [task] }) as { taskIds: string[] }
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const worker = f.adapters.codex.sessions[0]
    const question = '어느 줄을 수정할까요?'
    const response = await postMcp(f.adapters.codex.opens[0].mcpServers![0], {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_lead', arguments: { question } }
    })
    assert.equal(response.status, 200)
    assert.match(await response.text(), /End this turn/)
    await tick()
    assert.equal(worker.cancelCount, 0)
    assert.equal(orchestra.status(id, taskId)[0].status, 'running')
    assert.equal(f.adapters.claude.sessions.length, 0)

    worker.emit({ t: 'done', text: '답변을 기다리겠습니다.' })
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    assert.equal(orchestra.status(id, taskId)[0].status, 'question')
    const lead = f.adapters.claude.sessions[0]
    assert.ok(lead.sent[0].includes(question))
    assert.ok(service.snapshot(id).messages.some(message => message.kind === 'task_question' && message.text === question))

    const answer = '두 번째 줄을 수정하세요.'
    primary = 90
    await assert.rejects(orchestra.call(id, 'dispatch_tasks', { tasks: [task] }), /Waiting for the user/)
    assert.equal((await orchestra.teamMode(id)).phase, 'waiting')
    const conversationId = service.currentId(id)
    assert.deepEqual(desktopNotices, [conversationId])
    assert.equal(service.snapshot(id).messages.filter(message => message.text.includes('리드와 모든 팀원의 사용량이 90% 이상')).length, 1)
    const continuation = await postMcp(f.adapters.claude.opens[0].mcpServers![0], {
      jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'continue_task', arguments: { taskId, prompt: answer } }
    })
    assert.equal(continuation.status, 200)
    await waitFor(() => worker.sent.length === 2)
    assert.ok(worker.sent[1].includes(answer))
    assert.equal(f.adapters.codex.opens.length, 1)
    worker.emit({ t: 'done', text: '수정 완료' })
    await waitFor(() => orchestra.status(id, taskId)[0].status === 'done')
    primary = 89
    await orchestra.call(id, 'get_usage', {})
    assert.equal((await orchestra.teamMode(id)).solo, false)
    weekly = 90
    await assert.rejects(orchestra.call(id, 'dispatch_tasks', { tasks: [task] }), /Waiting for the user/)
    assert.deepEqual(desktopNotices, [conversationId, conversationId])
    await orchestra.call(id, 'continue_task', { taskId, prompt: '마지막으로 확인해 주세요.' })
    await waitFor(() => worker.sent.length === 3)
    worker.emit({ t: 'done', text: '확인 완료' })
    await waitFor(() => orchestra.status(id, taskId)[0].status === 'done')
    await orchestra.call(id, 'keep_team', {})
    assert.equal((await orchestra.teamMode(id)).solo, false)
    const override = { ...task, title: '후속 배정', prompt: '별도 작업으로 마지막 상태를 확인하세요.' }
    const { taskIds: [overrideId] } = await orchestra.call(id, 'dispatch_tasks', { tasks: [override] }) as { taskIds: string[] }
    await waitFor(() => !!f.adapters.codex.sessions[1]?.sent.length)
    f.adapters.codex.sessions[1].emit({ t: 'done', text: '후속 확인 완료' })
    await waitFor(() => orchestra.status(id, overrideId)[0].status === 'done')
    weekly = 99
    await assert.rejects(orchestra.call(id, 'dispatch_tasks', { tasks: [task] }), /Waiting for the user/)
    assert.deepEqual(desktopNotices, [conversationId, conversationId, conversationId])
    assert.equal(worker.cancelCount, 0)
    assert.equal(f.notifications.some(({ event }) => event.t === 'error'), false)
  } finally { await f.cleanup() }
})
