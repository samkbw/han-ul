import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { saveSetting } from '../src/main/store/settings'
import { rekeyWorkerTabs, workerTabs } from '../src/main/store/workerTabs'
import type { WorkerTabAction } from '../src/shared/ipc-types'
import { fixture, postMcp, waitFor } from './fakes'

test('worker tabs replace a single preview and close it on returning to the lead', async () => {
  const f = fixture()
  try {
    const tasks = new Set(['a', 'b', 'c', 'd'])
    const tabs = (action?: WorkerTabAction) => workerTabs(f.db, 'lead', tasks, action)

    assert.deepEqual(tabs({ type: 'open', taskId: 'a' }), { open: ['a'], selected: 'a', preview: 'a' })
    assert.deepEqual(tabs({ type: 'open', taskId: 'b' }), { open: ['b'], selected: 'b', preview: 'b' })
    assert.deepEqual(tabs({ type: 'pin', taskId: 'b' }), { open: ['b'], selected: 'b', preview: null })
    assert.deepEqual(tabs({ type: 'open', taskId: 'c' }), { open: ['b', 'c'], selected: 'c', preview: 'c' })
    assert.deepEqual(tabs({ type: 'open', taskId: 'b' }), { open: ['b', 'c'], selected: 'b', preview: 'c' })
    assert.deepEqual(tabs({ type: 'lead' }), { open: ['b'], selected: null, preview: null })
    assert.deepEqual(tabs({ type: 'pin', taskId: 'a' }), { open: ['b'], selected: null, preview: null })
    assert.deepEqual(tabs({ type: 'open', taskId: 'd' }), { open: ['b', 'd'], selected: 'd', preview: 'd' })
    assert.deepEqual(tabs({ type: 'lead' }), { open: ['b'], selected: null, preview: null })
    assert.deepEqual(tabs(), { open: ['b'], selected: null, preview: null })
    assert.deepEqual(tabs({ type: 'open', taskId: 'd' }), { open: ['b', 'd'], selected: 'd', preview: 'd' })
    assert.deepEqual(tabs({ type: 'unpin', taskId: 'b' }), { open: ['b'], selected: 'b', preview: 'b' })
    assert.deepEqual(tabs({ type: 'unpin', taskId: 'd' }), { open: ['b'], selected: 'b', preview: 'b' })
    assert.deepEqual(tabs({ type: 'close', taskId: 'b' }), { open: [], selected: null, preview: null })
  } finally { await f.cleanup() }
})

test('worker tabs restore only pinned tabs and keep a pinned selection', async () => {
  const f = fixture()
  try {
    const tasks = new Set(['pinned', 'preview'])
    for (const id of ['selected-preview', 'selected-pin']) {
      workerTabs(f.db, id, tasks, { type: 'open', taskId: 'pinned' })
      workerTabs(f.db, id, tasks, { type: 'pin', taskId: 'pinned' })
      workerTabs(f.db, id, tasks, { type: 'open', taskId: 'preview' })
    }
    workerTabs(f.db, 'selected-pin', tasks, { type: 'open', taskId: 'pinned' })
    rekeyWorkerTabs(f.db, 'selected-preview', 'moved')
    assert.deepEqual(workerTabs(f.db, 'moved', tasks), { open: ['pinned', 'preview'], selected: 'preview', preview: 'preview' })
    assert.deepEqual(workerTabs(f.db, 'selected-preview', tasks), { open: [], selected: null, preview: null })
    saveSetting(f.db, 'worker.tabs:legacy-preview', JSON.stringify({ open: ['pinned', 'preview'], selected: 'preview', preview: 'preview' }))

    f.reopenDatabase()

    assert.deepEqual(workerTabs(f.db, 'moved', tasks), { open: ['pinned'], selected: null, preview: null })
    assert.deepEqual(workerTabs(f.db, 'selected-pin', tasks), { open: ['pinned'], selected: 'pinned', preview: null })
    assert.deepEqual(workerTabs(f.db, 'legacy-preview', tasks), { open: ['pinned'], selected: null, preview: null })
  } finally { await f.cleanup() }
})

test('a worker question leaves preview and closed tabs as they are', async () => {
  const f = fixture()
  try {
    for (const adapter of Object.values(f.adapters)) {
      adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 30 }], checkedAt: Date.now() })
    }
    const service = f.createService()
    const { orchestra } = service
    const { id } = service.create(f.project.id, '리드', 'claude')
    const { taskIds: [closed, preview] } = orchestra.dispatch(id, [
      { title: '닫힌 작업', prompt: '닫힌 작업을 검토한다.', files: ['closed.txt'], worker: 'claude' },
      { title: '미리보기 작업', prompt: '미리보기 작업을 검토한다.', files: ['preview.txt'], worker: 'codex' }
    ])
    orchestra.workerView(id, { type: 'open', taskId: preview })
    for (const [provider, taskId] of [['claude', closed], ['codex', preview]] as const) {
      const adapter = f.adapters[provider]
      await waitFor(() => adapter.sessions.some(session => session.sent.length > 0))
      const response = await postMcp(adapter.opens.find(options => options.role === 'worker')!.mcpServers![0], {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_lead', arguments: { question: '확인해 주세요.' } }
      })
      assert.equal(response.status, 200)
      adapter.sessions.find(session => session.sent.length > 0)!.emit({ t: 'done', text: '' })
      await waitFor(() => orchestra.status(id, taskId)[0].status === 'question')
      assert.deepEqual(orchestra.workerView(id).tabs, { open: [preview], selected: preview, preview })
    }
  } finally { await f.cleanup() }
})

test('worker tabs from the old format are all pinned', async () => {
  const f = fixture()
  try {
    saveSetting(f.db, 'worker.tabs:lead', JSON.stringify({ open: ['a', 'b'], selected: 'a' }))
    const tasks = new Set(['a', 'b', 'c'])

    assert.deepEqual(workerTabs(f.db, 'lead', tasks), { open: ['a', 'b'], selected: 'a', preview: null })
    assert.deepEqual(workerTabs(f.db, 'lead', tasks, { type: 'open', taskId: 'c' }), { open: ['a', 'b', 'c'], selected: 'c', preview: 'c' })
  } finally { await f.cleanup() }
})

for (const provider of ['claude', 'codex'] as const) {
  test(`worker view reads ${provider} official history and restores tabs per conversation`, async () => {
    const f = fixture()
    try {
      for (const adapter of Object.values(f.adapters)) {
        adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 30 }], checkedAt: Date.now() })
      }
      const service = f.createService()
      const id = service.create(f.project.id, '리드', 'claude').id
      const other = service.create(f.project.id, '다른 대화', 'claude').id
      const orchestra = service.orchestra
      const { taskIds: [taskId] } = orchestra.dispatch(id, [{ title: '메모 수정', prompt: '내용을 검토한다.', files: ['note.txt'], worker: provider, model: 'account-model' }])
      const action = { type: 'open', taskId } as const
      assert.deepEqual(orchestra.workerView(id, action).tabs, { open: [taskId], selected: taskId, preview: taskId })
      assert.deepEqual(orchestra.workerView(id, action).tabs.open, [taskId])
      assert.throws(() => orchestra.workerView(other, action), /작업을 찾을 수 없습니다/)
      await assert.rejects(orchestra.workerHistory(other, taskId), /작업을 찾을 수 없습니다/)
      assert.equal((await orchestra.workerHistory(id, taskId)).messages, null)

      await waitFor(() => f.adapters[provider].sessions.some(session => session.sent.length > 0))
      const worker = f.adapters[provider].sessions.find(session => session.sent.length > 0)!
      const running = orchestra.workerView(id).tasks[0]
      assert.equal(running.provider, provider)
      assert.equal(running.model, 'account-model')
      assert.equal(running.status, 'running')
      const history = await orchestra.workerHistory(id, taskId)
      assert.deepEqual(history.files, ['note.txt'])
      assert.match(history.messages?.[0].text ?? '', /내용을 검토한다/)

      const accountId = orchestra.status(id, taskId)[0].worker_account_id
      assert.ok(accountId)
      const request = { sessionId: worker.sessionId, accountId, provider, kind: 'command', tool: 'Bash', detail: 'status', raw: {} } as const
      orchestra.workerView(id, { type: 'close', taskId })
      const closedPermission = worker.handler({ ...request, id: 'closed-permission' })
      assert.deepEqual(orchestra.workerView(id).tabs, { open: [], selected: null, preview: null })
      f.permissions.answer('closed-permission', 'deny')
      assert.equal(await closedPermission, 'deny')

      orchestra.workerView(id, action)
      const mcpPermission = worker.handler({ ...request, id: 'mcp-permission', kind: 'mcp', tool: 'external_orchestra' })
      assert.equal(f.permissions.current()?.id, 'mcp-permission')
      f.permissions.answer('mcp-permission', 'deny')
      assert.equal(await mcpPermission, 'deny')
      assert.deepEqual(orchestra.workerView(id).tabs, { open: [taskId], selected: taskId, preview: taskId })
      const permission = worker.handler({ ...request, id: 'worker-permission' })
      assert.equal(orchestra.workerView(id).tasks[0].waitingPermission, true)
      assert.deepEqual(orchestra.workerView(id).tabs, { open: [taskId], selected: taskId, preview: taskId })
      f.permissions.answer('worker-permission', 'deny')
      assert.equal(await permission, 'deny')
      assert.equal(orchestra.workerView(id).tasks[0].waitingPermission, false)

      worker.emit({ t: 'done', text: '검토 완료' })
      await waitFor(() => orchestra.workerView(id).tasks[0].status === 'done')
      const completed = await orchestra.workerHistory(id, taskId)
      assert.ok(completed.messages?.some(message => message.role === 'lead' && message.text === '검토 완료'))
      assert.equal(completed.result?.text, '검토 완료')

      assert.deepEqual(orchestra.workerView(id, { type: 'pin', taskId }).tabs, { open: [taskId], selected: taskId, preview: null })
      const newId = `moved-${id}`
      orchestra.rekey(id, newId)
      assert.deepEqual(orchestra.workerView(newId).tabs, { open: [taskId], selected: taskId, preview: null })
      assert.deepEqual(orchestra.workerView(other).tabs, { open: [], selected: null, preview: null })
      await service.close()
      f.reopenDatabase()
      const restored = f.createService().orchestra
      assert.deepEqual(restored.workerView(newId).tabs, { open: [taskId], selected: taskId, preview: null })
      const reopened = await restored.workerHistory(newId, taskId)
      assert.ok(reopened.messages?.some(message => message.text === '검토 완료'))
      f.db.prepare('UPDATE sessions SET cleaned_at=? WHERE id=?').run(Date.now(), restored.status(newId, taskId)[0].session_id)
      assert.equal((await restored.workerHistory(newId, taskId)).messages, null)
      assert.deepEqual(restored.workerView(newId, { type: 'lead' }).tabs, { open: [taskId], selected: null, preview: null })
      assert.deepEqual(restored.workerView(newId, { type: 'close', taskId }).tabs, { open: [], selected: null, preview: null })
    } finally { await f.cleanup() }
  })
}
