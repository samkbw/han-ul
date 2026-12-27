import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { request } from 'node:http'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { Accounts } from '../src/main/accounts'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'
import { Bridge } from '../src/main/bridge'
import { Orchestra, type TaskMessage } from '../src/main/orchestra'
import { delegationNote, type Candidate } from '../src/main/orchestra/choice'
import { GitClones } from '../src/main/projects/git'
import { Rules } from '../src/main/rules'
import { cleanupPreview, cleanupSessions } from '../src/main/store/cleanup'
import { saveSetting } from '../src/main/store/settings'
import { setSessionService } from '../src/main/transcript/sessions'
const claudeSessionPath = (home: string, cwd: string, id: string) => path.join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`)
import { WindowRoles } from '../src/main/window'
import { log } from '../src/main/log'
import { events } from '../src/main/events'
import { fixture, waitFor } from './fakes'

test('empty usage cannot replace a good cache or crash delegation', async () => {
  const f = fixture()
  try {
    const accounts = new Accounts(f.db, f.dir, f.adapters), a = await accounts.add('claude')
    const good = { checkedAt: Date.now(), windows: [{ label: 'primary', percent: 70 }] }
    accounts.rememberUsage(a.id, good)
    accounts.rememberUsage(a.id, { checkedAt: Date.now(), windows: [] })
    assert.deepEqual(await accounts.usage(a.id), good)
    const lead: Candidate = { account: { ...a, workerModel: 'default' }, usage: { checkedAt: 0, windows: [] } }
    const other: Candidate = { account: { ...a, id: 'other', workerModel: 'default' }, usage: good }
    assert.equal(delegationNote([lead, other]), undefined)
  } finally { await f.cleanup() }
})

test('cancelling completed tasks preserves their status and finish time', async () => {
  const f = fixture()
  try {
    const service = f.createService(), c = service.create(f.project.id, 'done', 'claude')
    for (const status of ['done', 'error', 'stopped', 'cancelled']) {
      f.db.prepare('INSERT INTO tasks(id,conversation_id,title,files,status,started_at,ended_at) VALUES(?,?,?,\'[]\',?,0,123)').run(status, c.id, status, status)
      await service.orchestra.cancel(c.id, status)
      const task = service.orchestra.status(c.id, status)[0]
      assert.equal(task.status, status); assert.equal(task.ended_at, 123)
    }
    for (const status of ['running', 'question']) {
      f.db.prepare('INSERT INTO tasks(id,conversation_id,title,files,status,started_at) VALUES(?,?,?,\'[]\',?,0)').run(status, c.id, status, status)
      await service.orchestra.cancel(c.id, status)
      const task = service.orchestra.status(c.id, status)[0]
      assert.equal(task.status, 'cancelled'); assert.ok(task.ended_at)
    }
  } finally { await f.cleanup() }
})

for (const failure of ['close', 'persist', 'audit'] as const) test(`worker delivers and finishes despite ${failure} failure`, async t => {
  const f = fixture(), messages: TaskMessage[] = []
  for (const a of Object.values(f.adapters)) a.readUsage = async () => ({ checkedAt: Date.now(), windows: [{ label: 'primary', percent: 10 }] })
  const c = f.createService().create(f.project.id, 'worker', 'claude')
  const runtime = new Orchestra(f.db, f.dir, f.adapters, new Accounts(f.db, f.dir, f.adapters), f.permissions, m => messages.push(m), () => {}, async () => {})
  runtime.lookup = () => ({ cwd: f.cwd, projectId: f.project.id, leadId: c.leadAccountId! })
  const finished: string[] = []
  const off = events.on('task.finished', event => { finished.push(event.taskId) })
  try {
    const { taskIds: [id] } = runtime.dispatch(c.id, [{ title: 'read', prompt: 'read-only', files: [], readOnly: true, worker: 'codex' }])
    {
      await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
      const session = f.adapters.codex.sessions[0]
      if (failure === 'close') session.close = async () => { throw new Error('close failed') }
      if (failure === 'persist') {
        const persist = (runtime as any).persist.bind(runtime)
        t.mock.method(runtime as any, 'persist', (worker: unknown) => {
          if (!(worker as any).busy) throw new Error('persist failed')
          persist(worker)
        })
      }
      if (failure === 'audit') (runtime as any).workers.get(id).task.files = '{invalid json'
      session.emit({ t: 'error', code: 'other', message: 'generation failed' })
    }
    await waitFor(() => messages.length === 1)
    assert.equal(messages[0].task.id, id)
    assert.equal(messages[0].task.status, 'error')
    assert.deepEqual(finished, [id])
    assert.deepEqual(runtime.workingAccounts(), [])
    await assert.doesNotReject(runtime.cancel(c.id, id).catch(e => {
      throw e
    }))
  } finally { off(); await assert.doesNotReject(runtime.close()); await f.cleanup() }
})

test('rule merge write failure keeps backups and does not repeat them', async t => {
  const f = fixture()
  try {
    for (const [folder, name] of [['.claude', 'CLAUDE.md'], ['.codex', 'AGENTS.md']]) {
      fs.mkdirSync(path.join(f.dir, folder)); fs.writeFileSync(path.join(f.dir, folder, name), folder)
    }
    const rules = new Rules(f.db, f.dir, f.dir), write = fs.writeFileSync
    rules.snapshot()
    t.mock.method(fs, 'writeFileSync', (file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (String(file).endsWith('CLAUDE.md')) throw new Error('EPERM')
      return (write as (...a: unknown[]) => void)(file, ...rest)
    })
    assert.throws(() => rules.merge('delete'), /EPERM/)
    assert.equal(rules.snapshot().asked, false)
    assert.equal(fs.readFileSync(path.join(f.dir, '.claude', 'CLAUDE.md'), 'utf8'), '.claude')
    assert.equal(rules.snapshot().backups.length, 2)
    assert.throws(() => rules.merge('delete'), /EPERM/)
    assert.equal(rules.snapshot().backups.length, 2)
  } finally { await f.cleanup() }
})

test('failed clone removes its own partial folder and permits retry', async () => {
  const f = fixture(), children: (EventEmitter & { stderr: PassThrough })[] = []
  const spawn: SpawnCli = () => { const c = Object.assign(new EventEmitter(), { stderr: new PassThrough() }); children.push(c); return c as unknown as ReturnType<SpawnCli> }
  const completed: unknown[] = []
  const git = new GitClones(e => { if (e.done) completed.push(e) }, () => { throw new Error('unexpected registration') }, spawn)
  try {
    git.start('https://host/partial.git', f.dir)
    fs.writeFileSync(path.join(f.dir, 'partial', 'download'), 'partial')
    children[0].emit('close', 1)
    await waitFor(() => completed.length === 1)
    assert.equal(fs.existsSync(path.join(f.dir, 'partial')), false)
    git.start('https://host/partial.git', f.dir); children[1].emit('close', 1)
    await waitFor(() => completed.length === 2)
  } finally { await git.close(); await f.cleanup() }
})

test('bridge decodes Korean after collecting split UTF-8 chunks', async () => {
  const bridge = new Bridge()
  try {
    const server = await bridge.endpoint('lead', (_name, args) => args.url)
    assert.ok('url' in server)
    const payload = Buffer.from(JSON.stringify({ id: 1, method: 'tools/call', params: { name: 'open_url', arguments: { url: '한울' } } }))
    const split = payload.indexOf(Buffer.from('한')) + 1
    const response = new Promise<string>((resolve, reject) => {
      const req = request(server.url, { method: 'POST' }, res => {
        const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      })
      req.on('error', reject); req.write(payload.subarray(0, split))
      setTimeout(() => req.end(payload.subarray(split)), 30)
    })
    assert.equal(JSON.parse(await response).result.content[0].text, '한울')
  } finally { await bridge.close() }
})

test('corrupt fallback and window settings fall back and log without crashing', async t => {
  const f = fixture(), warnings: string[] = []
  try {
    t.mock.method(log, 'warn', (_module: string, message: string) => { warnings.push(message) })
    const file = path.join(f.dir, 'fallback.json'); fs.writeFileSync(file, '{broken')
    assert.doesNotThrow(() => new CodexAdapter(undefined, file))
    saveSetting(f.db, 'window.bounds.basic', '{broken')
    const roles = new WindowRoles(f.db, () => [{ x: 0, y: 0, width: 1920, height: 1080 }])
    const win = { getBounds: () => ({ x: 0, y: 0, width: 400, height: 680 }), setBounds() {}, setMinimumSize() {}, setAlwaysOnTop() {}, unmaximize() {}, isMaximized: () => false, isMinimized: () => false, on() {} }
    assert.doesNotThrow(() => roles.attach(win, 'mini'))
    assert.equal(warnings.length, 2)
  } finally { await f.cleanup() }
})


test('sending text stays outside history until the official echo, and clears on failure', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    let release!: () => void
    f.adapters.codex.opening = new Promise<void>(resolve => { release = resolve })
    const c = service.create(f.project.id, 'sending', 'codex')
    service.send(c.id, 'pending input')
    assert.deepEqual(service.snapshot(c.id).pendingSends, ['pending input'])
    assert.equal(service.snapshot(c.id).messages.length, 0)
    release()
    await waitFor(() => service.snapshot(c.id).messages.some(m => m.text === 'pending input'))
    assert.deepEqual(service.snapshot(c.id).pendingSends, [])
    f.adapters.codex.sessions[0].emit({ t: 'done', text: 'ok' })
    await waitFor(() => !service.snapshot(c.id).active)
    f.adapters.codex.open = async () => { throw new Error('start failed') }
    const failed = service.create(f.project.id, 'failure', 'codex')
    service.send(failed.id, 'cannot send')
    await waitFor(() => !service.snapshot(failed.id).active)
    assert.deepEqual(service.snapshot(failed.id).pendingSends, [])
    assert.ok(service.snapshot(failed.id).messages.some(m => m.text.includes('start failed')))
  } finally { await f.cleanup() }
})

test('finish-step failures (history, settings, tag, touch) still clear active and emit idle and turn.finished', async t => {
  const f = fixture()
  const finished: string[] = []
  const off = events.on('turn.finished', event => { finished.push(event.conversationId) })
  try {
    const service = f.createService(), c = service.create(f.project.id, 'finish', 'claude')
    service.send(c.id, 'hello'); await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const session = f.adapters.claude.sessions[0]
    const fail = async () => { throw new Error('persist failed') }
    for (const name of ['refreshHistory', 'refreshSettings', 'tagIfNeeded', 'touch']) t.mock.method(service as any, name, fail)
    session.emit({ t: 'done', text: 'done' })
    await waitFor(() => f.notifications.some(n => n.event.t === 'idle'))
    assert.equal(service.snapshot(session.sessionId).active, false)
    assert.deepEqual(finished.map(x => service.currentId(x)), [session.sessionId])
    t.mock.restoreAll()
  } finally { off(); await f.cleanup() }
})
