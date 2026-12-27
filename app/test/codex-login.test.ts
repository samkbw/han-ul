import './helpers/i18n'
// 공식 app-server 로그인(account/login/start → authUrl → account/login/completed)을 가짜 app-server로 확인한다.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { CodexAdapter } from '../src/main/adapters/codex'
import { codexErrorCode } from '../src/main/adapters/codex'
import { claudeErrorCode } from '../src/main/adapters/claude'
import { aiError } from '../src/main/adapters/process'
import type { Account } from '../src/main/adapters/types'

class FakeServer extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); stdin = new PassThrough()
  exitCode: number | null = null; signalCode = null; pid = undefined
  calls: any[] = []
  constructor(onCall: (m: any, s: FakeServer) => void) {
    super()
    this.stdin.on('data', d => String(d).split('\n').filter(Boolean).forEach(line => { const m = JSON.parse(line); this.calls.push(m); onCall(m, this) }))
  }
  send(m: unknown) { this.stdout.write(JSON.stringify(m) + '\n') }
  kill() { if (this.exitCode === null) { this.exitCode = 0; this.emit('exit', 0) }; return true }
}
const acc: Account = { id: 'c1', provider: 'codex', name: 'c', home: 'C:/tmp/codex-home' } as Account

function setup(complete?: (m: any, s: FakeServer) => void) {
  const servers: FakeServer[] = []; const opened: string[] = []; const homes: unknown[] = []
  const adapter = new CodexAdapter(((_bin: string, _args: string[], a?: Account) => {
    homes.push(a?.home)
    const s = new FakeServer((m, s) => {
      if (m.method === 'initialize') s.send({ id: m.id, result: { userAgent: 'codex/0.172.0' } })
      if (m.method === 'account/login/start') { s.send({ id: m.id, result: { type: 'chatgpt', loginId: 'L1', authUrl: 'https://auth.example/x' } }); complete?.(m, s) }
      if (m.method === 'thread/start') s.send({ id: m.id, result: { thread: { id: 'T1' } } })
      if (m.method === 'account/login/cancel') s.send({ id: m.id, result: { status: 'canceled' } })
    })
    servers.push(s); return s as any
  }) as any, undefined, undefined, async url => { opened.push(url) })
  return { adapter, servers, opened, homes }
}

test('codex login: opens official authUrl and resolves on success', async () => {
  const { adapter, servers, opened, homes } = setup((_m, s) => setTimeout(() => s.send({ method: 'account/login/completed', params: { loginId: 'L1', success: true } }), 10))
  await adapter.login(acc)
  assert.deepEqual(opened, ['https://auth.example/x'])
  assert.equal(homes[0], acc.home)
  assert.deepEqual(servers[0].calls.find(c => c.method === 'account/login/start').params, { type: 'chatgpt' })
  assert.notEqual(servers[0].exitCode, null)
})

test('codex login: only a session on its own server opened before the login needs reopening', async () => {
  const { adapter } = setup((_m, s) => s.send({ method: 'account/login/completed', params: { loginId: 'L1', success: true } }))
  const open = () => adapter.open({ acc, cwd: '.', role: 'lead' } as Parameters<typeof adapter.open>[0])
  const before = await open()
  assert.equal(before.loginChanged?.(), false)
  await adapter.login(acc)
  assert.equal(before.loginChanged?.(), true)
  assert.equal(before.alive?.(), true)
  const after = await open()
  assert.equal(after.loginChanged?.(), false)
  await Promise.all([before.close(), after.close()])
})

test('codex login: official error text reaches caller', async () => {
  const { adapter } = setup((_m, s) => setTimeout(() => s.send({ method: 'account/login/completed', params: { loginId: 'L1', success: false, error: 'state mismatch' } }), 10))
  await assert.rejects(adapter.login(acc), /state mismatch/)
})

test('codex login: ignores other loginId, cancel uses account/login/cancel', async () => {
  const { adapter, servers } = setup((_m, s) => s.send({ method: 'account/login/completed', params: { loginId: 'OTHER', success: true } }))
  const run = adapter.login(acc)
  await new Promise(r => setTimeout(r, 30))
  assert.equal(await adapter.cancelLogin(acc), true)
  await assert.rejects(run, /취소/)
  assert.ok(servers[0].calls.some(c => c.method === 'account/login/cancel' && c.params.loginId === 'L1'))
  assert.equal(await adapter.cancelLogin(acc), false)
})

test('login needed comes only from official error values, never from the message text', () => {
  assert.equal(codexErrorCode('unauthorized'), 'not_logged_in')
  assert.equal(codexErrorCode({ httpConnectionFailed: { httpStatusCode: 401 } }), 'not_logged_in')
  assert.equal(codexErrorCode({ httpConnectionFailed: { httpStatusCode: 503 } }), 'process')
  assert.equal(codexErrorCode('modelNotFound'), 'model')
  assert.equal(codexErrorCode(null), 'process')
  assert.equal(claudeErrorCode('authentication_failed'), 'not_logged_in')
  assert.equal(claudeErrorCode(undefined), 'process')
  for (const message of ['ENOENT: no such file src/login.ts', 'MCP server github: authentication required', 'The image model returned bad data']) assert.equal(aiError(message).code, 'process')
})
