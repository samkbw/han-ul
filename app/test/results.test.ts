import './helpers/i18n'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { FileChanges } from '../src/main/results/changes'
import { ResultFiles, type ResultDeps } from '../src/main/results'
import type { ResultFile } from '../src/shared/ipc-types'
import { fixture, waitFor } from './fakes'

function setup() {
  const f = fixture()
  for (const adapter of Object.values(f.adapters)) adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 30 }], checkedAt: Date.now() })
  const service = f.createService()
  const id = service.create(f.project.id, '총괄', 'claude').id
  return { ...f, service, id }
}
const idle = (f: ReturnType<typeof setup>) => waitFor(() => !f.service.snapshot(f.id).active)

test('FileChanges dedupes per file and merges labels; paths inside the project are relative', () => {
  const cwd = path.resolve('/proj')
  const c = new FileChanges(cwd)
  c.add(path.join(cwd, 'a.txt'), 'create'); c.add('a.txt', 'edit')
  c.add(path.join(cwd, 'sub', 'b.txt'), 'edit'); c.add(path.join(cwd, 'sub', 'b.txt'), 'edit')
  c.add('gone.txt', 'create'); c.add('gone.txt', 'delete')
  c.add('del.txt', 'delete'); c.add('del.txt', 'create')
  c.add('rm.txt', 'edit'); c.add('rm.txt', 'delete')
  const outside = path.resolve('/other/o.txt'); c.add(outside, 'create')
  assert.deepEqual(c.list(), [{ path: 'a.txt', change: 'create' }, { path: 'sub/b.txt', change: 'edit' }, { path: 'del.txt', change: 'edit' },
    { path: 'rm.txt', change: 'delete' }, { path: outside.split(path.sep).join('/'), change: 'create' }])
})

test('lead file changes are read from the transcript and message storage stays empty', async () => {
  const f = setup()
  try {
    f.service.send(f.id, '질문')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '글로만 답' })
    await idle(f)
    assert.equal(f.service.snapshot(f.id).messages.at(-1)!.files, undefined)
    assert.equal(f.db.prepare("SELECT 1 FROM sqlite_master WHERE name='messages'").get(), undefined)

    f.service.send(f.id, '파일 만들어')
    await waitFor(() => f.adapters.claude.sessions[0].sent.length === 2)
    const s = f.adapters.claude.sessions[0]
    s.emit({ t: 'file', path: path.join(f.cwd, 'a.txt'), change: 'create' })
    s.emit({ t: 'file', path: 'a.txt', change: 'edit' })
    s.emit({ t: 'file', path: path.join(f.cwd, 'b.txt'), change: 'edit' })
    s.emit({ t: 'done', text: '만들었습니다' })
    await idle(f)
    assert.deepEqual(f.service.snapshot(f.id).messages.at(-1)!.files, [{ path: 'a.txt', change: 'create' }, { path: 'b.txt', change: 'edit' }])
    f.service.send(f.id, '다시')
    await waitFor(() => f.adapters.claude.sessions[0].sent.length === 3)
    s.emit({ t: 'done', text: '글로만' })
    await idle(f)
    assert.equal(f.service.snapshot(f.id).messages.at(-1)!.files, undefined, '다음 턴에는 이전 파일이 따라오지 않는다')
  } finally { await f.cleanup() }
})

test('a worker task result carries the files that worker changed', async () => {
  const f = setup()
  try {
    f.service.send(f.id, '첫 질문')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    f.service.orchestra.dispatch(f.id, [{ title: '기록', prompt: 'Write ok.', files: ['note.txt'], worker: 'codex' }])
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const worker = f.adapters.codex.sessions[0]
    worker.emit({ t: 'file', path: path.join(f.cwd, 'note.txt'), change: 'create' })
    worker.emit({ t: 'file', path: path.join(f.cwd, 'note.txt'), change: 'edit' })
    worker.emit({ t: 'done', text: '완료' })
    await waitFor(() => f.service.orchestra.status(f.id)[0]?.status === 'done')
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '첫 답' })
    await waitFor(() => f.adapters.claude.sessions[0].sent.length === 2)
    // 결과는 리드에게 전해지고 AI가 돌려준 뒤에만 보이며, 워커가 바꾼 파일은 taskId로 붙는다
    await waitFor(() => f.service.snapshot(f.id).messages.some(m => m.kind === 'task_result'))
    assert.deepEqual(f.service.snapshot(f.id).messages.find(m => m.kind === 'task_result')!.files, [{ path: 'note.txt', change: 'create' }])
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '확인' })
    await idle(f)
  } finally { await f.cleanup() }
})

test('open, save as and show in folder use the injected shell/dialog; unlisted, deleted and missing files are refused in plain Korean', async () => {
  const f = setup()
  try {
    writeFileSync(path.join(f.cwd, 'a.txt'), '내용')
    const calls: string[] = []
    let saveTo: string | null = path.join(f.dir, 'copy.txt')
    const deps: ResultDeps = { openPath: async file => { calls.push(`open ${file}`); return '' }, showItem: file => { calls.push(`show ${file}`) },
      saveDialog: async name => { calls.push(`dialog ${name}`); return saveTo }, copyFile }
    const shown: ResultFile[] = [{ path: 'a.txt', change: 'create' }, { path: 'missing.txt', change: 'edit' }, { path: 'del.txt', change: 'delete' }]
    const listed = (id: string) => id === f.id ? shown : []
    const results = new ResultFiles(() => (f.db.prepare('SELECT path FROM projects WHERE id=?').get(f.project.id) as { path: string }).path, deps, listed)
    await results.open(f.id, 'a.txt')
    await results.show(f.id, 'a.txt')
    assert.equal(await results.saveAs(f.id, 'a.txt'), true)
    assert.equal(readFileSync(saveTo!, 'utf8'), '내용')
    saveTo = null
    assert.equal(await results.saveAs(f.id, 'a.txt'), false)
    assert.deepEqual(calls, [`open ${path.join(f.cwd, 'a.txt')}`, `show ${path.join(f.cwd, 'a.txt')}`, `dialog ${path.join(f.cwd, 'a.txt')}`, `dialog ${path.join(f.cwd, 'a.txt')}`])
    const before = calls.length
    await assert.rejects(results.open(f.id, 'missing.txt'), /파일을 찾을 수 없습니다/)
    await assert.rejects(results.show(f.id, 'missing.txt'), /파일을 찾을 수 없습니다/)
    await assert.rejects(results.saveAs(f.id, 'missing.txt'), /파일을 찾을 수 없습니다/)
    await assert.rejects(results.open(f.id, 'del.txt'), /결과 파일이 아닙니다/)
    await assert.rejects(results.open(f.id, '../x.txt'), /결과 파일이 아닙니다/)
    assert.equal(calls.length, before)
    const failing = new ResultFiles(() => (f.db.prepare('SELECT path FROM projects WHERE id=?').get(f.project.id) as { path: string }).path, { ...deps, openPath: async () => '연결된 앱이 없습니다' }, listed)
    await assert.rejects(failing.open(f.id, 'a.txt'), /파일을 열지 못했습니다/)
    assert.ok(existsSync(path.join(f.cwd, 'a.txt')))
  } finally { await f.cleanup() }
})


test('save as keeps the extension in the project folder and falls back to the file folder', async () => {
  const f = setup()
  try {
    const outside = path.join(f.dir, 'hello.txt')
    writeFileSync(outside, 'hello')
    const defaults: string[] = []
    const results = new ResultFiles(() => (f.db.prepare('SELECT path FROM projects WHERE id=?').get(f.project.id) as { path: string }).path, { openPath: async () => '', showItem: () => {}, copyFile,
      saveDialog: async file => { defaults.push(file); return null } }, () => [{ path: outside, change: 'create' }])
    await results.saveAs(f.id, outside)
    assert.equal(defaults[0], path.join(f.cwd, 'hello.txt'))
    f.db.prepare('UPDATE projects SET path=? WHERE id=?').run(path.join(f.dir, 'missing-project'), f.project.id)
    await results.saveAs(f.id, outside)
    assert.equal(defaults[1], outside)
  } finally { await f.cleanup() }
})
