import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { existsSync, mkdtempSync, mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { WindowRoles, clampBounds, type Bounds } from '../src/main/window'
import { cloneName, GitClones, openExternalFile } from '../src/main/projects/git'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import { Accounts } from '../src/main/accounts'
import { Orchestra } from '../src/main/orchestra'
import type { SpawnCli } from '../src/main/adapters/process'
import type { Account } from '../src/main/adapters/types'
import type { CloneProgress } from '../src/shared/ipc-types'
import { fixture, waitFor } from './fakes'

class FakeWindow extends EventEmitter {
  bounds: Bounds = { x: 0, y: 0, width: 1400, height: 900 }
  pinned = false
  getBounds() { return this.bounds }
  setBounds(value: Bounds) { this.bounds = value }
  setMinimumSize() {}
  setAlwaysOnTop(value: boolean) { this.pinned = value }
  unmaximize() {}
  isMaximized() { return false }
  isMinimized() { return false }
}
class FakeChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough()
  exitCode: number | null = null; signalCode: string | null = null
  onWrite = (_message: any) => {}
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    for (const line of String(chunk).trim().split('\n')) queueMicrotask(() => this.onWrite(JSON.parse(line)))
    done()
  } })
  message(m: unknown) { this.stdout.write(JSON.stringify(m) + '\n') }
  exit(code = 0) { this.exitCode = code; this.emit('exit', code); this.stdout.end(); this.stderr.end(); this.emit('close', code) }
  kill() { this.exit(); return true }
  child() { return this as unknown as ReturnType<SpawnCli> }
}
const acc: Account = { id: 'test', provider: 'codex', name: '시험', home: '.' }

test('role bounds are saved separately, restored, clamped; pin applies only to mini', async () => {
  const f = fixture()
  try {
    const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }]
    const roles = new WindowRoles(f.db, () => displays), mini = new FakeWindow(), main = new FakeWindow()
    roles.attach(mini, 'mini'); roles.attach(main, 'main')
    assert.equal(mini.bounds.width, 400); assert.equal(main.bounds.width, 1280)
    mini.bounds = { x: 10, y: 20, width: 410, height: 690 }; mini.emit('resize')
    main.bounds = { x: 80, y: 90, width: 1100, height: 750 }; main.emit('resize')
    await new Promise(r => setTimeout(r, 230))
    roles.setPinned(true); assert.equal(mini.pinned, true); assert.equal(main.pinned, false)
    mini.emit('closed'); main.emit('closed')
    const restart = new WindowRoles(f.db, () => displays), m2 = new FakeWindow(), a2 = new FakeWindow()
    restart.attach(m2, 'mini'); restart.attach(a2, 'main')
    assert.equal(m2.bounds.width, 410); assert.equal(m2.pinned, true); assert.equal(a2.bounds.width, 1100)
    assert.deepEqual(clampBounds({ x: 5000, y: -100, width: 3000, height: 50 }, displays, 'basic'), { x: 0, y: 0, width: 1920, height: 480 })
    assert.deepEqual(clampBounds({ x: -1200, y: 40, width: 400, height: 680 }, [{ x: -1280, y: 0, width: 1280, height: 1024 }, ...displays], 'basic'), { x: -1200, y: 40, width: 400, height: 680 })
  } finally { await f.cleanup() }
})

test('Git validates URL, refuses existing target, streams progress, registers success and cleans up cancellation only', async () => {
  const root = path.resolve(__dirname, '../scripts'), dir = mkdtempSync(path.join(root, 'git-test-'))
  try {
    for (const url of ['https://github.com/a/tiny.git', 'ssh://git@github.com/a/tiny.git', 'git@github.com:a/tiny.git']) assert.equal(cloneName(url), 'tiny')
    for (const url of ['file:///repo', '--upload-pack=x', 'https://user:secret@github.com/a/x', 'https://github.com/a/..', 'git@host:../..', 'https://github.com/a/a%2fb', 'https://host/con.git']) assert.throws(() => cloneName(url))
    const children: FakeChild[] = [], calls: string[][] = [], events: CloneProgress[] = []
    const spawn: SpawnCli = (_bin, args) => { calls.push(args); const c = new FakeChild(); children.push(c); return c.child() }
    const git = new GitClones(e => events.push(e), (name, folder) => ({ id: 'project', name, path: folder, createdAt: 0, lastOpenedAt: 0 }), spawn, async child => { children.find(c => c.child() === child)!.exit(1) })
    mkdirSync(path.join(dir, 'exists'))
    assert.throws(() => git.start('https://host/a/exists.git', dir), /이미/); assert.equal(children.length, 0)
    const id = git.start('https://host/a/tiny.git', dir)
    assert.deepEqual(calls[0], ['clone', '--progress', 'https://host/a/tiny.git', path.join(dir, 'tiny')])
    children[0].stderr.write('받는 중 10%\r받는 중 100%\n'); children[0].exit()
    assert.equal(events[0].cloneId, id); assert.match(events[0].line, /10%/)
    assert.equal(events.at(-1)?.project?.id, 'project'); assert.equal(events.at(-1)?.done, true)
    const cancel = git.start('git@host:a/partial.git', dir)
    assert.ok(existsSync(path.join(dir, 'partial'))); await git.cancel(cancel)
    await waitFor(() => !!events.find(e => e.cloneId === cancel && e.done))
    assert.equal(existsSync(path.join(dir, 'partial')), false); assert.equal(existsSync(path.join(dir, 'tiny')), true)
    assert.match(events.at(-1)?.error ?? '', /중지/)
    await git.cancel('unknown'); await git.close()
  } finally { assert.equal(path.dirname(dir), root); await rm(dir, { recursive: true, force: true }) }
})

test('openExternal checks file existence and outside permission', async () => {
  const f = fixture(); let opened = false
  try {
    await assert.rejects(openExternalFile(f.cwd, 'missing.txt', false, async () => { opened = true; return '' }), /파일을 찾을/)
    assert.equal(opened, false)
    await assert.rejects(openExternalFile(f.cwd, '../han-ul.db', false, async () => ''), /명시적인 허용/)
    await openExternalFile(f.cwd, '../han-ul.db', true, async file => { assert.equal(file, path.join(f.dir, 'han-ul.db')); return '' })
  } finally { await f.cleanup() }
})

test('effort changes the original settings without conversation storage or restart', async () => {
  const f = fixture()
  try {
    for (const provider of ['claude', 'codex'] as const) {
      Object.assign(f.adapters[provider], { listEfforts: async () => ['default', 'high', 'low'] })
      const service = f.createService(), c = service.create(f.project.id, provider, provider)
      assert.equal(service.effort(c.id), 'default')
      await service.setEffort(c.id, 'high'); assert.equal(service.effort(c.id), 'high')
      service.send(c.id, 'one')
      const adapter = f.adapters[provider]
      await waitFor(() => !!adapter.sessions.at(-1)?.sent.length)
      const first = adapter.sessions.at(-1)!
      assert.equal(adapter.opens.at(-1)?.effort, undefined); assert.equal(first.settings.effort, 'high')
      await service.setEffort(c.id, 'low'); assert.equal(first.closeCount, 0)
      first.emit({ t: 'done', text: 'ok' }); await waitFor(() => !service.snapshot(c.id).active)
      service.send(c.id, 'two'); await waitFor(() => first.sent.length === 2)
      const second = adapter.sessions.at(-1)!
      assert.equal(second.settings.effort, 'low')
      assert.equal(first.closeCount, 0)
      second.emit({ t: 'done', text: 'ok' }); await waitFor(() => !service.snapshot(c.id).active)
      const accounts = new Accounts(f.db, f.dir, f.adapters)
      await accounts.workerEffort(service.snapshot(c.id).account!.id, 'high')
      assert.equal(accounts.get(service.snapshot(c.id).account!.id).workerEffort, 'high')
      await assert.rejects(service.setEffort(c.id, 'unknown'), /지원하지/)
    }
    assert.throws(() => f.db.prepare('SELECT effort FROM conversations'), /no such table/)
  } finally { await f.cleanup() }
})

test('Codex efforts come from model/list and chosen effort goes on turn/start, default is omitted', async () => {
  const messages: any[] = []
  const spawn: SpawnCli = () => {
    const c = new FakeChild()
    c.onWrite = m => {
      messages.push(m)
      if (m.id) c.message({ id: m.id, result: m.method === 'model/list' ? { data: [{ model: 'm-1', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }] } : m.method === 'thread/start' ? { thread: { id: 't' } } : {} })
      if (m.method === 'turn/start') c.message({ method: 'turn/completed', params: { threadId: 't', turn: {} } })
    }
    return c.child()
  }
  const adapter = new CodexAdapter(spawn)
  assert.deepEqual(await adapter.listEfforts(acc), ['default', 'low', 'high'])
  const session = await adapter.open({ acc, cwd: '.', role: 'lead', instructions: '' })
  for await (const _ of session.send('one', { effort: 'high' })) {}
  for await (const _ of session.send('two', { effort: 'default' })) {}
  for await (const _ of session.send('three')) {}
  const turns = messages.filter(m => m.method === 'turn/start')
  assert.equal(turns[0].params.effort, 'high'); assert.equal('effort' in turns[1].params, false); assert.equal('effort' in turns[2].params, false)
  await session.close()
})

test('Claude probes installed help, passes supported effort at startup and omits default', async () => {
  const calls: string[][] = []
  const spawn: SpawnCli = (_bin, args) => {
    calls.push(args); const c = new FakeChild()
    if (args[0] === '--help') queueMicrotask(() => { c.stdout.write('  --effort <level>\n    Available: low, medium, high, max\n  --model <name>\n'); c.exit() })
    return c.child()
  }
  const adapter = new ClaudeAdapter(spawn)
  assert.deepEqual(await adapter.listEfforts(), ['default', 'low', 'medium', 'high', 'max'])
  const s = await adapter.open({ acc: { ...acc, provider: 'claude' }, cwd: '.', role: 'lead', instructions: '', effort: 'high' })
  assert.equal(calls.at(-1)?.includes('--effort'), true); await s.close()
  const d = await adapter.open({ acc: { ...acc, provider: 'claude' }, cwd: '.', role: 'worker', instructions: '', effort: 'default' })
  assert.equal(calls.at(-1)?.includes('--effort'), false); await d.close()
  const unsupported = new ClaudeAdapter((() => { const c = new FakeChild(); queueMicrotask(() => { c.stdout.write('--model'); c.exit() }); return c.child() }) as SpawnCli)
  assert.deepEqual(await unsupported.listEfforts(), ['default'])
})

test('selected conversation warms once and the next send reuses that session', async () => {
  const f = fixture()
  try {
    const service = f.createService(), conversation = service.create(f.project.id, '준비', 'claude')
    service.warm(conversation.id); service.warm(conversation.id)
    await waitFor(() => f.adapters.claude.sessions.length === 1)
    assert.equal(f.adapters.claude.sessions[0].sent.length, 0)
    service.send(conversation.id, '안녕')
    await waitFor(() => f.adapters.claude.sessions[0].sent.length === 1)
    assert.equal(f.adapters.claude.opens.length, 1)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '안녕' })
    await waitFor(() => !service.snapshot(conversation.id).active)
  } finally { await f.cleanup() }
})

test('dispatched worker uses account effort unless lead specifies it', async () => {
  const f = fixture()
  let runtime: Orchestra | undefined
  try {
    for (const adapter of Object.values(f.adapters)) {
      adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 10 }], checkedAt: Date.now() })
      Object.assign(adapter, { listEfforts: async () => ['default', 'high', 'low'] })
    }
    const service = f.createService(), conversation = service.create(f.project.id, '워커', 'claude')
    const accounts = new Accounts(f.db, f.dir, f.adapters)
    const codex = (await accounts.list()).find(row => row.account.provider === 'codex')!.account
    await accounts.workerEffort(codex.id, 'high')
    runtime = new Orchestra(f.db, f.dir, f.adapters, accounts, f.permissions, () => {}, () => {}, async () => {})
    runtime.lookup = () => ({ cwd: f.cwd, projectId: f.project.id, leadId: conversation.leadAccountId! })
    const input = { title: '조회', prompt: '읽기 전용 조회만', files: [], readOnly: true, worker: 'codex' }
    runtime.dispatch(conversation.id, [input])
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    assert.equal(f.adapters.codex.opens[0].effort, 'high')
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '끝' })
    await waitFor(() => runtime!.status(conversation.id).every(t => t.status === 'done'))
    runtime.dispatch(conversation.id, [{ ...input, prompt: '다른 읽기 전용 조회만', effort: 'low' }])
    await waitFor(() => !!f.adapters.codex.sessions[1]?.sent.length)
    assert.equal(f.adapters.codex.opens[1].effort, 'low')
    f.adapters.codex.sessions[1].emit({ t: 'done', text: '끝' })
    await waitFor(() => runtime!.status(conversation.id).every(t => t.status === 'done'))
  } finally { await runtime?.close(); await f.cleanup() }
})
