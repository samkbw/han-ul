import './helpers/i18n'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Accounts } from '../src/main/accounts'
import type { Adapter, Provider } from '../src/main/adapters/types'
import { leadInstructions, modeSwitchNote, workerRulesSection } from '../src/main/conversation/instructions'
import { Orchestra } from '../src/main/orchestra'
import type { PermissionQueue } from '../src/main/permission'
import { openDb } from '../src/main/store/db'
import { readSetting } from '../src/main/store/settings'

function assertKeepInstruction(text: string, threshold = 90) {
  assert.ok(text.includes(`teammateStopPercent(${threshold}%) for new assignments here`))
  assert.match(text, /The user authorized continued team use/)
  assert.match(text, /99% or higher.*excluded or logged out/)
}

test('팀 계속 쓰기 안내는 설정된 기준을 표시하고 일반 대화에는 기존 규칙을 준다', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-keep-rules-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'worker-rules.md')
  const original = readFileSync(path.resolve(__dirname, '../resources/worker-rules.default.md'), 'utf8')
    .replace('teammateStopPercent: 90', 'teammateStopPercent: 87')
  writeFileSync(file, original)
  const normal = workerRulesSection(dir)
  assert.match(normal, /teammateStopPercent: 87/)
  assert.match(normal, /3\. 팀원의 사용량 중 하나라도 teammateStopPercent 이상이면 새 작업은 맡기지 않고/)
  assert.doesNotMatch(normal, /authorized continued team use/)
  assert.doesNotMatch(modeSwitchNote(dir, false), /authorized continued team use/)
  assertKeepInstruction(leadInstructions(dir, false, true), 87)
  assertKeepInstruction(leadInstructions(dir, true, true), 87)
  for (const solo of [false, true]) {
    for (const keep of [false, true]) {
      assert.match(modeSwitchNote(dir, solo, keep), /replaces only previous team and solo mode instructions, leaving all other instructions unchanged/)
    }
  }
  assert.equal(readFileSync(file, 'utf8'), original)
})

test('MCP의 keep_team 응답과 이후 모드 안내는 저장된 대화별 허가를 따른다', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-keep-tool-'))
  const db = openDb(path.join(dir, 'db.sqlite'))
  const adapters = {} as Record<Provider, Adapter>
  const accounts = new Accounts(db, dir, adapters)
  const orchestra = new Orchestra(db, dir, adapters, accounts, {} as PermissionQueue, () => {}, () => {}, async () => {})
  t.after(async () => {
    await orchestra.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  db.exec(`INSERT INTO accounts(id,provider,name,home) VALUES
    ('lead','claude','리드','h1'), ('worker','codex','팀원','h2'),
    ('excluded','codex','제외','h3'), ('logged-out','codex','로그아웃','h4')`)
  accounts.setTeamExcluded('excluded', true)
  accounts.list = async () => ['lead', 'worker', 'excluded', 'logged-out'].map(id => ({
    account: accounts.get(id), isDefault: true, installed: true, login: id === 'logged-out' ? 'logged_out' : 'ok'
  }))
  let workerUsage = 90
  accounts.usage = async id => ({
    windows: [{ label: 'primary', minutes: 300, percent: id === 'worker' ? workerUsage : 10 }],
    checkedAt: Date.now()
  })
  orchestra.lookup = () => ({ cwd: dir, leadId: 'lead', projectId: 'p' })
  assert.equal(await orchestra.launchMode('kept', 'lead'), true)
  const server = await orchestra.leadServer('kept')
  assert.ok('command' in server)
  const child = spawn(server.command, server.args, { stdio: ['pipe', 'pipe', 'pipe'] })
  const chunks: Buffer[] = []
  const errors: Buffer[] = []
  child.stdout.on('data', chunk => chunks.push(chunk))
  child.stderr.on('data', chunk => errors.push(chunk))
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'keep_team' } }) + '\n')
  assert.equal(await closed, 0, Buffer.concat(errors).toString())
  const { result } = JSON.parse(Buffer.concat(chunks).toString())
  assert.equal(result.isError, undefined)
  assertKeepInstruction(result.content[0].text)
  assert.equal(readSetting(db, 'orchestra.keep.kept'), '1')
  assert.equal((await orchestra.teamMode('kept')).solo, false)
  assert.equal((await orchestra.teamMode('ordinary')).solo, true)
  assert.equal(readSetting(db, 'orchestra.keep.ordinary'), undefined)

  workerUsage = 99
  const solo = await orchestra.leadNote('kept')
  assert.match(solo ?? '', /Switched to solo use/)
  assertKeepInstruction(solo ?? '')
  await assert.rejects(orchestra.call('kept', 'dispatch_tasks', { tasks: [] }), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /팀원 at limit.*제외 excluded.*로그아웃 signed out/)
    assertKeepInstruction(error.message)
    return true
  })
  assertKeepInstruction(await orchestra.call('kept', 'keep_team', {}) as string)

  workerUsage = 90
  const restored = await orchestra.cliNote('kept')
  assert.match(restored ?? '', /replaces only previous team and solo mode instructions/)
  assertKeepInstruction(restored ?? '')
})
