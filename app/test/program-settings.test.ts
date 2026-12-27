import './helpers/i18n'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { ClaudeAdapter, claudeSettings } from '../src/main/adapters/claude'
import { CodexAdapter, codexSettings } from '../src/main/adapters/codex'
import { AccountPrivacySettings } from '../src/main/accounts/privacy'
import { parseSettingsJson } from '../src/main/accounts/permissions'
import type { ProgramSettingsSession } from '../src/shared/ipc-types'
import type { SpawnCli } from '../src/main/adapters/process'
import { accountEnv } from '../src/main/adapters/process'
import { fixture } from './fakes'
import Database from 'better-sqlite3'
import { migrations } from '../src/main/store/migrations'

class Child extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null; signalCode = null
  messages: any[] = []
  model = 'small'; effort = 'low'; fail = false
  config: Record<string, unknown> = {}
  stdin = new Writable({ write: (chunk, _enc, done) => {
    const m = JSON.parse(String(chunk)); this.messages.push(m)
    queueMicrotask(() => {
      if (m.type === 'control_request') {
        const r = m.request
        if (r.subtype === 'set_model') this.model = r.model
        if (r.subtype === 'apply_flag_settings') this.effort = r.settings.effortLevel
        this.stdout.write(JSON.stringify({ type: 'control_response', response: { request_id: m.request_id, subtype: this.fail ? 'error' : 'success', error: 'unsupported', response: r.subtype === 'get_settings' ? { applied: { model: this.model, effort: this.effort } } : {} } }) + '\n')
      } else if (m.type === 'user') {
        this.stdout.write(JSON.stringify({ type: 'result', result: 'config saved' }) + '\n')
      } else if (m.id) {
        let result: unknown = {}
        if (m.method === 'thread/start') result = { thread: { id: 'thread' } }
        if (m.method === 'config/read') result = {
          config: { model: this.model, model_reasoning_effort: this.effort, ...this.config },
          layers: [{ name: { type: 'user' }, version: 'user-version' }]
        }
        if (m.method === 'config/value/write') {
          const { keyPath, value } = m.params
          if (keyPath === 'model') this.model = value
          else if (keyPath === 'model_reasoning_effort') this.effort = value
          else this.config[keyPath.split('.')[0]] = { enabled: value }
          result = { status: 'ok' }
        }
        this.stdout.write(JSON.stringify({ id: m.id, ...(this.fail ? { error: { message: 'unsupported' } } : { result }) }) + '\n')
        if (m.method === 'turn/start') queueMicrotask(() => this.stdout.write(JSON.stringify({ method: 'turn/completed', params: { threadId: 'thread', turn: {} } }) + '\n'))
      }
    }); done()
  } })
  kill() { this.exitCode = 0; this.emit('exit', 0); this.stdout.end(); this.stderr.end(); return true }
}

test('program settings mapping prefers applied values and preserves unset defaults', () => {
  assert.deepEqual(claudeSettings({ applied: { model: 'running', effort: 'high' }, effective: { model: 'saved' } }), { model: 'running', effort: 'high' })
  assert.deepEqual(claudeSettings({ effective: { model: 'saved', effortLevel: 'low' } }), { model: 'saved', effort: 'low' })
  assert.deepEqual(codexSettings({ config: {} }), { model: 'default', effort: 'default' })
  assert.deepEqual(claudeSettings({ applied: { effort: null }, effective: { effortLevel: 'high' } }), { model: 'default', effort: 'default' })
  assert.deepEqual(claudeSettings({}), { model: 'default', effort: 'default' })
})

for (const provider of ['claude', 'codex'] as const) test(`${provider} uses original control requests and the selected account`, async () => {
  const child = new Child(), home = mkdtempSync(path.join(tmpdir(), `hanul-settings-${provider}-`))
  const acc = { id: 'extra', provider, name: 'extra', home }
  const spawn: SpawnCli = (_bin, _args, account) => { assert.equal(account?.home, home); return child as unknown as ChildProcessWithoutNullStreams }
  const adapter = provider === 'claude' ? new ClaudeAdapter(spawn) : new CodexAdapter(spawn)
  const session = await adapter.open({ acc, cwd: '.', role: 'lead', instructions: '' })
  const control = session as typeof session & ProgramSettingsSession
  try {
    assert.equal(accountEnv(acc)[provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'], home)
    assert.deepEqual(await control.readSettings(), { model: 'small', effort: 'low' })
    await control.writeSettings('model', 'new-model')
    await control.writeSettings('effort', 'high')
    assert.deepEqual(await control.readSettings(), { model: 'new-model', effort: 'high' })
    if (provider === 'claude') {
      const requests = child.messages.filter(m => m.type === 'control_request').map(m => m.request)
      assert.ok(requests.some(r => r.subtype === 'set_model' && r.model === 'new-model'))
      assert.ok(requests.some(r => r.subtype === 'update_settings' && r.source === 'userSettings' && r.settings.effortLevel === 'high'))
      assert.ok(requests.some(r => r.subtype === 'apply_flag_settings' && r.settings.effortLevel === 'high'))
      // 모델 저장은 원래 설정 파일에 하고, 대화에는 아무 메시지도 보내지 않는다
      assert.deepEqual(child.messages.filter(m => m.type === 'user'), [])
      const file = path.join(home, 'settings.json')
      assert.equal(parseSettingsJson(readFileSync(file, 'utf8')).model, 'new-model')
      writeFileSync(file, '{\n  "model": "new-model",\n  "other": 1 // keep\n}\n')
      await control.writeSettings('model', 'default')
      assert.match(readFileSync(file, 'utf8'), /"other": 1 \/\/ keep/)
      assert.deepEqual(parseSettingsJson(readFileSync(file, 'utf8')), { other: 1 })
    } else {
      assert.deepEqual(child.messages.filter(m => m.method === 'config/value/write').map(m => m.params), [
        { keyPath: 'model', value: 'new-model', mergeStrategy: 'replace' }, { keyPath: 'model_reasoning_effort', value: 'high', mergeStrategy: 'replace' }
      ])
      assert.ok(child.messages.some(m => m.method === 'config/read' && m.params.includeLayers === true))
      for await (const _event of session.send('tiny synthetic prompt')) {}
      const turn = child.messages.find(m => m.method === 'turn/start')
      assert.equal(turn.params.model, 'new-model')
      assert.equal(turn.params.effort, 'high')
    }
    child.fail = true
    await assert.rejects(control.readSettings(), /unsupported/)
  } finally { await session.close(); rmSync(home, { recursive: true, force: true }) }
})

test('failed original settings reads preserve display and prevent writes', async () => {
  const f = fixture()
  try {
    const service = f.createService(), c = service.create(f.project.id, 'settings', 'claude')
    await service.refreshSettings(c.id)
    await service.setModel(c.id, 'account-model')
    assert.equal(service.snapshot(c.id).model, 'account-model')
    const session = f.adapters.claude.sessions[0]
    session.readSettings = async () => { throw new Error('unknown request') }
    await service.setModel(c.id, 'default')
    assert.equal(session.settings.model, 'account-model')
    assert.equal(service.snapshot(c.id).model, 'account-model')
  } finally { await f.cleanup() }
})

test('Claude privacy round-trips account settings, including externally changed feedback flags', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'hanul-claude-privacy-'))
  const account = { id: 'claude-privacy', provider: 'claude' as const, name: 'Claude', home }
  const settings = new AccountPrivacySettings(new CodexAdapter(), home)
  const file = path.join(home, 'settings.json')
  try {
    assert.deepEqual(await settings.read(account), { analytics: true, errorReporting: true, feedback: true })
    writeFileSync(file, '{\r\n  // Keep this comment\r\n  "env": { "DISABLE_FEEDBACK_COMMAND": "1", "OTHER": "keep" },\r\n  "model": "example"\r\n}\r\n')
    assert.deepEqual(await settings.read(account), { analytics: true, errorReporting: true, feedback: 'mixed' })
    await settings.write(account, 'feedback', false)
    await settings.write(account, 'analytics', false)
    await settings.write(account, 'errorReporting', false)
    assert.deepEqual(await settings.read(account), { analytics: false, errorReporting: false, feedback: false })
    await settings.write(account, 'feedback', true)
    const saved = readFileSync(file, 'utf8')
    assert.match(saved, /\/\/ Keep this comment\r\n/)
    assert.deepEqual(parseSettingsJson(saved), { model: 'example', env: {
      DISABLE_FEEDBACK_COMMAND: '0', CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '0',
      DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', OTHER: 'keep'
    } })
    assert.deepEqual(await settings.read(account), { analytics: false, errorReporting: false, feedback: true })
    writeFileSync(file, '{broken')
    assert.deepEqual(await settings.read(account), {})
    await assert.rejects(settings.write(account, 'analytics', true), /JSON/)
    assert.equal(readFileSync(file, 'utf8'), '{broken')
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('Codex privacy uses account config RPC and hides unavailable values', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'hanul-codex-privacy-'))
  const account = { id: 'codex-privacy', provider: 'codex' as const, name: 'Codex', home }
  const child = new Child()
  const settings = new AccountPrivacySettings(new CodexAdapter((bin, args, acc, cwd) => {
    assert.equal(bin, 'codex')
    assert.deepEqual(args, ['app-server'])
    assert.equal(acc?.home, home)
    assert.equal(cwd, undefined)
    return child as unknown as ChildProcessWithoutNullStreams
  }), home)
  try {
    assert.deepEqual(await settings.read(account), {})
    child.config = { analytics: null, feedback: null }
    assert.deepEqual(await settings.read(account), { feedback: true })
    await assert.rejects(settings.write(account, 'analytics', true), /읽을 수 없습니다/)
    child.config.analytics = { enabled: false }
    await settings.write(account, 'analytics', true)
    await settings.write(account, 'feedback', false)
    assert.deepEqual(await settings.read(account), { analytics: true, feedback: false })
    assert.deepEqual(child.messages.filter(m => m.method === 'config/value/write').map(m => m.params), [
      { keyPath: 'analytics.enabled', value: true, mergeStrategy: 'replace', expectedVersion: 'user-version' },
      { keyPath: 'feedback.enabled', value: false, mergeStrategy: 'replace', expectedVersion: 'user-version' }
    ])
    child.fail = true
    assert.deepEqual(await settings.read(account), {})
  } finally {
    child.kill()
    rmSync(home, { recursive: true, force: true })
  }
})

test('migration clears legacy lead selections and preserves existing account worker settings and references', () => {
  const db = new Database(':memory:')
  try {
    for (const m of migrations.filter(m => m.version < 13)) db.exec(m.sql)
    db.exec("INSERT INTO accounts(id,provider,name,home,worker_effort) VALUES('a','claude','A','home','high'); INSERT INTO projects(id,name,path,created_at,last_opened_at) VALUES('p','P','path',1,1); INSERT INTO conversations(id,project_id,title,lead_account_id,lead_model,effort,created_at,updated_at) VALUES('c','p','C','a','old','low',1,1)")
    db.exec(migrations.find(m => m.version === 13)!.sql)
    assert.deepEqual(db.prepare('SELECT id,lead_account_id,lead_model FROM conversations').get(), { id: 'c', lead_account_id: 'a', lead_model: 'default' })
    assert.equal((db.prepare('SELECT worker_effort FROM accounts').get() as { worker_effort: string }).worker_effort, 'high')
    assert.throws(() => db.prepare('SELECT effort FROM conversations'), /no such column/)
  } finally { db.close() }
})
