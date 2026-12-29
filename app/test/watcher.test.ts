import './helpers/i18n'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { gitPart, gitWatched, stopWatch, watchProject } from '../src/main/projects/watcher'
import { log } from '../src/main/log'
import type { FsChangeEvent, GitChangeEvent } from '../src/shared/ipc-types'

const watchReady = (t: TestContext, dir: string) => new Promise<void>(resolve => {
  const info = log.info
  t.mock.method(log, 'info', (scope: string, message: string) => {
    info(scope, message)
    if (scope === 'watch' && message.startsWith(`ready ${dir} `)) resolve()
  })
})
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const until = async (check: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timeout'); await sleep(50) } }

test('watcher reports relative changes, ignores node_modules/.git, keeps one watcher and stops', async t => {
  const root = path.resolve(__dirname, '../.tmp-test'); mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(path.join(root, '.watch-'))
  mkdirSync(path.join(dir, 'node_modules')); mkdirSync(path.join(dir, '.git'))
  const events: FsChangeEvent[] = []
  try {
    const ready = watchReady(t, dir)
    await Promise.all([watchProject('p', dir, e => events.push(e)), watchProject('p', dir, e => events.push(e))])
    await ready
    writeFileSync(path.join(dir, 'node_modules', 'x.js'), '1'); writeFileSync(path.join(dir, '.git', 'HEAD'), '1')
    writeFileSync(path.join(dir, 'a.txt'), 'a')
    await until(() => events.some(e => e.relPath === 'a.txt' && e.kind === 'add'))
    await sleep(400)
    assert.ok(events.every(e => e.projectId === 'p' && !/node_modules|\.git/.test(e.relPath)))
    assert.equal(events.filter(e => e.relPath === 'a.txt' && e.kind === 'add').length, 1, 'one watcher only')
    await watchProject(null, null, () => {})
    const count = events.length
    writeFileSync(path.join(dir, 'b.txt'), 'b')
    await sleep(600)
    assert.equal(events.length, count)
  } finally { await stopWatch(); await rm(dir, { recursive: true, force: true }) }
})

test('changes made while the watcher is starting are reported, older files are not', async t => {
  const root = path.resolve(__dirname, '../.tmp-test'); mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(path.join(root, '.watch-'))
  mkdirSync(path.join(dir, 'sub'))
  for (const name of ['old.txt', 'open.html', 'sub/old.txt']) writeFileSync(path.join(dir, name), '1')
  await sleep(20)
  const events: FsChangeEvent[] = []
  try {
    const ready = watchReady(t, dir)
    const watching = watchProject('p', dir, e => events.push(e))
    await sleep(2)
    writeFileSync(path.join(dir, 'open.html'), '2'); writeFileSync(path.join(dir, 'new.txt'), '1')
    await Promise.all([watching, ready])
    await sleep(400)
    assert.deepEqual([...new Set(events.map(e => `${e.kind} ${e.relPath}`))].sort(), ['add new.txt', 'change open.html'])
  } finally { await stopWatch(); await rm(dir, { recursive: true, force: true }) }
})

test('watcher sends git signal only for .git HEAD/index/refs of each repo, not as file changes', async t => {
  const root = path.resolve(__dirname, '../.tmp-test'); mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(path.join(root, '.watch-'))
  for (const d of ['.git/refs/heads', 'sub/.git/refs/heads', 'node_modules/x/.git']) mkdirSync(path.join(dir, d), { recursive: true })
  const events: FsChangeEvent[] = []
  const gits: GitChangeEvent[] = []
  try {
    const ready = watchReady(t, dir)
    await watchProject('p', dir, e => events.push(e), 'g', e => gits.push(e))
    await ready
    writeFileSync(path.join(dir, '.git', 'index.lock'), '1'); writeFileSync(path.join(dir, '.git', 'COMMIT_EDITMSG'), '1')
    writeFileSync(path.join(dir, 'node_modules', 'x', '.git', 'HEAD'), '1')
    await sleep(600)
    assert.equal(gits.length, 0, 'lock/other .git files and node_modules ignored')
    writeFileSync(path.join(dir, '.git', 'index'), '1')
    writeFileSync(path.join(dir, 'sub', '.git', 'refs', 'heads', 'main'), '1')
    await until(() => gits.some(e => e.repo === '.') && gits.some(e => e.repo === 'sub'))
    assert.ok(gits.every(e => e.projectId === 'p'))
    assert.ok(events.every(e => !/\.git/.test(e.relPath)), 'no file events for .git')
  } finally { await stopWatch(); await rm(dir, { recursive: true, force: true }) }
})

test('gitPart/gitWatched follow repo discovery rule', () => {
  assert.deepEqual(gitPart('.git/HEAD'), { repo: '.', inner: 'HEAD' })
  assert.deepEqual(gitPart('a/.git/refs/heads/x'), { repo: 'a', inner: 'refs/heads/x' })
  assert.deepEqual(gitPart('.hidden/.git/HEAD'), { repo: '.hidden', inner: 'HEAD' })
  assert.deepEqual(gitPart('build/.git/HEAD'), { repo: 'build', inner: 'HEAD' })
  assert.equal(gitPart('a/b/.git/HEAD'), null)
  assert.equal(gitPart('node_modules/.git/HEAD'), null)
  assert.ok(gitWatched('HEAD') && gitWatched('index') && gitWatched('refs/heads/main'))
  assert.ok(!gitWatched('index.lock') && !gitWatched('refs/heads/main.lock') && !gitWatched('objects/ab'))
})

