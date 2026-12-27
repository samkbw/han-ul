import './helpers/i18n'
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { Accounts } from '../src/main/accounts'
import type { PermissionRequest } from '../src/main/adapters/types'
import { Orchestra, normalizePrompt, type TaskMessage } from '../src/main/orchestra'
import { PermissionQueue, irreversible } from '../src/main/permission'
import { fixture, tick, waitFor } from './fakes'
import { addProject } from '../src/main/store/projects'
import { mkdirSync } from 'node:fs'

const input = { title: '첫 작업', prompt: '파일을 고칩니다', files: ['note.txt'], worker: 'codex' }
function setup() {
  const f = fixture()
  for (const adapter of Object.values(f.adapters)) adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 20 }], checkedAt: Date.now() })
  const service = f.createService()
  const id = service.create(f.project.id, '안전 시험', 'claude').id
  const notices: { id: string; text: string }[] = [], results: TaskMessage[] = []
  const runtime = new Orchestra(f.db, f.dir, f.adapters, new Accounts(f.db, f.dir, f.adapters), f.permissions,
    message => {
      results.push(message)

    }, (id, text) => notices.push({ id, text }), async () => {})
  runtime.lookup = () => ({ cwd: f.cwd, projectId: f.project.id, leadId: service.snapshot(id).account!.id })
  return { ...f, service, id, runtime, notices, results }
}
const request = (overrides: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id: 'p', provider: 'codex', accountId: 'a', sessionId: 's', kind: 'command', tool: 'shell',
  detail: 'echo hello', raw: {}, canAlwaysAllow: true, ...overrides
})

test('rule 1: normalized prompts are rejected while running, including within one batch, and accepted after completion', async () => {
  const f = setup()
  try {
    assert.equal(normalizePrompt('  같은\n 요청  '), '같은 요청')
    assert.throws(() => f.runtime.dispatch(f.id, [input, { ...input, files: ['second.txt'] }]), /already running/)
    assert.equal(f.runtime.status(f.id).length, 0)
    f.runtime.dispatch(f.id, [{ ...input, prompt: '  같은\n 요청  ' }])
    assert.throws(() => f.runtime.dispatch(f.id, [{ ...input, prompt: '같은 요청', files: ['second.txt'] }]), /already running/)
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '완료' })
    await waitFor(() => f.results.length === 1)
    f.runtime.dispatch(f.id, [{ ...input, prompt: '같은 요청', files: ['second.txt'] }])
    await waitFor(() => !!f.adapters.codex.sessions[1]?.sent.length)
  } finally { await f.runtime.close(); await f.cleanup() }
})

test('rule 2a: absolute normalized Windows paths ignore case and refusals identify the owning task', async () => {
  const f = setup()
  try {
    f.runtime.dispatch(f.id, [input])
    assert.throws(() => f.runtime.dispatch(f.id, [{ ...input, prompt: '다른 요청', files: [path.join(f.cwd, 'sub', '..', 'NOTE.TXT')] }]), /첫 작업/)
    const other = f.service.create(f.project.id, '다른 대화', 'claude').id
    assert.throws(() => f.runtime.dispatch(other, [{ ...input, prompt: '다른 대화 요청', files: ['NOTE.TXT'] }]), /첫 작업/)
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
  } finally { await f.runtime.close(); await f.cleanup() }
})

test('rule 2b: undeclared changes go to the lead and overlaps with running and recent tasks warn in chat', async () => {
  const f = setup()
  try {
    mkdirSync(path.join(f.cwd, 'app', 'test', 'nested'), { recursive: true })
    const { taskIds: [firstId] } = f.runtime.dispatch(f.id, [
      { ...input, files: [...input.files, 'app/test'] },
      { ...input, title: '둘째 작업', prompt: '둘째 요청', files: ['second.txt'] }
    ])
    await waitFor(() => f.adapters.codex.sessions.length === 2 && f.adapters.codex.sessions.every(s => s.sent.length > 0))
    const [first, second] = f.adapters.codex.sessions
    first.emit({ t: 'file', path: 'note.txt', change: 'edit' })
    first.emit({ t: 'file', path: 'app/test/nested/inside.txt', change: 'create' })
    first.emit({ t: 'file', path: 'app/testing/sibling.txt', change: 'create' })
    first.emit({ t: 'file', path: 'SECOND.TXT', change: 'edit' })
    first.emit({ t: 'file', path: 'outside.txt', change: 'edit' })
    first.emit({ t: 'done', text: '완료' })
    await waitFor(() => f.results.length === 1)
    const undeclaredFiles = ['app/testing/sibling.txt', 'SECOND.TXT', 'outside.txt']
    assert.deepEqual(f.results[0].undeclaredFiles, undeclaredFiles)
    const waited = await f.runtime.wait(f.id, firstId)
    assert.equal(waited.result, '완료')
    assert.deepEqual(waited.undeclaredFiles, undeclaredFiles)
    const [status] = await f.runtime.call(f.id, 'task_status', { taskId: firstId }) as { undeclaredFiles?: string[] }[]
    assert.deepEqual(status.undeclaredFiles, undeclaredFiles)
    assert.ok(f.notices.some(n => /두 작업이 같은 파일을 고쳤습니다:.*SECOND.TXT.*둘째 작업/.test(n.text)))
    second.emit({ t: 'file', path: 'outside.txt', change: 'edit' })
    second.emit({ t: 'done', text: '완료' })
    await waitFor(() => f.results.length === 2)
    assert.ok(f.notices.some(n => /두 작업이 같은 파일을 고쳤습니다: outside.txt/.test(n.text)))
    assert.ok(f.notices.every(n => !/목록 밖 파일|선언 밖 변경 파일/.test(n.text)))
  } finally { await f.runtime.close(); await f.cleanup() }
})

test('rule 3: permission popup shows open and dirty files, refreshes when editor state changes, and ignores reads', async () => {
  const f = fixture(), shown: unknown[] = []
  const queue = new PermissionQueue(p => shown.push(p))
  try {
    queue.setEditorFiles([{ path: path.join(f.cwd, 'NOTE.TXT'), dirty: true }])
    const pending = queue.request(request({ kind: 'file', tool: 'fileChange', raw: { cwd: f.cwd, changes: { 'note.txt': { type: 'update' } } } }))
    assert.equal(queue.current()!.openFiles?.[0].dirty, true)
    queue.setEditorFiles([{ path: path.join(f.cwd, 'note.txt'), dirty: false }])
    assert.equal(queue.current()!.openFiles?.[0].dirty, false)
    assert.ok(shown.length >= 2)
    queue.answer('p', 'allow'); assert.equal(await pending, 'allow')
    const read = queue.request(request({ kind: 'file', tool: 'Read', raw: { cwd: f.cwd, input: { file_path: 'note.txt' } } }))
    assert.deepEqual(queue.current()!.openFiles, [])
    queue.answer('p', 'allow'); await read
    const command = queue.request(request({ detail: 'echo new > note.txt', raw: { cwd: f.cwd } }))
    assert.equal(queue.current()!.openFiles?.length, 1)
    queue.answer('p', 'allow'); await command
  } finally { queue.denyAll('test'); await f.cleanup() }
})

test('rule 4: restart marks unfinished tasks stopped, notifies each conversation once, and never opens a session', async () => {
  const f = fixture()
  const service = f.createService(), id = service.create(f.project.id, '재시작', 'claude').id
  try {
    for (const [task, status] of [['one', 'running'], ['two', 'question']]) {
      f.db.prepare('INSERT INTO tasks(id,conversation_id,title,files,status,started_at) VALUES(?,?,?,?,?,?)').run(task, id, task, '[]', status, 0)
    }
    const restarted = f.createService()
    restarted.orchestra.start()
    await tick()
    assert.ok(restarted.orchestra.status(id).every(t => t.status === 'stopped' && t.ended_at !== null))
    assert.equal(restarted.snapshot(id).messages.filter(m => /자동으로 다시 실행하지 않습니다/.test(m.text)).length, 1)
    assert.equal(f.adapters.claude.opens.length + f.adapters.codex.opens.length, 0)
    f.createService().orchestra.start()
    assert.equal(restarted.snapshot(id).messages.filter(m => /자동으로 다시 실행하지 않습니다/.test(m.text)).length, 1)
  } finally { await f.cleanup() }
})

test('rule 5: every destructive repeat asks again and cannot obtain session or permanent approval', async () => {
  const queue = new PermissionQueue(() => {})
  try {
    for (const detail of ['rm file', 'del file', 'Remove-Item file', 'git reset --hard', 'git push origin main --force', 'echo new > file']) {
      for (const id of ['first', 'repeat']) {
        const pending = queue.request(request({ id, detail }))
        assert.equal(queue.current()!.id, id)
        assert.equal(queue.current()!.canAlwaysAllow, false)
        assert.throws(() => queue.answer(id, 'always'), /항상 허용/)
        queue.answer(id, 'allow'); assert.equal(await pending, 'allow')
      }
    }
    assert.equal(irreversible(request({ kind: 'file', tool: 'fileChange', raw: { changes: { 'x': { type: 'delete' } } } })), true)
    assert.equal(irreversible(request({ kind: 'file', tool: 'Write', fileAction: 'edit' })), true)
    const ordinary = queue.request(request())
    assert.equal(queue.current()!.canAlwaysAllow, true)
    queue.answer('p', 'allow'); await ordinary
  } finally { queue.denyAll('test') }
})

test('rule 6: a simultaneous turn or worker in the same project warns but does not block; another project does not warn', async () => {
  const f = setup()
  try {
    const second = f.service.create(f.project.id, '둘째 대화', 'claude').id
    f.service.send(f.id, '첫 요청')
    f.service.send(second, '둘째 요청')
    assert.ok(f.service.snapshot(second).active)
    assert.ok(f.service.snapshot(second).messages.some(m => m.role === 'system' && /같은 프로젝트/.test(m.text)))
    await waitFor(() => f.adapters.claude.sessions.length === 2 && f.adapters.claude.sessions.every(s => s.sent.length > 0))
    f.adapters.claude.sessions.forEach(s => s.emit({ t: 'done', text: '완료' }))
    await waitFor(() => !f.service.snapshot(f.id).active && !f.service.snapshot(second).active)
    f.runtime.dispatch(f.id, [input])
    f.service.send(second, '워커와 동시 실행')
    assert.equal(f.service.snapshot(second).messages.filter(m => m.role === 'system' && /같은 프로젝트/.test(m.text)).length, 2)
    const differentPath = path.join(f.dir, '다른 프로젝트')
    mkdirSync(differentPath)
    const differentProject = addProject(f.db, '다른 프로젝트', differentPath)
    const different = f.service.create(differentProject.id, '별도 대화', 'claude').id
    f.service.send(different, '별도 작업')
    assert.ok(f.service.snapshot(different).active)
    assert.equal(f.service.snapshot(different).messages.some(m => /같은 프로젝트/.test(m.text)), false)
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
  } finally { await f.runtime.close(); await f.cleanup() }
})
