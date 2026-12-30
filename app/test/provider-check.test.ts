import './helpers/i18n'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { log } from '../src/main/log'
import { teamMode } from '../src/main/orchestra/choice'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import { resolveCli, type SpawnCli } from '../src/main/adapters/process'
import type { Account } from '../src/main/adapters/types'
import { defaultAccount } from '../src/main/conversation'
import { fixture } from './fakes'

class Child extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode = null
  receive: (m: any) => void = () => undefined
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    const message = JSON.parse(String(chunk))
    queueMicrotask(() => this.receive(message))
    done()
  } })
  message(m: unknown) { this.stdout.write(JSON.stringify(m) + '\n') }
  kill() { this.exitCode = 0; this.emit('exit', 0); this.stdout.end(); this.stderr.end(); this.emit('close', 0); return true }
  asChild() { return this as unknown as ChildProcessWithoutNullStreams }
}

const account = (provider: 'claude' | 'codex'): Account => ({ id: provider, provider, name: 'test', home: 'C:/fixture' })

test('hidden and terminal npm launches prefer the native binary and retain package environment', { skip: process.platform !== 'win32' }, () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'hanul-native-'))
  try {
    const root = path.join(directory, 'node_modules', '@openai', 'codex')
    const vendor = path.join(root, 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin')
    mkdirSync(vendor, { recursive: true })
    writeFileSync(path.join(directory, 'codex.cmd'), '@"%~dp0/node_modules/@openai/codex/bin/codex.js" %*')
    const exe = path.join(vendor, 'codex.exe')
    writeFileSync(exe, '')
    for (const hidden of [true, false]) {
      const resolved = resolveCli('codex', ['app-server'], { PATH: directory }, hidden)
      assert.equal(resolved.executable, exe)
      assert.deepEqual(resolved.args, ['app-server'])
      assert.equal(resolved.env.CODEX_MANAGED_PACKAGE_ROOT, root)
      assert.equal(resolved.env.CODEX_MANAGED_BY_NPM, '1')
      assert.equal(resolved.env.ELECTRON_RUN_AS_NODE, undefined)
    }
    rmSync(exe)
    const fallback = resolveCli('codex', ['app-server'], { PATH: directory })
    assert.equal(fallback.executable, process.execPath)
    assert.equal(fallback.env.ELECTRON_RUN_AS_NODE, '1')
    assert.equal(fallback.args[0], '-e')
    assert.match(fallback.args[1], /AttachConsole/)
    assert.equal(fallback.args.at(-1), 'app-server')
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

function probe(provider: 'claude' | 'codex', loggedIn = true, modelError = false) {
  const launches: string[][] = [], methods: string[] = []
  const spawn: SpawnCli = (_bin, args) => {
    launches.push(args)
    const child = new Child()
    if (args[0] === 'auth') queueMicrotask(() => {
      child.stdout.write(JSON.stringify({ loggedIn })); child.kill()
    })
    else child.receive = m => {
      if (provider === 'claude') child.message({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: { claude_code_version: '2.1.331', account: loggedIn ? { email: 'a@b.c', subscriptionType: 'Claude Pro', apiProvider: 'firstParty' } : { tokenSource: 'none', apiProvider: 'firstParty' }, models: [{ value: 'default', resolvedModel: 'm-1', displayName: 'Default', supportedEffortLevels: ['low', 'high'] }, { value: 'm-2', resolvedModel: 'm-2', displayName: 'M2' }] } } })
      else if (m.id !== undefined) {
        methods.push(m.method)
        if (m.method === 'model/list' && modelError) child.message({ id: m.id, error: { message: 'catalog failed' } })
        else child.message({ id: m.id, result: m.method === 'initialize' ? { userAgent: 'han-ul/0.170.0 (Windows)' }
          : m.method === 'account/read' ? { account: loggedIn ? { type: 'chatgpt', email: 'a@b.c', planType: 'pro' } : null }
          : { data: [{ model: 'test', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'high' }], inputModalities: ['text', 'image'] }, { model: 'hidden', hidden: true }], nextCursor: null } })
      }
    }
    return child.asChild()
  }
  return { adapter: provider === 'claude' ? new ClaudeAdapter(spawn) : new CodexAdapter(spawn), launches, methods }
}

for (const provider of ['claude', 'codex'] as const) {
  test(`${provider} combined check keeps version, login, models and efforts with 1 spawn`, async () => {
    const { adapter, launches, methods } = probe(provider)
    const f = fixture()
    try {
      Object.assign(f.adapters[provider], { check: adapter.check.bind(adapter) })
      const service = f.createService()
      await service.refreshStatus(provider)
      const status = service.status().find(s => s.provider === provider)!
      assert.equal(status.installed, true)
      assert.equal(status.login, 'ok')
      assert.equal(status.checking, false)
      assert.equal(status.version, provider === 'codex' ? 'codex-cli 0.170.0' : '2.1.331 (Claude Code)')
      assert.deepEqual(status.models?.models, provider === 'codex' ? ['default', 'test'] : ['default', 'm-2'])
      assert.deepEqual(status.efforts, provider === 'codex' ? ['default', 'high'] : ['default', 'low', 'high'])
      const checked = defaultAccount(f.db, provider)
      await Promise.all([adapter.checkInstalled(), adapter.listModels(checked), adapter.listEfforts(checked)])
      assert.equal(launches.length, 1, '확인한 계정의 모델·노력 수준은 다시 띄우지 않는다')
      if (provider === 'codex') assert.deepEqual(methods, ['initialize', 'account/read', 'model/list'])
      await service.refreshStatus(provider)
      assert.equal(launches.length, 2, 'refresh reads authentication again')
    } finally { await f.cleanup() }
  })
  test(`${provider} combined check preserves logged-out state`, async () => {
    const { adapter, launches, methods } = probe(provider, false)
    const status = await adapter.check(account(provider))
    assert.equal(status.installed, true)
    assert.equal(status.login, 'logged_out')
    assert.equal(status.models, undefined)
    assert.equal(launches.length, 1)
    assert.ok(!methods.includes('model/list'))
  })
}

test('Codex catalog failure retains installed and login state with one spawn', async () => {
  const { adapter, launches } = probe('codex', true, true)
  const result = await adapter.check(account('codex'))
  assert.equal(result.installed, true)
  assert.equal(result.login, 'ok')
  assert.equal(result.models, undefined)
  assert.equal(launches.length, 1)
})

for (const provider of ['claude', 'codex'] as const) {
  test(`${provider} missing executable finishes as not installed without unhandled process errors`, async () => {
    const launches: string[][] = []
    const spawn: SpawnCli = (_bin, args) => {
      launches.push(args)
      const child = new Child()
      queueMicrotask(() => child.emit('error', Object.assign(new Error('not found'), { code: 'ENOENT' })))
      return child.asChild()
    }
    const adapter = provider === 'claude' ? new ClaudeAdapter(spawn) : new CodexAdapter(spawn)
    assert.deepEqual(await adapter.check(account(provider)), { installed: false, login: 'logged_out' })
    assert.equal(launches.length, 1)
  })
}


test('Claude usage sessions leave model selection to the account configuration', async () => {
  const { adapter, launches } = probe('claude')
  const open = adapter.open.bind(adapter)
  adapter.open = async options => {
    const session = await open(options)
    session.send = async function* () { yield { t: 'error' as const, code: 'process' as const, message: 'usage fixture complete' } }
    return session
  }
  await assert.rejects(adapter.readUsage(account('claude')), /usage fixture complete/)
  // 메시지 없는 공식 조회로 못 읽었을 때만 메시지용 실행이 하나 더 뜬다
  assert.equal(launches.length, 2)
  assert.ok(launches.every(args => !args.includes('--model')))
})


test('Codex model logs separate the catalog total from hidden models', async () => {
  const messages: string[] = []
  const original = log.info
  log.info = (module, message) => { if (module === 'codex') messages.push(message) }
  try {
    await probe('codex').adapter.check(account('codex'))
    assert.ok(messages.some(message => message === 'model list from model/list: 2 total, 1 hidden'))
  } finally { log.info = original }
})

test('Codex catalog is kept per account and a failed catalog is read again', async () => {
  const ok = probe('codex')
  await ok.adapter.check(account('codex'))
  await ok.adapter.listModels(account('codex'))
  assert.equal(ok.launches.length, 1, '같은 계정은 다시 띄우지 않는다')
  await ok.adapter.listModels({ ...account('codex'), id: 'other', home: 'C:/other' })
  assert.equal(ok.launches.length, 2, '다른 계정은 따로 읽는다')
  const failed = probe('codex', true, true)
  await failed.adapter.check(account('codex'))
  await assert.rejects(failed.adapter.listModels(account('codex')), /catalog failed/)
  assert.equal(failed.launches.length, 2, '실패한 목록은 기억하지 않고 다시 읽는다')
})

function usageProbe(usageAnswer: 'ok' | 'error' | 'silent') {
  const launches: string[][] = [], subtypes: string[] = []
  const spawn: SpawnCli = (_bin, args) => {
    launches.push(args)
    const child = new Child()
    child.receive = m => {
      const subtype = m.request?.subtype
      if (subtype) subtypes.push(subtype)
      if (subtype === 'initialize') child.message({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: { claude_code_version: '2.1.331', account: { email: 'a@b.c', apiProvider: 'firstParty' }, models: [{ value: 'default', displayName: 'Default' }] } } })
      else if (subtype === 'get_usage' && usageAnswer === 'ok') child.message({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: { subscription_type: 'pro', rate_limits_available: true,
        rate_limits: { five_hour: { utilization: 33, resets_at: '2026-11-30T04:19:59.770704+00:00' }, seven_day: { utilization: 38, resets_at: null }, seven_day_opus: null, unknown_new: { utilization: null } } } } })
      else if (subtype === 'get_usage' && usageAnswer === 'error') child.message({ type: 'control_response', response: { request_id: m.request_id, subtype: 'error', error: 'Unknown subtype' } })
    }
    return child.asChild()
  }
  return { adapter: new ClaudeAdapter(spawn), launches, subtypes }
}

test('claude check reads plan usage with official get_usage on the same process, no message', async () => {
  const { adapter, launches, subtypes } = usageProbe('ok')
  const result = await adapter.check(account('claude'))
  assert.equal(result.login, 'ok')
  assert.deepEqual(subtypes, ['initialize', 'get_usage'])
  const usage = await adapter.readUsage(account('claude'))
  assert.equal(launches.length, 1, '사용량을 읽으려고 Claude를 더 띄우지 않는다')
  assert.deepEqual(usage.windows, [{ label: 'five_hour', key: 'five_hour', percent: 33, resetsAt: Date.parse('2026-11-30T04:19:59.770704+00:00') / 1000 }, { label: 'seven_day', key: 'seven_day', percent: 38 }])
  assert.equal(usage.plan, 'pro')
})

test('claude readUsage waits for a running check instead of spawning another Claude', async () => {
  const { adapter, launches } = usageProbe('ok')
  const checking = adapter.check(account('claude'))
  const usage = await adapter.readUsage(account('claude'))
  await checking
  assert.equal(launches.length, 1)
  assert.equal(usage.windows.length, 2)
})

for (const answer of ['error', 'silent'] as const) {
  test(`claude check still succeeds when get_usage is gone (${answer})`, { timeout: 20000 }, async () => {
    const { adapter } = usageProbe(answer)
    const result = await adapter.check(account('claude'))
    assert.equal(result.login, 'ok')
    assert.deepEqual(result.models, ['default'])
  })
}

for (const [output, code, expected] of [
  ['{}', 0, 'unknown'], ['timed out', 1, 'unknown'], ['{"loggedIn":false}', 1, 'logged_out']
] as const) test(`Claude status ${output} returns ${expected}`, async () => {
  const adapter = new ClaudeAdapter(() => {
    const child = new Child()
    queueMicrotask(() => { child.stdout.write(output); child.emit('close', code) })
    return child.asChild()
  })
  assert.equal(await adapter.loginStatus(account('claude')), expected)
})

for (const [name, reply, expected] of [
  ['an account/read error', (id: number) => ({ id, error: { message: 'connection lost' } }), 'unknown'],
  ['no account', (id: number) => ({ id, result: { account: null } }), 'logged_out']
] as const) test(`Codex ${name} returns ${expected}`, async () => {
  const adapter = new CodexAdapter(() => {
    const child = new Child()
    Object.assign(child, { pid: 1 })
    child.receive = m => { if (m.id !== undefined) child.message(m.method === 'account/read' ? reply(m.id) : { id: m.id, result: {} }) }
    return child.asChild()
  })
  const { installed, login } = await adapter.check(account('codex'))
  assert.deepEqual({ installed, login }, { installed: true, login: expected })
  assert.equal(await adapter.loginStatus(account('codex')), expected)
  assert.equal((await adapter.loginInfo(account('codex'))).loggedIn, expected === 'unknown' ? null : false)
})

test('an unknown login is excluded from team selection without claiming sign-out', () => {
  const mode = teamMode([{ account: { ...account('claude'), workerModel: 'default' }, login: 'unknown', usage: null }], 'codex', false, 90, 'ai')
  assert.equal(mode.solo, true)
  assert.deepEqual(mode.reasons, ['test sign-in status unknown'])
})
