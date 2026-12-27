import './helpers/i18n'
// 어댑터가 파일 만들기·고치기를 파일 이벤트로 알리는지 본다 (가짜 CLI 프로세스).
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'
import type { Account, AiEvent, OpenOptions } from '../src/main/adapters/types'

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: string | null = null
  onWrite: (message: any) => void = () => undefined
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    for (const line of String(chunk).trim().split('\n')) { const message = JSON.parse(line); queueMicrotask(() => this.onWrite(message)) }
    done()
  } })
  emitMessage(message: unknown): void { this.stdout.write(JSON.stringify(message) + '\n') }
  exit(code = 0): void { this.exitCode = code; this.emit('exit', code, null); this.stdout.end(); this.stderr.end(); this.emit('close', code, null) }
  kill(): boolean { this.exit(); return true }
  asChild(): ChildProcessWithoutNullStreams { return this as unknown as ChildProcessWithoutNullStreams }
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const collect = async (stream: AsyncIterable<AiEvent>) => { const events: AiEvent[] = []; for await (const event of stream) events.push(event); return events }
const account = (provider: 'claude' | 'codex'): Account => ({ id: 'account', provider, name: '시험', home: `C:\\사용자\\.${provider}` })
const options = (provider: 'claude' | 'codex', extra: Partial<OpenOptions> = {}): OpenOptions => ({ acc: account(provider), cwd: 'C:\\한글 프로젝트', role: 'lead', instructions: 'LEAD rules', ...extra })

test('Claude reports Write/Edit files only after a successful result; Write on an existing file is an edit', async () => {
  const root = path.resolve(__dirname, '../.tmp-test')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(path.join(root, '.claude-files-'))
  try {
    writeFileSync(path.join(dir, 'old.txt'), 'x')
    const child = new FakeChild()
    const session = await new ClaudeAdapter((() => child.asChild()) as SpawnCli).open(options('claude', { cwd: dir }))
    const result = collect(session.send('write')); await tick()
    child.emitMessage({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'a', name: 'Write', input: { file_path: path.join(dir, 'new.txt') } },
      { type: 'tool_use', id: 'b', name: 'Write', input: { file_path: path.join(dir, 'old.txt') } },
      { type: 'tool_use', id: 'c', name: 'Edit', input: { file_path: path.join(dir, 'denied.txt') } },
      { type: 'tool_use', id: 'd', name: 'Read', input: { file_path: path.join(dir, 'old.txt') } }] } })
    child.emitMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a' }, { type: 'tool_result', tool_use_id: 'b' },
      { type: 'tool_result', tool_use_id: 'c', is_error: true }, { type: 'tool_result', tool_use_id: 'd' }] } })
    child.emitMessage({ type: 'result', result: 'ok' })
    assert.deepEqual((await result).filter(e => e.t === 'file'), [{ t: 'file', path: path.join(dir, 'new.txt'), change: 'create' }, { t: 'file', path: path.join(dir, 'old.txt'), change: 'edit' }])
    await session.close()
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('Codex reports completed fileChange items as create/edit/delete and ignores failed ones', async () => {
  const child = new FakeChild()
  child.onWrite = m => {
    if (m.method === 'initialize') child.emitMessage({ id: m.id, result: {} })
    if (m.method === 'thread/start') child.emitMessage({ id: m.id, result: { thread: { id: 'thread-1' } } })
    if (m.method === 'turn/start') child.emitMessage({ id: m.id, result: { turn: { id: 'turn-1' } } })
  }
  const session = await new CodexAdapter((() => child.asChild()) as SpawnCli).open(options('codex'))
  const result = collect(session.send('patch')); await tick()
  child.emitMessage({ method: 'item/completed', params: { item: { id: 'i1', type: 'fileChange', status: 'completed', changes: [
    { path: 'a.txt', kind: { type: 'add' } }, { path: 'b.txt', kind: { type: 'update' } }, { path: 'c.txt', kind: { type: 'delete' } }] } } })
  child.emitMessage({ method: 'item/completed', params: { item: { id: 'i2', type: 'fileChange', status: 'failed', changes: [{ path: 'x.txt', kind: { type: 'add' } }] } } })
  child.emitMessage({ method: 'turn/completed', params: { turn: {} } })
  assert.deepEqual((await result).filter(e => e.t === 'file'), [
    { t: 'file', path: 'a.txt', change: 'create' }, { t: 'file', path: 'b.txt', change: 'edit' }, { t: 'file', path: 'c.txt', change: 'delete' }])
  await session.close()
})
