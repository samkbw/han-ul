import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Adapter } from '../src/main/adapters/types'
import type { ProviderStatus } from '../src/shared/ipc-types'
import { fixture, waitFor } from './fakes'

test('provider checks and independent steps run in parallel; fast status arrives first', async () => {
  const f = fixture()
  try {
    for (const [provider, ms] of [['claude', 80], ['codex', 240]] as const) {
      const adapter: Adapter = f.adapters[provider]
      adapter.checkInstalled = async () => { await delay(ms); return { installed: true } }
      adapter.loginStatus = async () => { await delay(ms); return 'ok' }
      adapter.listModels = async () => { await delay(ms); return ['account-model'] }
      adapter.listEfforts = async () => { await delay(ms); return ['default', 'high'] }
    }
    const service = f.createService()
    const published: ProviderStatus[] = []
    service.onStatusChanged = status => published.push(status)
    assert.ok(service.status().every(s => s.checking))
    const start = performance.now()
    const checking = service.refreshStatus()
    await waitFor(() => published.some(s => s.provider === 'claude' && !s.checking))
    assert.equal(service.status().find(s => s.provider === 'codex')?.checking, true)
    assert.deepEqual((await service.models('claude')).models, ['default', 'account-model'])
    assert.deepEqual(await service.efforts('claude'), ['default', 'high'])
    const fast = published.find(s => s.provider === 'claude' && !s.checking)!
    assert.deepEqual(fast.models?.models, ['default', 'account-model'])
    assert.deepEqual(fast.efforts, ['default', 'high'])
    await checking
    const elapsed = performance.now() - start
    assert.ok(elapsed >= 450 && elapsed < 800, `parallel total ${elapsed}ms; sequential steps/providers would take 1280ms`)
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
