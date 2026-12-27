import './helpers/i18n'
// 프로젝트 다루기 시험: 최근 목록 순서·빼기(폴더 그대로), 마지막 프로젝트, 여러 프로젝트 감지,
// 기본 모드 작업 폴더(기본값·바꾸기), 새 대화는 보낼 때 한 번만 만듦, 기본 모드 대화는 최근 목록에 안 보임
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { openDb } from '../src/main/store/db'
import { addProject, listProjects, removeProject, touchProject } from '../src/main/store/projects'
import { ensureHomeWorkspace, ensureWorkspace, lastLead, lastProject, saveLastLead, saveLastProject, setWorkspace, workspacePath } from '../src/main/store/workspace'
import { isMultiProject } from '../src/main/projects/detect'
import { lazyOnce, openRecent, pickLead, removeRecent } from '../src/renderer/src/uiLogic'
import { fixture, waitFor } from './fakes'

const root = path.resolve(__dirname, '..', '.tmp-test-projects', '한글 폴더')
before(async () => { await rm(path.dirname(root), { recursive: true, force: true }); mkdirSync(root, { recursive: true }) })
after(() => rm(path.dirname(root), { recursive: true, force: true }))
const noMkdir = () => undefined
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

test('최근 목록: 최근에 연 것이 맨 위, ✕는 목록에서만 빼고 폴더·대화는 그대로', async () => {
  const db = openDb(':memory:')
  const dirA = path.join(root, 'A'), dirB = path.join(root, 'B')
  mkdirSync(dirA, { recursive: true }); mkdirSync(dirB, { recursive: true }); writeFileSync(path.join(dirA, 'a.txt'), 'x')
  const a = addProject(db, 'A', dirA)
  await sleep(5)
  const b = addProject(db, 'B', dirB)
  assert.deepEqual(listProjects(db).map(p => p.id), [b.id, a.id])
  await sleep(5)
  touchProject(db, a.id)
  assert.deepEqual(listProjects(db).map(p => p.id), [a.id, b.id], '다시 연 것이 맨 위')
  removeProject(db, a.id)
  assert.deepEqual(listProjects(db).map(p => p.id), [b.id])
  assert.ok(existsSync(path.join(dirA, 'a.txt')), '폴더는 그대로')
  assert.equal(addProject(db, 'A', dirA).id, a.id, '다시 열면 같은 프로젝트(대화 이어 봄)')
  // 화면 쪽 목록도 같은 규칙
  const ui = openRecent([b, a], a)
  assert.deepEqual(ui.map(p => p.id), [a.id, b.id])
  assert.deepEqual(removeRecent(ui, a.id).map(p => p.id), [b.id])
  assert.equal(openRecent(ui, a).length, 2, '같은 것은 한 번만')
})

test('마지막 프로젝트: 고급 모드 시작 때 다시 연다, 목록에서 뺐으면 없음', () => {
  const db = openDb(':memory:')
  assert.equal(lastProject(db), null)
  const p = addProject(db, 'P', path.join(root, 'P'))
  saveLastProject(db, p.id)
  assert.equal(lastProject(db)?.id, p.id)
  removeProject(db, p.id)
  assert.equal(lastProject(db), null)
})

test('여러 프로젝트 감지: .git 없는 상위 폴더에 프로젝트 같은 하위 폴더가 둘 이상', () => {
  const top = path.join(root, '상위')
  for (const [name, marker] of [['앱', 'package.json'], ['도구', 'pyproject.toml'], ['문서', 'readme.txt']]) {
    mkdirSync(path.join(top, name), { recursive: true }); writeFileSync(path.join(top, name, marker), '')
  }
  assert.equal(isMultiProject(top), true)
  mkdirSync(path.join(top, '.git'))
  assert.equal(isMultiProject(top), false, '자신에게 .git이 있으면 한 프로젝트')
  const one = path.join(root, '하나')
  mkdirSync(path.join(one, 'x'), { recursive: true }); writeFileSync(path.join(one, 'x', 'CLAUDE.md'), '')
  assert.equal(isMultiProject(one), false, '하나뿐이면 안내 없음')
  const fake = { exists: (p: string) => /[\\/](a|b)[\\/](\.git|AGENTS\.md)$/.test(p), subdirs: () => ['a', 'b', 'c'] }
  assert.equal(isMultiProject('C:\\상위', fake), true, '.git·AGENTS.md도 표시로 본다')
})

test('기본 모드 작업 폴더: 홈 폴더를 기본으로 쓰고 설정값을 존중한다', () => {
  const db = openDb(':memory:')
  const home = root
  const made: string[] = []
  const w = ensureWorkspace(db, home, d => { made.push(d) })
  assert.equal(w.path, home)
  assert.deepEqual(made, [], '홈 폴더를 새로 만들지 않는다')
  assert.deepEqual(ensureHomeWorkspace(db, home), w, '기본값과 고급 모드 홈 작업공간은 같은 프로젝트')
  const other = path.join(root, '다른 작업')
  const changed = setWorkspace(db, other, home)
  assert.equal(workspacePath(db, home), other)
  assert.equal(changed.path, other)
  assert.ok(existsSync(other))
  assert.notEqual(changed.projectId, w.projectId)
  assert.deepEqual(ensureHomeWorkspace(db, home), w, '기본 모드 설정을 바꿔도 고급 모드에서는 홈 폴더')
  assert.throws(() => setWorkspace(db, '상대경로', home, noMkdir), /작업 폴더/)
})

test('프로젝트 없는 고급 모드: 홈에서 첫 대화를 보내고 같은 작업공간에서 목록을 읽는다', async () => {
  const f = fixture()
  try {
    const home = path.join(f.dir, 'home')
    mkdirSync(home)
    setWorkspace(f.db, f.project.path, home)
    const workspace = ensureHomeWorkspace(f.db, home)
    const service = f.createService()
    const draft = service.prestart(workspace.projectId, 'codex')
    const conversation = service.create(workspace.projectId, '홈 대화', 'codex', 'default', draft.draftId)
    service.send(conversation.id, 'hello')
    await waitFor(() => f.adapters.codex.sessions[0]?.sent.length === 1)
    assert.equal(f.adapters.codex.opens[0].cwd, home)
    assert.ok((await service.list(workspace.projectId)).some(c => c.id === service.currentId(conversation.id)))
    assert.deepEqual(listProjects(f.db).map(p => p.id), [f.project.id])
    f.adapters.codex.sessions[0].emit({ t: 'done', text: 'answer' })
    await waitFor(() => !service.snapshot(conversation.id).active)
  } finally { await f.cleanup() }
})

test('기본 모드 대화는 고급 모드 최근 목록에 안 보이고, 사용자가 그 폴더를 열면 보인다', () => {
  const db = openDb(':memory:')
  const w = ensureWorkspace(db, path.join(root, '문서2'), noMkdir)
  assert.deepEqual(listProjects(db), [], '숨은 작업 폴더')
  saveLastProject(db, w.projectId)
  assert.equal(lastProject(db), null, '숨은 것은 마지막 프로젝트로도 열지 않는다')
  const opened = addProject(db, '한울', w.path)
  assert.equal(opened.id, w.projectId)
  assert.deepEqual(listProjects(db).map(p => p.id), [w.projectId])
})

test('기본 모드 새 대화: 열기만 하면 만들지 않고, 처음 보낼 때 한 번만 만든다', async () => {
  let made = 0
  const create = lazyOnce(async () => ({ id: `c${++made}` }))
  assert.equal(made, 0, '열기만 해서는 대화가 생기지 않음')
  const [x, y] = await Promise.all([create(), create()])
  assert.equal(made, 1)
  assert.equal(x, y)
  let fail = true
  const flaky = lazyOnce(async () => { if (fail) { fail = false; throw new Error('잠깐 실패') } return 'ok' })
  await assert.rejects(flaky(), /잠깐 실패/)
  assert.equal(await flaky(), 'ok', '실패하면 다음에 다시 만든다')
})

test('기본 모드 총괄: 마지막에 쓴 AI·모델, 안 되면 쓸 수 있는 AI, 없으면 안내', () => {
  const db = openDb(':memory:')
  assert.equal(lastLead(db), null)
  saveLastLead(db, 'codex', 'gpt-x')
  assert.deepEqual(lastLead(db), { provider: 'codex', model: 'default' })
  const ok = (provider: 'claude' | 'codex') => ({ provider, installed: true, login: 'ok' as const })
  const out = (provider: 'claude' | 'codex') => ({ provider, installed: true, login: 'logged_out' as const })
  assert.deepEqual(pickLead([ok('claude'), ok('codex')], lastLead(db)), { provider: 'codex', model: 'default' })
  assert.deepEqual(pickLead([ok('claude'), out('codex')], lastLead(db)), { provider: 'claude', model: 'default' })
  assert.equal(pickLead([out('claude'), out('codex')], lastLead(db)), null)
})
