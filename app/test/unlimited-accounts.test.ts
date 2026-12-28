import './helpers/i18n'
// 한도 없는 계정과 한도에 막힌 계정(0.1.24): 공식 값만으로 가르고, 배정 순서·제외·풀림을 확인한다
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { Accounts } from '../src/main/accounts'
import { ClaudeAdapter, claudeBlock, claudeWithoutPlan, initializeLogin } from '../src/main/adapters/claude'
import { CodexAdapter, codexBlock, codexUsage } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'
import type { Account, Adapter, Provider, Usage } from '../src/main/adapters/types'
import { atTeammateStop, chooseWorker, headroom, teamMode, type Candidate } from '../src/main/orchestra/choice'
import { openDb } from '../src/main/store/db'

const now = () => Date.now()
const candidate = (id: string, usage: Partial<Usage>, provider: Provider = 'codex'): Candidate =>
  ({ account: { id, provider, name: id, home: id, workerModel: 'default' }, usage: { windows: [], checkedAt: now(), ...usage } })
const paid = (id: string, percent: number) => candidate(id, { windows: [{ label: '5시간', minutes: 300, percent }] })
const unlimited = (id: string, extra: Partial<Usage> = {}) => candidate(id, { unlimited: true, ...extra })
const row = (c: Candidate) => ({ ...c, login: 'ok' as const })

test('한도 없는 계정은 기본으로 구독 다음, 설정하면 먼저 쓰고 리드와 남은 양을 비교하지 않는다', () => {
  const all = [paid('lead', 0), paid('p', 80), unlimited('u')]
  assert.equal(chooseWorker(all, 'lead', undefined, 100)?.account.id, 'p')
  assert.equal(chooseWorker(all, 'lead', undefined, 100, false, true)?.account.id, 'u')
  assert.equal(chooseWorker([paid('lead', 0), paid('p', 99), unlimited('u')], 'lead')?.account.id, 'u')
  assert.equal(chooseWorker([unlimited('lead'), unlimited('u')], 'lead', undefined, 0)?.account.id, 'u')
  assert.equal(atTeammateStop(unlimited('u').usage, 0), false)
})

test('팀원 모드 계속은 가장 높은 사용률을 비교하고 동률이면 팀원을 고른다', () => {
  const weekly = candidate('weekly', { windows: [
    { label: '5시간', minutes: 300, percent: 10 }, { label: '7일', minutes: 10080, percent: 97 }
  ] })
  const lead = paid('lead', 92)
  const pick = (all: Candidate[]) => chooseWorker(all, 'lead', undefined, 100, true, true, true)?.account.id
  assert.equal(pick([weekly, lead, paid('teammate', 91)]), 'teammate')
  assert.equal(pick([weekly, lead]), 'lead')
  assert.equal(pick([lead, paid('teammate', 92)]), 'teammate')
  const blocked = candidate('blocked', { windows: [{ label: '5시간', percent: 90 }], blocked: { reason: 'limit' } })
  const unavailable = teamMode([row(paid('lead', 99)), row(paid('at-limit', 99)), row(blocked)], 'lead', false)
  assert.equal(unavailable.limit?.canContinue, false)
  assert.deepEqual(unavailable.limit?.accounts, [])
  assert.deepEqual(unavailable.limit?.unavailable?.map(row => row.reason), ['한도 도달', '한도 도달', '한도에 막힘(limit)'])
})

test('한도 없는 팀원만 있어도 팀으로 일하고, 막히면 이유와 함께 빠진다', () => {
  assert.equal(teamMode([row(paid('lead', 0)), row(unlimited('u'))], 'lead', false).solo, false)
  const blocked = unlimited('u', { blocked: { reason: '지출 한도' } })
  assert.equal(headroom(blocked.usage), -1)
  assert.equal(chooseWorker([blocked], 'lead'), undefined)
  assert.deepEqual(teamMode([row(paid('lead', 0)), row(blocked)], 'lead', true).reasons, ['u 한도에 막힘(지출 한도)'])
})

test('Claude 로그인 종류: 실제 CLI가 준 값으로 API 키를 로그아웃으로 보지 않는다', () => {
  const apiKey = { tokenSource: 'none', apiKeySource: 'ANTHROPIC_API_KEY', apiProvider: 'firstParty' }
  assert.equal(initializeLogin(apiKey), 'ok'); assert.equal(claudeWithoutPlan(apiKey), true)
  assert.equal(initializeLogin({ tokenSource: 'none', apiProvider: 'firstParty' }), 'logged_out')
  assert.equal(claudeWithoutPlan({ apiProvider: 'bedrock' }), true)
  assert.equal(claudeWithoutPlan({ tokenSource: 'claude.ai', subscriptionType: 'max', apiProvider: 'firstParty' }), false)
})

test('막힘은 공식 코드로만 정하고 잠깐 몰림은 막힘이 아니다', () => {
  assert.deepEqual(claudeBlock('billing_error', undefined), { reason: '결제·크레딧 문제' })
  assert.deepEqual(claudeBlock('rate_limit', { status: 'rejected', resetsAt: 7 }), { reason: '사용 한도', resetsAt: 7 })
  for (const [error, info] of [['rate_limit', undefined], ['rate_limit', { status: 'allowed' }], ['overloaded', { status: 'rejected' }], [undefined, { status: 'rejected' }]]) assert.equal(claudeBlock(error, info), undefined)
  for (const code of ['usageLimitExceeded', 'apiKeySpendLimitExceeded', 'projectSpendLimitExceeded', 'organizationSpendLimitExceeded', 'gatewaySpendLimitExceeded']) assert.ok(codexBlock(code), code)
  for (const code of ['rateLimitExceeded', 'serverOverloaded', { responseTooManyFailedAttempts: { httpStatusCode: 429 } }, null]) assert.equal(codexBlock(code), undefined)
  assert.deepEqual(codexUsage({ rateLimits: { spendControlReached: true, individualLimit: { resetsAt: 9 } } }).blocked, { reason: '지출 한도', resetsAt: 9 })
  assert.equal(codexUsage({ rateLimits: { rateLimitReachedType: 'workspace_member_credits_depleted' } }).blocked?.reason, '크레딧 부족')
  assert.equal(codexUsage({ rateLimits: { credits: { unlimited: true } } }).unlimited, true)
  assert.equal(codexUsage({ rateLimits: { primary: { usedPercent: 1 }, credits: { unlimited: true } } }).unlimited, undefined)
})

class Child extends EventEmitter {
  pid = undefined; exitCode: number | null = null; signalCode = null
  stdout = new PassThrough(); stderr = new PassThrough(); stdin = new PassThrough()
  sent: any[] = []
  constructor(answer: (m: any, child: Child) => void) {
    super()
    this.stdin.on('data', d => { for (const line of String(d).trim().split('\n')) { const m = JSON.parse(line); this.sent.push(m); answer(m, this) } })
    this.stdin.on('finish', () => this.kill())
  }
  message(m: unknown) { this.stdout.write(JSON.stringify(m) + '\n') }
  kill() { if (this.exitCode === null) { this.exitCode = 0; this.emit('exit', 0); this.emit('close', 0) } return true }
}
const acc = (provider: Provider): Account => ({ id: provider, provider, name: provider, home: path.join(tmpdir(), 'no-such-home') })
function claude(account: unknown, usage: unknown) {
  const children: Child[] = []
  const spawn: SpawnCli = () => {
    const child = new Child((m, c) => {
      const reply = (response: unknown) => c.message({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response } })
      if (m.request?.subtype === 'initialize') reply({ account, models: [] })
      if (m.request?.subtype === 'get_usage') reply(usage)
      if (m.type === 'user') { c.message({ type: 'assistant', error: 'billing_error', message: { content: [] } }); c.message({ type: 'result', is_error: true, result: 'Credit balance is too low' }) }
    })
    children.push(child)
    return child as any
  }
  return { adapter: new ClaudeAdapter(spawn), messages: () => children.flatMap(c => c.sent).filter(m => m.type === 'user').length }
}

test('Claude 사용량: API 키와 창이 빈 구독은 메시지 없이 한도 없음, 못 읽은 구독은 한도 없음이 아니다', { timeout: 20000 }, async () => {
  const empty = { five_hour: null, seven_day: null, extra_usage: { utilization: 40 } }
  for (const [account, usage] of [
    [{ tokenSource: 'none', apiKeySource: 'ANTHROPIC_API_KEY', apiProvider: 'firstParty' }, { rate_limits_available: false, rate_limits: null }],
    [{ apiProvider: 'bedrock' }, { rate_limits_available: false, rate_limits: null }],
    [{ tokenSource: 'claude.ai', apiProvider: 'firstParty' }, { subscription_type: 'enterprise', rate_limits_available: true, rate_limits: empty }]
  ]) {
    const f = claude(account, usage), read = await f.adapter.readUsage(acc('claude'))
    assert.equal(read.unlimited, true); assert.deepEqual(read.windows, []); assert.equal(f.messages(), 0)
  }
  for (const usage of [{ rate_limits_available: false, rate_limits: null }, { rate_limits_available: true, rate_limits: null }]) {
    await assert.rejects(claude({ tokenSource: 'claude.ai', apiProvider: 'firstParty' }, usage).adapter.readUsage(acc('claude')))
  }
})

test('Claude 턴이 결제 오류로 끝나면 오류에 막힘을 싣는다', async () => {
  const { adapter } = claude({ apiProvider: 'firstParty' }, {})
  const session = await adapter.open({ acc: acc('claude'), cwd: tmpdir(), role: 'worker', instructions: '' })
  const events = []
  for await (const event of session.send('일')) events.push(event)
  await session.close()
  const error = events.find(e => e.t === 'error')
  assert.deepEqual(error?.t === 'error' && [error.code, error.blocked], ['limit', { reason: '결제·크레딧 문제' }])
})

test('Codex: 구독이 아니면 한도 없음, 구독인데 조회가 실패하면 모름, 실패한 턴의 공식 코드로 막힘을 읽는다', async () => {
  const codex = (type: string, info: unknown = null) => new CodexAdapter(() => new Child((m, c) => {
    if (m.method === 'initialize') c.message({ id: m.id, result: {} })
    if (m.method === 'account/rateLimits/read') c.message({ id: m.id, error: { code: -32600, message: 'chatgpt authentication required to read rate limits' } })
    if (m.method === 'account/read') c.message({ id: m.id, result: { account: { type } } })
    if (m.method === 'thread/read') c.message({ id: m.id, result: { thread: { turns: [{ error: { codexErrorInfo: 'usageLimitExceeded' } }, { error: { codexErrorInfo: info } }] } } })
  }) as any)
  assert.equal((await codex('apiKey').readUsage(acc('codex'))).unlimited, true)
  await assert.rejects(codex('chatgpt').readUsage(acc('codex')), /chatgpt authentication/)
  assert.deepEqual(await codex('apiKey', 'projectSpendLimitExceeded').failureBlock(acc('codex'), 't'), { reason: '지출 한도' })
  assert.equal(await codex('apiKey', 'rateLimitExceeded').failureBlock(acc('codex'), 't'), undefined)
})

test('막힘은 풀리는 시각·성공·사용량 확인에 풀리고, Codex 구독은 사용량 조회에 맡긴다', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-blocks-')), db = openDb(path.join(dir, 'a.db'))
  try {
    const accounts = new Accounts(db, dir, {} as Record<Provider, Adapter>)
    const { id } = await accounts.add('codex', '팀원')
    accounts.rememberUsage(id, { windows: [], unlimited: true, checkedAt: now() })
    accounts.block(id, { reason: '지출 한도' })
    assert.equal(accounts.knownUsage(id)?.blocked?.reason, '지출 한도')
    assert.equal(accounts.cachedUsage()[0].usage.blocked?.reason, '지출 한도')
    accounts.unblock(id); assert.equal(accounts.knownUsage(id)?.blocked, undefined)
    accounts.block(id, { reason: '사용 한도', resetsAt: now() / 1000 - 1 })
    assert.equal(accounts.knownUsage(id)?.blocked, undefined)
    accounts.rememberUsage(id, { windows: [{ label: '5시간', minutes: 300, percent: 100 }], checkedAt: now() + 1 })
    accounts.block(id, { reason: '사용 한도' })
    assert.equal(accounts.knownUsage(id)?.blocked, undefined)
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }) }
})
