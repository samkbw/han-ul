import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { setImmediate as drainCallbacks } from 'node:timers/promises'
import type { Adapter } from '../src/main/adapters/types'
import type { ProviderStatus } from '../src/shared/ipc-types'
import { fixture, waitFor } from './fakes'

test('provider checks and independent steps run in parallel; fast status arrives first', async () => {
  const f = fixture()
  try {
    const started = new Set<string>()
    const release = new Map<string, () => void>()
    for (const provider of ['claude', 'codex'] as const) {
      const adapter: Adapter = f.adapters[provider]
      const step = (name: string) => {
        const key = `${provider}:${name}`
        const pending = new Promise<void>(resolve => release.set(key, resolve))
        return async () => { started.add(key); await pending }
      }
      const installed = step('installed'), login = step('login')
      const models = step('models'), efforts = step('efforts')
      adapter.checkInstalled = async () => { await installed(); return { installed: true } }
      adapter.loginStatus = async () => { await login(); return 'ok' }
      adapter.listModels = async () => { await models(); return ['account-model'] }
      adapter.listEfforts = async () => { await efforts(); return ['default', 'high'] }
    }
    const service = f.createService()
    const published: ProviderStatus[] = []
    service.onStatusChanged = status => published.push(status)
    assert.ok(service.status().every(s => s.checking))
    const checking = service.refreshStatus()
    try {
      // 각 단계의 응답을 보내기 전에 두 호출이 모두 시작됐는지 확인한다.
      await drainCallbacks()
      assert.deepEqual(started, new Set(['claude:installed', 'claude:login', 'codex:installed', 'codex:login']))
      for (const provider of ['claude', 'codex']) {
        release.get(`${provider}:installed`)!()
        release.get(`${provider}:login`)!()
        await drainCallbacks()
        assert.ok(started.has(`${provider}:models`))
        assert.ok(started.has(`${provider}:efforts`))
      }
      release.get('claude:models')!()
      release.get('claude:efforts')!()
      await drainCallbacks()
      assert.deepEqual(published.filter(s => !s.checking).map(s => s.provider), ['claude'])
      assert.equal(service.status().find(s => s.provider === 'codex')?.checking, true)
      assert.deepEqual((await service.models('claude')).models, ['default', 'account-model'])
      assert.deepEqual(await service.efforts('claude'), ['default', 'high'])
      const fast = published.find(s => s.provider === 'claude' && !s.checking)!
      assert.deepEqual(fast.models?.models, ['default', 'account-model'])
      assert.deepEqual(fast.efforts, ['default', 'high'])
    } finally {
      for (const finish of release.values()) finish()
      await checking
    }
    assert.deepEqual(published.filter(s => !s.checking).map(s => s.provider), ['claude', 'codex'])
  } finally { await f.cleanup() }
})

test('send during lead check does not wait for the check and proceeds while the other checks', async () => {
  const f = fixture()
  let finishLead!: () => void
  let finishOther!: () => void
  const leadCheck = new Promise<void>(resolve => { finishLead = resolve })
  const otherCheck = new Promise<void>(resolve => { finishOther = resolve })
  try {
    const claude: Adapter = f.adapters.claude
    const codex: Adapter = f.adapters.codex
    // 시작 확인만 지연시키고, 팀원 목록이 따로 읽는 로그인 상태는 응답하게 둔다.
    claude.check = async () => { await leadCheck; return { installed: true, login: 'ok' } }
    codex.check = async () => { await otherCheck; return { installed: true, login: 'ok' } }
    const service = f.createService()
    const checking = service.refreshStatus()
    const conversation = service.create(f.project.id, 'early', 'claude')
    service.send(conversation.id, 'hello')
    await waitFor(() => f.adapters.claude.sessions[0]?.sent.length === 1)
    assert.equal(service.status().find(s => s.provider === 'claude')?.checking, true)
    finishLead()
    assert.equal(service.status().find(s => s.provider === 'codex')?.checking, true)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: 'ok' })
    finishOther()
    await checking
    await waitFor(() => !service.snapshot(conversation.id).active)
  } finally {
    finishLead()
    finishOther()
    await f.cleanup()
  }
})

test('finished logged-out provider reports guidance without waiting for the other provider; refresh publishes again', async () => {
  const f = fixture()
  try {
    f.adapters.claude.loginStatus = async () => 'logged_out'
    const service = f.createService()
    const published: ProviderStatus[] = []
    service.onStatusChanged = status => published.push(status)
    await service.refreshStatus('claude')
    await assert.rejects(service.waitForProvider('claude'), /다시 로그인/)
    assert.equal(service.status().find(s => s.provider === 'codex')?.checking, true)
    f.adapters.claude.loginStatus = async () => 'ok'
    await service.refreshStatus('claude')
    await service.waitForProvider('claude')
    assert.deepEqual(published.map(s => s.checking), [true, false, true, false, true, false]) // 보내기 전 다시 확인 1회 포함
  } finally { await f.cleanup() }
})

test('missing CLI publishes finished status and guidance without probing models or efforts', async () => {
  const f = fixture()
  try {
    let probes = 0
    f.adapters.claude.checkInstalled = async () => { probes++; return { installed: false, version: 'missing' } }
    f.adapters.claude.listModels = async () => { throw new Error('must not probe models') }
    const service = f.createService()
    assert.ok(service.status().every(s => s.checking))
    assert.deepEqual(await service.models('claude'), { models: [] })
    assert.equal(probes, 0, 'reading current state starts no CLI')
    await service.refreshStatus('claude')
    assert.equal(service.status().find(s => s.provider === 'claude')?.checking, false)
    await assert.rejects(service.waitForProvider('claude'), /설치되지 않았습니다/)
  } finally { await f.cleanup() }
})

test('send rechecks login once when startup check failed (slow PC) and proceeds if now logged in', async () => {
  const f = fixture()
  try {
    f.adapters.claude.loginStatus = async () => 'logged_out'
    const service = f.createService()
    await service.refreshStatus('claude')
    f.adapters.claude.loginStatus = async () => 'ok'
    await service.waitForProvider('claude')
    assert.equal(service.status().find(s => s.provider === 'claude')?.login, 'ok')
  } finally { await f.cleanup() }
})

test('unconfirmed Claude login allows sending without another status check', async () => {
  const f = fixture()
  try {
    let checks = 0
    const adapter: Adapter = f.adapters.claude
    adapter.loginStatus = async () => { checks++; return 'unknown' }
    const service = f.createService()
    await service.refreshStatus('claude')
    await service.waitForProvider('claude')
    assert.equal(checks, 1)
    const { id } = service.create(f.project.id, 'unknown login', 'claude')
    service.send(id, 'hello')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: 'ok' })
    await waitFor(() => !service.snapshot(id).active)
  } finally { await f.cleanup() }
})

test('a normally finished answer refreshes an unconfirmed login once and fills the model list', async () => {
  const f = fixture()
  try {
    let checks = 0
    let login: 'unknown' | 'ok' = 'unknown'
    const adapter: Adapter = f.adapters.claude
    // 팀원 목록이 따로 읽는 로그인 상태와 섞이지 않게 시작 확인만 센다
    adapter.check = async () => { checks++; return login === 'ok' ? { installed: true, login, models: ['account-model'], efforts: ['default', 'high'] } : { installed: true, login } }
    const service = f.createService()
    const status = () => service.status().find(s => s.provider === 'claude')!
    await service.refreshStatus('claude')
    assert.deepEqual([status().login, (await service.models('claude')).models], ['unknown', []])
    login = 'ok'
    const { id } = service.create(f.project.id, 'recover', 'claude')
    const answer = async (count: number) => {
      service.send(id, 'hello')
      await waitFor(() => f.adapters.claude.sessions[0]?.sent.length === count)
      assert.equal(checks, count, 'sending does not check the login')
      f.adapters.claude.sessions[0].emit({ t: 'done', text: 'ok' })
      await waitFor(() => !service.snapshot(id).active && status().login === 'ok' && !status().checking)
    }
    await answer(1)
    assert.equal(checks, 2)
    assert.deepEqual([status().models?.models, status().efforts], [['default', 'account-model'], ['default', 'high']])
    await service.checkModel('claude', 'account-model')
    await answer(2)
    assert.equal(checks, 2, 'a confirmed login is not checked again')
  } finally { await f.cleanup() }
})

test('a failed answer or an added account does not refresh an unconfirmed login; the account list does', async () => {
  const f = fixture()
  try {
    let checks = 0
    let login: 'unknown' | 'ok' = 'unknown'
    const adapter: Adapter = f.adapters.claude
    adapter.check = async () => { checks++; return login === 'ok' ? { installed: true, login, models: ['account-model'] } : { installed: true, login } }
    const service = f.createService()
    const { id } = service.create(f.project.id, 'recover', 'claude')
    await service.refreshStatus('claude')
    service.send(id, 'hello')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    f.adapters.claude.sessions[0].emit({ t: 'error', code: 'other', message: 'failed' })
    await waitFor(() => !service.snapshot(id).active)
    login = 'ok'
    const accounts = service['accounts']
    const extra = await accounts.add('claude')
    service.loginConfirmed(extra)
    assert.equal(checks, 1)
    const rows = await accounts.list()
    for (const row of rows) if (row.login === 'ok') service.loginConfirmed(row.account)
    await waitFor(() => service.status().find(s => s.provider === 'claude')?.login === 'ok')
    assert.deepEqual((await service.models('claude')).models, ['default', 'account-model'])
    // 실제 계정 목록 요청이 같은 연결을 쓰는지(IPC 전체는 Electron 없이 만들 수 없다)
    const ipc = readFileSync(path.resolve(__dirname, '../src/main/ipc.ts'), 'utf8')
    assert.match(ipc, /'accounts\.list': async \(\) => \{[^}]*if \(row\.login === 'ok'\) conversations\.loginConfirmed\(row\.account\)/)
  } finally { await f.cleanup() }
})
