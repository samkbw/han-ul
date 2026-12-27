import './helpers/i18n'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { gitStatus, parseGitBranch, parseGitStatus, parseGitStatusResult } from '../src/main/fs/gitStatus'

test('porcelain v1의 두 상태 칸과 파일명, 이름이 바뀐 경로를 보존한다', () => {
  const output = [' M app/한 글.txt', 'MM app/leading\nline', 'R  app/new -> name', 'app/old name',
    'C  outside/copy', 'app/copied', 'UU app/conflict', '?? app/new file', ' D outside/removed', ''].join('\0')
  assert.deepEqual(parseGitStatus(output, 'app/'), [
    ['한 글.txt', ' M'], ['leading\nline', 'MM'], ['new -> name', 'R '], ['conflict', 'UU'], ['new file', '??']
  ])
  assert.deepEqual(parseGitStatusResult(output, 'app/').renames, [['new -> name', 'old name']])
  assert.deepEqual(parseGitStatus(''), [])
  assert.deepEqual(parseGitStatus(['!! app/node_modules/', '!! app/a.log', '!! app/', ''].join('\0'), 'app/'),
    [['node_modules', '!!'], ['a.log', '!!']])
})

test('Git CLI 조회는 비저장소에서 빈 목록, 하위 폴더에서 프로젝트 기준 경로를 반환한다', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'hanul-git-status-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, windowsHide: true })
  assert.deepEqual(await gitStatus(root), { marks: [] })
  git('init', '-q', '-b', 'main')
  assert.deepEqual((await gitStatus(root)).branch, { name: 'main', unborn: true })
  const project = path.join(root, '프로젝트 폴더')
  mkdirSync(project)
  writeFileSync(path.join(project, 'old.txt'), 'old\n')
  git('add', '--all')
  git('-c', 'user.name=Hanul Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'initial')
  git('mv', '프로젝트 폴더/old.txt', '프로젝트 폴더/new.txt')
  writeFileSync(path.join(project, 'untracked.txt'), 'new\n')
  writeFileSync(path.join(root, 'outside.txt'), 'outside\n')
  assert.deepEqual(new Map((await gitStatus(project)).marks), new Map([['new.txt', 'R '], ['untracked.txt', '??']]))
  writeFileSync(path.join(project, '.gitignore'), 'build/\n*.log\n')
  mkdirSync(path.join(project, 'build'))
  writeFileSync(path.join(project, 'build', 'out.js'), 'x\n')
  writeFileSync(path.join(project, 'run.log'), 'x\n')
  const marks = new Map((await gitStatus(project)).marks)
  assert.deepEqual((await gitStatus(project)).branch, { name: 'main' })
  git('-c', 'advice.detachedHead=false', 'checkout', '-q', '--detach')
  assert.deepEqual((await gitStatus(project)).branch, { detached: true })
  assert.equal(marks.get('build'), '!!')
  assert.equal(marks.get('run.log'), '!!')
  assert.equal(marks.has('build/out.js'), false)
})

test('--branch 머리줄에서 브랜치를 읽고 상태 목록에는 넣지 않는다', () => {
  assert.deepEqual(parseGitBranch('## main...origin/main [ahead 1, behind 2]'), { name: 'main', upstream: 'origin/main', ahead: 1, behind: 2 })
  assert.deepEqual(parseGitBranch('## main...origin/main'), { name: 'main', upstream: 'origin/main', ahead: 0, behind: 0 })
  assert.deepEqual(parseGitBranch('## main...origin/main [gone]'), { name: 'main', upstream: 'origin/main', ahead: 0, behind: 0, gone: true })
  assert.deepEqual(parseGitBranch('## feat/x'), { name: 'feat/x' })
  assert.deepEqual(parseGitBranch('## No commits yet on dev'), { name: 'dev', unborn: true })
  assert.deepEqual(parseGitBranch('## HEAD (no branch)'), { detached: true })
  assert.equal(parseGitBranch(' M a.txt'), undefined)
  assert.deepEqual(parseGitStatus(['## main...origin/main', ' M a.txt', ''].join('\0')), [['a.txt', ' M']])
})
