import './helpers/i18n'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { gitFileDiff, gitOperate, gitRepoStatus, gitRepositories, invalidateGitRepositories } from '../src/main/fs/gitOps'
import { log } from '../src/main/log'
import { stopWatch, watchProject } from '../src/main/projects/watcher'
import type { FsChangeEvent } from '../src/shared/ipc-types'
import { repoLineCounts, worktreeDiffSummary } from '../src/main/projects/worktreeSummary'

function temp(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-git-ops-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function init(dir: string): void {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  configure(dir)
}

function configure(dir: string): void {
  for (const [key, value] of [['user.name', 'Hanul Test'], ['user.email', 'test@example.test'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) {
    git(dir, 'config', key, value)
  }
}

function seed(dir: string, file: string, content: string): void {
  writeFileSync(path.join(dir, file), content)
  git(dir, 'add', '--', file)
  git(dir, 'commit', '-qm', file)
}

test('작업 끝 목록은 하위 저장소의 HEAD와 작업 파일을 비교해 A/M/D와 줄 수를 읽는다', async t => {
  const project = temp(t)
  const repo = path.join(project, '하위 저장소')
  init(repo)
  seed(repo, '변경.md', 'one\ntwo\nthree\n')
  seed(repo, '삭제.md', 'one\ntwo')
  writeFileSync(path.join(repo, '변경.md'), 'one\nnew\nthree\nextra\n')
  unlinkSync(path.join(repo, '삭제.md'))
  writeFileSync(path.join(repo, '-[새 파일].txt'), 'one\ntwo')
  writeFileSync(path.join(repo, 'image.png'), Buffer.from([0, 1, 2]))
  writeFileSync(path.join(repo, 'staged.txt'), 'first\n')
  git(repo, 'add', '--', 'staged.txt')
  writeFileSync(path.join(repo, 'staged.txt'), 'first\nsecond\n')
  const files = ['변경.md', '삭제.md', '-[새 파일].txt', 'image.png', 'staged.txt', 'missing.txt'].map(file => `하위 저장소/${file}`)
  assert.deepEqual(await worktreeDiffSummary(project, [...files, files[0], '../outside.txt']), [
    { path: files[0], status: 'M', added: 2, deleted: 1 },
    { path: files[1], status: 'D', added: 0, deleted: 2 },
    { path: files[2], status: 'A', added: 2, deleted: 0 },
    { path: files[3], status: 'A' },
    { path: files[4], status: 'A', added: 2, deleted: 0 }
  ])
})

test('첫 커밋 전에도 스테이징 후 수정한 파일과 빈 파일의 줄 수를 읽는다', async t => {
  const repo = temp(t)
  init(repo)
  writeFileSync(path.join(repo, 'new.txt'), 'first line')
  git(repo, 'add', '--', 'new.txt')
  writeFileSync(path.join(repo, 'new.txt'), 'first line\nsecond line')
  writeFileSync(path.join(repo, 'empty.txt'), '')
  assert.deepEqual(await worktreeDiffSummary(repo, ['new.txt', 'empty.txt']), [
    { path: 'new.txt', status: 'A', added: 2, deleted: 0 },
    { path: 'empty.txt', status: 'A', added: 0, deleted: 0 }
  ])
})

const rejectConfirmation = {
  confirm: async () => false,
  trash: async () => assert.fail('confirmation required')
}

test('VS Code 기본 깊이 1에서 숨김·빌드·gitignore 폴더를 찾고 node_modules와 외부 저장소는 제외한다', async t => {
  const project = temp(t)
  const outside = temp(t)
  init(path.join(project, 'repo one'))
  init(path.join(project, 'folder', '한글'))
  init(path.join(project, 'node_modules'))
  init(path.join(project, '.hidden'))
  init(path.join(project, 'build'))
  init(path.join(project, 'a', 'b', 'c', 'd', 'too-deep'))
  init(outside)
  symlinkSync(outside, path.join(project, 'link'), 'junction')
  assert.deepEqual(new Set(await gitRepositories(project)), new Set(['repo one', '.hidden', 'build']))
  await assert.rejects(gitRepoStatus(project, 'link'), /프로젝트 폴더 밖/)
  await assert.rejects(gitRepoStatus(project, '../outside'), /상대 경로/)
  await assert.rejects(gitFileDiff(project, { repo: 'repo one', path: '../file.txt', staged: false }), /상대 경로/)
  init(project)
  writeFileSync(path.join(project, '.gitignore'), 'build/\n.hidden/\n')
  assert.deepEqual(new Set(await gitRepositories(project, true)), new Set(['.', 'repo one', '.hidden', 'build']))
  assert.deepEqual((await gitRepoStatus(project, '.')).branch, { name: 'main', unborn: true })
})

test('저장소 검색은 동시 호출에서 공유하고 캐시 적중과 단계별 시간을 기록한다', async t => {
  const project = temp(t)
  const nested = path.join(project, 'nested')
  init(nested)
  const messages: string[] = []
  t.mock.method(log, 'info', (_module: string, message: string) => messages.push(message))
  const pending = gitRepositories(project)
  assert.equal(gitRepositories(project), pending)
  assert.equal(gitRepositories(project, true), pending)
  assert.deepEqual(await pending, ['nested'])
  assert.deepEqual(await gitRepositories(project), ['nested'])
  assert.equal(messages.length, 2)
  assert.match(messages[0], /realpath=\d+\.\d+ms walk=\d+\.\d+ms rev-parse total=\d+\.\d+ms max=\d+\.\d+ms/)
  assert.match(messages[1], / cache hit$/)

  const refresh = gitRepositories(project, true)
  invalidateGitRepositories(project)
  assert.equal(gitRepositories(project), refresh)
  assert.deepEqual(await refresh, ['nested'])
  assert.equal(messages.filter(message => message.includes('rev-parse total=')).length, 3)
})

test('폴더와 .git 구조 감시로 저장소 캐시를 무효화한다', { timeout: 15_000 }, async t => {
  const project = temp(t)
  const nested = path.join(project, 'nested')
  init(nested)
  const events: FsChangeEvent[] = []
  const signals: string[] = []
  const searches: string[] = []
  t.mock.method(log, 'info', (module: string, message: string) => {
    if (module === 'watch') signals.push(message)
    if (module === 'git') searches.push(message)
  })
  t.mock.method(log, 'debug', (_module: string, message: string) => signals.push(message))
  const until = async (check: () => boolean) => {
    for (let tries = 0; tries < 200 && !check(); tries++) await new Promise(resolve => setTimeout(resolve, 25))
    assert.ok(check(), '감시 이벤트가 도착해야 한다')
  }
  const key = 'git-repositories-test'
  await watchProject('project', project, event => events.push(event), key)
  try {
    await until(() => signals.some(signal => signal.startsWith('ready ')))
    assert.deepEqual(await gitRepositories(project), ['nested'])

    writeFileSync(path.join(nested, 'new.txt'), 'staged\n')
    git(nested, 'add', 'new.txt')
    await until(() => events.some(event => event.relPath === 'nested/new.txt') && signals.some(signal => signal.includes('(index add)')))
    assert.deepEqual(await gitRepositories(project), ['nested'])
    assert.match(searches.at(-1)!, / cache hit$/)

    mkdirSync(path.join(project, 'folder'))
    await until(() => events.some(event => event.relPath === 'folder' && event.kind === 'addDir'))
    assert.deepEqual(await gitRepositories(project), ['nested'])
    assert.match(searches.at(-1)!, / rev-parse total=/)

    git(project, 'init', '-q', '-b', 'main')
    await until(() => signals.some(signal => signal === 'git changed . (.git addDir)'))
    assert.deepEqual(await gitRepositories(project), ['.', 'nested'])

    rmSync(path.join(project, '.git'), { recursive: true })
    await until(() => signals.some(signal => signal === 'git changed . (.git unlinkDir)'))
    assert.deepEqual(await gitRepositories(project), ['nested'])

    rmSync(nested, { recursive: true })
    await until(() => events.some(event => event.relPath === 'nested' && event.kind === 'unlinkDir'))
    assert.deepEqual(await gitRepositories(project), [])
  } finally {
    await stopWatch(key)
  }
})

test('리터럴 파일명으로 스테이징·해제하고 HEAD·인덱스·작업 파일을 비교한다', async t => {
  const dir = temp(t)
  init(dir)
  const file = '-[한 글].txt'
  seed(dir, file, 'HEAD\n')
  writeFileSync(path.join(dir, file), 'index\n')
  await gitOperate(dir, '.', { action: 'stage', paths: [file] }, rejectConfirmation)
  writeFileSync(path.join(dir, file), 'worktree\n')
  assert.deepEqual((await gitRepoStatus(dir, '.')).marks, [[file, 'MM']])
  assert.deepEqual(await gitFileDiff(dir, { repo: '.', path: file, staged: false }), { original: 'index\n', modified: 'worktree\n' })
  assert.deepEqual(await gitFileDiff(dir, { repo: '.', path: file, staged: true }), { original: 'HEAD\n', modified: 'worktree\n' })
  assert.deepEqual(await gitFileDiff(dir, { repo: '.', path: file, staged: true, indexOnly: true }), { original: 'HEAD\n', modified: 'index\n' })
  await gitOperate(dir, '.', { action: 'unstage', paths: [file] }, rejectConfirmation)
  assert.deepEqual((await gitRepoStatus(dir, '.')).marks, [[file, ' M']])
  git(dir, 'restore', '--', file)
  git(dir, 'mv', '--', file, 'renamed.txt')
  assert.deepEqual(await gitFileDiff(dir, { repo: '.', path: 'renamed.txt', staged: true }), { original: 'HEAD\n', modified: 'HEAD\n' })
  await gitOperate(dir, '.', { action: 'unstage', paths: ['renamed.txt'] }, rejectConfirmation)
  assert.deepEqual(new Map((await gitRepoStatus(dir, '.')).marks), new Map([[file, ' D'], ['renamed.txt', '??']]))
  assert.deepEqual(await gitFileDiff(dir, { repo: '.', path: file, staged: false }), { original: 'HEAD\n', modified: '' })
  assert.deepEqual(await gitFileDiff(dir, { repo: '.', path: 'renamed.txt', staged: false }), { original: '', modified: 'HEAD\n' })
  await gitOperate(dir, '.', { action: 'stage', paths: [file] }, rejectConfirmation)
  writeFileSync(path.join(dir, file), 'recreated\n')
  assert.ok((await gitRepoStatus(dir, '.')).marks.some(([name, status]) => name === file && status === 'D '))
  assert.deepEqual(await gitFileDiff(dir, { repo: '.', path: file, staged: true, indexOnly: true }), { original: 'HEAD\n', modified: '' })
  await gitOperate(dir, '.', { action: 'unstage', paths: [file] }, rejectConfirmation)
  assert.equal(readFileSync(path.join(dir, file), 'utf8'), 'recreated\n')
})

test('되돌리기는 확인 후 추적 파일을 인덱스로 복원하고 새 파일을 휴지통 콜백에 넘긴다', async t => {
  const dir = temp(t)
  const trash = temp(t)
  init(dir)
  seed(dir, 'tracked.txt', 'HEAD\n')
  writeFileSync(path.join(dir, 'tracked.txt'), 'indexed\n')
  await gitOperate(dir, '.', { action: 'stage', paths: ['tracked.txt'] }, rejectConfirmation)
  writeFileSync(path.join(dir, 'tracked.txt'), 'modified\n')
  writeFileSync(path.join(dir, 'new.txt'), 'new\n')
  const paths = ['tracked.txt', 'new.txt']
  const operation = { action: 'revert', paths } as const
  assert.equal(await gitOperate(dir, '.', operation, rejectConfirmation), false)
  assert.equal(readFileSync(path.join(dir, 'tracked.txt'), 'utf8'), 'modified\n')
  assert.ok(existsSync(path.join(dir, 'new.txt')))
  assert.equal(await gitOperate(dir, '.', operation, {
    confirm: async (action, files) => { assert.equal(action, 'revert'); assert.deepEqual(files, paths); return true },
    trash: async file => renameSync(file, path.join(trash, path.basename(file)))
  }), true)
  assert.equal(readFileSync(path.join(dir, 'tracked.txt'), 'utf8'), 'indexed\n')
  assert.deepEqual((await gitRepoStatus(dir, '.')).marks, [['tracked.txt', 'M ']])
  assert.equal(readFileSync(path.join(trash, 'new.txt'), 'utf8'), 'new\n')
})

test('첫 커밋 전 스테이징 해제와 일괄 스테이징 확인, 이미 스테이징한 파일만 커밋', async t => {
  const dir = temp(t)
  init(dir)
  writeFileSync(path.join(dir, 'a.txt'), 'a\n')
  await gitOperate(dir, '.', { action: 'stage', paths: ['a.txt'] }, rejectConfirmation)
  await gitOperate(dir, '.', { action: 'unstage', paths: ['a.txt'] }, rejectConfirmation)
  const commit = { action: 'commit', message: '첫 커밋' } as const
  await assert.rejects(gitOperate(dir, '.', { ...commit, message: '  ' }, rejectConfirmation), /커밋 메시지/)
  assert.equal(await gitOperate(dir, '.', commit, rejectConfirmation), false)
  assert.deepEqual((await gitRepoStatus(dir, '.')).marks, [['a.txt', '??']])
  assert.equal(await gitOperate(dir, '.', commit, {
    ...rejectConfirmation,
    confirm: async (action, files) => { assert.equal(action, 'commit'); assert.deepEqual(files, ['a.txt']); return true }
  }), true)
  assert.equal(git(dir, 'log', '-1', '--format=%s'), '첫 커밋')
  writeFileSync(path.join(dir, 'a.txt'), 'changed\n')
  writeFileSync(path.join(dir, 'b.txt'), 'untracked\n')
  await gitOperate(dir, '.', { action: 'stage', paths: ['a.txt'] }, rejectConfirmation)
  const noConfirmation = { ...rejectConfirmation, confirm: async () => assert.fail('already staged') }
  assert.equal(await gitOperate(dir, '.', { action: 'commit', message: 'changed' }, noConfirmation), true)
  assert.deepEqual((await gitRepoStatus(dir, '.')).marks, [['b.txt', '??']])
})

test('로컬 원격에서 pull 후 push하고 실패하면 Git 출력을 전달한다', async t => {
  const root = temp(t)
  const remote = path.join(root, 'remote.git')
  const local = path.join(root, 'local')
  const peer = path.join(root, 'peer')
  git(root, 'init', '--bare', '-q', '-b', 'main', remote)
  git(root, 'clone', '-q', remote, local)
  configure(local)
  seed(local, 'first.txt', 'first\n')
  git(local, 'push', '-qu', 'origin', 'main')
  git(root, 'clone', '-q', remote, peer)
  configure(peer)
  seed(peer, 'second.txt', 'second\n')
  git(peer, 'push', '-q')
  git(local, 'fetch', '-q')
  git(local, 'config', 'status.aheadBehind', 'false')
  assert.equal((await gitRepoStatus(local, '.')).branch?.behind, 1)
  await gitOperate(local, '.', { action: 'sync' }, rejectConfirmation)
  assert.equal(readFileSync(path.join(local, 'second.txt'), 'utf8'), 'second\n')
  seed(local, 'third.txt', 'third\n')
  assert.equal((await gitRepoStatus(local, '.')).branch?.ahead, 1)
  await gitOperate(local, '.', { action: 'sync' }, rejectConfirmation)
  assert.equal(git(remote, 'rev-parse', 'main'), git(local, 'rev-parse', 'main'))
  git(local, 'remote', 'set-url', 'origin', path.join(root, 'missing.git'))
  await assert.rejects(gitOperate(local, '.', { action: 'sync' }, rejectConfirmation), /^Error: fatal: /)
})

test('Git 목록 줄 수: 스테이징됨은 HEAD↔인덱스, 변경 사항은 인덱스↔작업 파일, 새 파일은 빈 파일과 비교', async t => {
  const repo = temp(t)
  init(repo)
  seed(repo, 'a.txt', 'one\ntwo\n')
  seed(repo, 'b.txt', 'x\n')
  writeFileSync(path.join(repo, 'a.txt'), 'one\nTWO\nthree\n')
  git(repo, 'add', '--', 'a.txt')
  writeFileSync(path.join(repo, 'a.txt'), 'one\nTWO\nthree\nfour\n')
  writeFileSync(path.join(repo, 'b.txt'), '')
  writeFileSync(path.join(repo, 'new.txt'), 'n1\nn2\nn3\n')
  assert.deepEqual(await repoLineCounts(repo, '.', ['new.txt']), {
    staged: { 'a.txt': [2, 1] },
    changes: { 'a.txt': [1, 0], 'b.txt': [0, 1], 'new.txt': [3, 0] }
  })
})

test('확인 창이 떠 있는 동안 파일 내용이 바뀌면 되돌리기와 커밋을 멈춘다', async t => {
  const dir = temp(t)
  init(dir)
  seed(dir, 'tracked.txt', 'HEAD\n')
  const tracked = path.join(dir, 'tracked.txt'), fresh = path.join(dir, 'new.txt')
  writeFileSync(tracked, 'first\n')
  writeFileSync(fresh, 'first\n')
  const during = (file: string) => ({
    confirm: async () => { writeFileSync(file, 'changed later\n'); return true },
    trash: async () => assert.fail('must not trash')
  })
  const head = git(dir, 'rev-parse', 'HEAD')
  await assert.rejects(gitOperate(dir, '.', { action: 'revert', paths: ['tracked.txt'] }, during(tracked)), /Git 상태가 바뀌었습니다/)
  assert.equal(readFileSync(tracked, 'utf8'), 'changed later\n')
  await assert.rejects(gitOperate(dir, '.', { action: 'revert', paths: ['new.txt'] }, during(fresh)), /Git 상태가 바뀌었습니다/)
  assert.equal(readFileSync(fresh, 'utf8'), 'changed later\n')
  writeFileSync(fresh, 'x\n')
  await assert.rejects(gitOperate(dir, '.', { action: 'commit', message: 'm' }, during(fresh)), /Git 상태가 바뀌었습니다/)
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head)
  assert.deepEqual((await gitRepoStatus(dir, '.')).marks, [['tracked.txt', ' M'], ['new.txt', '??']])
})
