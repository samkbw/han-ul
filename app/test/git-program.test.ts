import './helpers/i18n'
import { channel } from 'node:diagnostics_channel'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { gitProgram } from '../src/main/fs/gitProgram'
import { gitStatus } from '../src/main/fs/gitStatus'
import { repoLineCounts } from '../src/main/projects/worktreeSummary'

test('Git lookup excludes cwd and retries after installation', async t => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'hanul-program-'))
  const search = process.env.PATH!, flag = process.env.NoDefaultCurrentDirectoryInExePath
  t.after(() => {
    process.env.PATH = search
    if (flag !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = flag
    rmSync(cwd, { recursive: true, force: true })
  })
  const installed = gitProgram()
  execFileSync(installed, ['init', '-q', '-b', 'main'], { cwd })
  delete process.env.NoDefaultCurrentDirectoryInExePath
  if (process.platform === 'win32') copyFileSync(path.join(process.env.SystemRoot!, 'System32', 'where.exe'), path.join(cwd, 'git.exe'))
  else writeFileSync(path.join(cwd, 'git'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  process.env.PATH = ['', '.', cwd].join(path.delimiter)
  await assert.rejects(gitStatus(cwd))
  process.env.PATH += path.delimiter + search
  assert.equal(gitProgram(cwd), installed)
  assert.equal((await gitStatus(cwd)).branch?.name, 'main')
})

test('status and diff do not run configured commands', async t => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'hanul-query-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args: string[]) => execFileSync(gitProgram(cwd), args, { cwd, windowsHide: true })
  git('init', '-q', '-b', 'main')
  const file = path.join(cwd, 'sample.txt')
  writeFileSync(file, 'one\n')
  git('add', 'sample.txt')
  writeFileSync(file, 'one\ntwo\n')
  writeFileSync(path.join(cwd, '.gitattributes'), '*.txt filter=demo diff=demo\n')
  git('config', 'core.fsmonitor', 'echo yes > monitor; :')
  git('config', 'filter.demo.clean', 'echo yes > clean; cat')
  git('config', 'diff.external', 'echo yes > external; :')
  git('config', 'diff.demo.textconv', 'echo yes > converted; cat')
  git('--no-optional-locks', 'status', '--porcelain')
  git('diff', '--numstat', '--no-ext-diff', '--no-textconv')
  for (const name of ['monitor', 'clean']) {
    assert.ok(existsSync(path.join(cwd, name)), name)
    rmSync(path.join(cwd, name))
  }
  git('config', 'filter.demo.process', 'echo yes > process; exit 1')
  git('config', 'filter.demo.required', 'true')
  assert.ok((await gitStatus(cwd)).marks.some(([file]) => file === 'sample.txt'))
  assert.deepEqual((await repoLineCounts(cwd, '', [])).changes['sample.txt'], [1, 0])
  for (const name of ['monitor', 'clean', 'process', 'external', 'converted']) assert.equal(existsSync(path.join(cwd, name)), false, name)
})

test('nested status shares config reads, trusts global filters and refreshes local and included filters', async t => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'hanul-scope-'))
  const nested = path.join(cwd, 'nested'), global = path.join(cwd, 'global')
  const original = process.env.GIT_CONFIG_GLOBAL
  const spawn = channel('child_process')
  let reads = 0
  const count = (message: unknown) => {
    const { process: child } = message as { process: import('node:child_process').ChildProcess }
    child.once('spawn', () => { if (child.spawnargs.includes('--show-scope')) reads++ })
  }
  t.after(() => {
    spawn.unsubscribe(count)
    if (original === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = original
    rmSync(cwd, { recursive: true, force: true })
  })
  mkdirSync(nested)
  process.env.GIT_CONFIG_GLOBAL = global
  const git = (...args: string[]) => execFileSync(gitProgram(cwd), args, { cwd, windowsHide: true })
  git('init', '-q', '-b', 'main')
  const file = path.join(nested, 'a.txt')
  writeFileSync(file, 'one\n')
  git('add', 'nested/a.txt')
  writeFileSync(path.join(cwd, '.gitattributes'), '*.txt filter=demo\n')
  git('config', '--file', global, 'filter.demo.clean', 'echo ran > trusted; cat')
  writeFileSync(file, 'two\n')
  spawn.subscribe(count)
  await Promise.all([gitStatus(nested), gitStatus(nested)])
  await gitStatus(nested)
  assert.equal(reads, 1)
  assert.ok(existsSync(path.join(cwd, 'trusted')))
  git('config', 'filter.demo.clean', 'echo ran > local-marker; cat')
  await gitStatus(nested)
  assert.equal(reads, 2)
  assert.equal(existsSync(path.join(cwd, 'local-marker')), false)
  git('config', '--unset', 'filter.demo.clean')
  const extra = path.join(cwd, '.git', 'extra')
  git('config', '--file', extra, 'demo.value', '1')
  git('config', 'include.path', 'extra')
  await gitStatus(nested)
  git('config', '--file', extra, 'filter.demo.clean', 'echo ran > included-marker; cat')
  await gitStatus(nested)
  assert.equal(reads, 4)
  assert.equal(existsSync(path.join(cwd, 'included-marker')), false)
})
