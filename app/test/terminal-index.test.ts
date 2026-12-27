import './helpers/i18n'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Terminals, type PtyLike } from '../src/main/terminal'
import type { TerminalEvent } from '../src/shared/ipc-types'
import { ProjectTasks } from '../src/main/projects/tasks'
import type { DB } from '../src/main/store/db'

for (const failure of ['survivor', 'alive throws', 'callback throws', 'none']) {
  test(`terminal exit completes exactly once when cleanup: ${failure}`, async () => {
    let exit!: (event: { exitCode: number }) => void
    let callbacks = 0
    const sent: TerminalEvent[] = []
    const pty: PtyLike = { pid: 123, onData() {}, onExit(cb) { exit = cb }, write() {}, resize() {}, kill() { exit({ exitCode: 7 }) } }
    const terminals = new Terminals(event => sent.push(event), () => pty, async () => { throw new Error('kill failed') }, () => {
      if (failure === 'alive throws') throw new Error('snapshot failed')
      return failure === 'survivor'
    })
    const id = terminals.open({ file: 'fake', args: [], cwd: '.', env: {}, label: 'CLI', onExit() {
      callbacks++
      if (failure === 'callback throws') throw new Error('callback failed')
    } })
    await terminals.close(id)
    assert.equal(terminals.has(id), false)
    assert.equal(callbacks, 1)
    assert.deepEqual(sent, [{ terminalId: id, exit: 7 }])
    await terminals.close(id)
    await terminals.closeAll()
    assert.equal(callbacks, 1)
  })
}

test('natural shell exit sends exit even when cleanup fails', async () => {
  let exit!: (event: { exitCode: number }) => void
  const sent: TerminalEvent[] = []
  const terminals = new Terminals(event => sent.push(event), () => ({ pid: 1, onData() {}, onExit(cb) { exit = cb }, write() {}, resize() {}, kill() {} }), async () => {}, () => { throw new Error('alive failed') })
  const id = terminals.open({ file: 'fake', args: [], cwd: '.', env: {}, label: 'shell' })
  exit({ exitCode: 3 })
  await terminals.closeAll()
  assert.equal(terminals.has(id), false)
  assert.deepEqual(sent, [{ terminalId: id, exit: 3 }])
})

test('project tasks discover npm scripts and run one terminal per task with real exit status', { skip: process.platform !== 'win32' }, async () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'hanul-project-tasks-'))
  const root = path.join(temp, 'workspace')
  const app = path.join(root, 'app with spaces')
  const outside = path.join(temp, 'outside')
  mkdirSync(app, { recursive: true }); mkdirSync(outside)
  writeFileSync(path.join(app, 'package.json'), JSON.stringify({ scripts: {
    build: 'node -e "console.log(process.cwd()); process.exit(7)"', rebuild: 'node -e ""', compile: 'node -e ""', test: 'node -e ""', 'build\n': 'node -e ""'
  } }))
  writeFileSync(path.join(outside, 'package.json'), JSON.stringify({ scripts: { build: 'node -e ""' } }))
  const settings = new Map<string, string>()
  const db = { prepare: () => ({ get: (key: string) => ({ value: settings.get(key) }), run: (key: string, value: string) => settings.set(key, value) }) } as unknown as DB
  const sent: TerminalEvent[] = []
  const launches: { file: string; args: string[]; options: { cwd: string; env: NodeJS.ProcessEnv } }[] = []
  let refusesStop = false
  let exit!: (event: { exitCode: number }) => void
  const terminals = new Terminals(event => sent.push(event), (file, args, options) => {
    launches.push({ file, args, options })
    return { pid: 123, onData() {}, onExit(cb) { exit = cb }, write() {}, resize() {}, kill() { exit({ exitCode: 1 }) } }
  }, async () => {}, () => refusesStop)
  const service = new ProjectTasks(db, terminals, () => root)
  const task = { manifest: 'app with spaces/package.json', script: 'build' }
  try {
    const rebuild = { ...task, script: 'rebuild' }
    const compile = { ...task, script: 'compile' }
    assert.deepEqual((await service.list('project')).tasks, [task, rebuild, compile, { ...task, script: 'test' }])
    assert.equal(launches.length, 0)
    await assert.rejects(service.run('project', { ...task, manifest: '../outside/package.json' }, 1), /프로젝트 폴더 밖/)
    await assert.rejects(service.run('project', { ...task, script: 'missing' }, 1), /삭제됐습니다/)
    await service.setBuild('project', task)
    assert.deepEqual((await service.list('project')).defaultBuild, task)
    const started = await service.run('project', task, 1)
    await assert.rejects(service.run('project', rebuild, 1), /같은 패키지의 build/)
    assert.deepEqual(await service.run('project', task, 1), { ...started, reused: true })
    await assert.rejects(service.run('project', task, 2), /다른 창/)
    assert.equal(launches.length, 1)
    const { file, args, options } = launches[0]
    const result = await new Promise<{ code: number | string | null | undefined; stdout: string }>(resolve => {
      execFile(file, args, { ...options, windowsHide: true, encoding: 'utf8' }, (error, stdout) => resolve({ code: error?.code, stdout }))
    })
    assert.equal(result.code, 7)
    assert.ok(result.stdout.includes(app))
    exit({ exitCode: 7 })
    await terminals.closeAll()
    assert.deepEqual(sent.at(-1), { terminalId: started.terminalId, exit: 7 })
    assert.equal(service.running, false)

    const retried = await service.run('project', rebuild, 1)
    assert.equal(launches.at(-1)?.options.env.HANUL_TASK_SCRIPT, 'rebuild')
    await service.stop(retried.terminalId, 2)
    assert.equal(service.running, true)
    refusesStop = true
    await assert.rejects(service.stop(retried.terminalId, 1), /중지하지 못했습니다/)
    assert.equal(service.running, true)
    assert.equal(sent.length, 1)
    assert.equal((await service.run('project', rebuild, 1)).terminalId, retried.terminalId)
    refusesStop = false
    await service.stop(retried.terminalId, 1)
    assert.deepEqual(sent.at(-1), { terminalId: retried.terminalId, exit: 1, stopped: true })
    assert.equal(service.running, false)

    await service.setBuild('project', compile)
    await service.run('project', compile, 1)
    await assert.rejects(service.run('project', rebuild, 1), /같은 패키지의 compile/)
    exit({ exitCode: 0 })

    const launchCount = launches.length
    const opening = service.run('project', task, 1)
    service.resetOwner(1)
    await assert.rejects(opening, /작업 실행을 취소했습니다/)
    assert.equal(launches.length, launchCount)
  } finally {
    refusesStop = false
    await terminals.closeAll()
    if (path.resolve(temp) === temp && temp.startsWith(path.join(tmpdir(), 'hanul-project-tasks-'))) rmSync(temp, { recursive: true, force: true })
  }
})
