import './helpers/i18n'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'
import { elapsedMs, progressReducer } from '../src/renderer/src/progress'
import { bindMenuDismiss } from '../src/renderer/src/menuDismiss'
import { getProject, listProjects, relocateProject } from '../src/main/store/projects'
import { fixture, waitFor } from './fakes'

class Cli extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode = null
  stdin = new Writable({ write: (data, _encoding, done) => {
    const message = JSON.parse(String(data))
    if (message.id !== undefined) queueMicrotask(() => this.stdout.write(JSON.stringify({ id: message.id, result: message.method === 'model/list' ? { data: [{ model: 'test', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }] } : {} }) + '\n'))
    done()
  } })
  kill() { this.exitCode = 0; this.emit('exit', 0); this.stdout.end(); this.stderr.end(); return true }
}

test('provider capability probes share in-flight results and never spawn from a lead send', async () => {
  for (const provider of ['claude', 'codex'] as const) {
    const launches: string[][] = []
    const spawn: SpawnCli = (_bin, args) => {
      launches.push(args)
      const child = new Cli()
      if (args[0] === '--version' || args[0] === '--help') setImmediate(() => {
        child.stdout.write(args[0] === '--help' ? '--effort low medium high\n' : '1.0\n'); child.kill(); child.emit('close', 0)
      })
      return child as unknown as ChildProcessWithoutNullStreams
    }
    const adapter = provider === 'claude' ? new ClaudeAdapter(spawn) : new CodexAdapter(spawn)
    const account = { id: provider, provider, home: 'C:/fixture', name: '시험' }
    await Promise.all([adapter.checkInstalled(), adapter.checkInstalled()])
    // Claude's model list comes only from the initialize answer of check() (covered in provider-check/model-info tests).
    await Promise.all([...(provider === 'codex' ? [adapter.listModels(account), adapter.listModels(account)] : []), adapter.listEfforts(account), adapter.listEfforts(account)])
    assert.equal(launches.filter(a => a[0] === '--version').length, 1)
    assert.equal(launches.filter(a => a[0] === (provider === 'claude' ? '--help' : 'app-server')).length, 1)
    // Sending uses the existing session; capability calls above cannot add another process.
    const f = fixture()
    try {
      const service = f.createService()
      f.adapters[provider].loginStatus = async () => { throw new Error('send must not run an auth probe') }
      f.adapters[provider].readUsage = async () => { throw new Error('send must not run a usage probe') }
      f.adapters[provider].listModels = async () => { throw new Error('send must not run a model probe') }
      const c = service.create(f.project.id, '시험', provider)
      service.warm(c.id); service.warm(c.id)
      service.send(c.id, '안녕')
      await waitFor(() => !!f.adapters[provider].sessions[0]?.sent.length)
      assert.equal(f.adapters[provider].opens.length, 1)
      assert.ok(service.snapshot(c.id).startedAt! <= Date.now())
      f.adapters[provider].sessions[0].emit({ t: 'done', text: '안녕' })
      await waitFor(() => !service.snapshot(c.id).active)
      assert.deepEqual(service.snapshot(c.id).messages.map(m => m.text), ['안녕', '안녕'])
    } finally { await f.cleanup() }
  }
})

test('elapsed time includes the wait between send and first text', () => {
  let cards = progressReducer([], { t: 'begin', id: 'lead', at: 1000, who: '총괄' })
  cards = progressReducer(cards, { t: 'begin', id: 'lead', at: 125000, who: '총괄' })
  cards = progressReducer(cards, { t: 'end', id: 'lead', at: 126000, status: 'done' })
  assert.equal(elapsedMs(cards[0], 200000), 125000)
})

test('missing folders are marked and relocation keeps the project and conversation IDs', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const c = service.create(f.project.id, '유지', 'claude')
    await rm(f.cwd, { recursive: true })
    assert.equal(getProject(f.db, f.project.id)?.missing, true)
    assert.equal(listProjects(f.db)[0].missing, true)
    const next = path.join(f.dir, '다시 선택'); mkdirSync(next)
    assert.equal(relocateProject(f.db, f.project.id, next).missing, false)
    assert.equal(getProject(f.db, f.project.id)?.path, next)
    assert.ok(service.snapshot(c.id))
  } finally { await f.cleanup() }
})

test('deletion stops a running lead, removes cascaded rows and preserves CLI session files', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const c = service.create(f.project.id, '삭제', 'claude')
    const file = path.join(f.dir, 'provider-session.jsonl'); writeFileSync(file, 'keep')
    service.send(c.id, '안녕')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    f.db.prepare("INSERT INTO tasks(id,conversation_id,title,files,status,started_at) VALUES('delete-task',?,'시험','[]','running',?)").run(c.id, Date.now())
    await assert.rejects(service.delete(c.id), /공식 보관/)
    assert.ok(f.adapters.claude.sessions[0].closeCount > 0)
    assert.ok(existsSync(file))
  } finally { await f.cleanup() }
})

test('menu dismissal closes on Escape, outside pointer, user wheel and blur without consuming events', () => {
  const target = new EventTarget()
  let closed = 0, reached = 0
  const off = bindMenuDismiss(target, e => (e as Event & { inside?: boolean }).inside === true, () => { closed++ })
  target.addEventListener('pointerdown', () => reached++)
  const inside = Object.assign(new Event('pointerdown', { cancelable: true }), { inside: true })
  target.dispatchEvent(inside); assert.equal(closed, 0)
  const outside = new Event('pointerdown', { cancelable: true }); target.dispatchEvent(outside)
  assert.equal(outside.defaultPrevented, false); assert.equal(reached, 2); assert.equal(closed, 1)
  target.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))
  // 자동 스크롤(scroll)로는 닫지 않고 사용자가 굴릴 때(wheel)만 닫는다
  target.dispatchEvent(new Event('scroll')); assert.equal(closed, 2)
  target.dispatchEvent(new Event('wheel')); target.dispatchEvent(new Event('blur'))
  assert.equal(closed, 4)
  off(); target.dispatchEvent(new Event('blur')); assert.equal(closed, 4)
})
