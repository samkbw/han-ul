import './helpers/i18n'
// 계정·명령·크기: 로그인 정보 읽기·가리기, 연결 끊기·계정 지우기(가짜 도구), '/' 명령 목록, 칸 폭
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { Adapter } from '../src/main/adapters/types'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { isDefaultHome, maskSecret, parseClaudeStatus, parseCodexStatus } from '../src/main/accounts/loginInfo'
import { Accounts } from '../src/main/accounts'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'
import type { Account } from '../src/main/adapters/types'
import { defaultAccount } from '../src/main/conversation'
import { getPaneWidths, setPaneWidths } from '../src/main/store/settings'
import { clampPanes, DEFAULT_PANES, movePane, PANE_MIN } from '../src/shared/panes'
import { fixture, waitFor } from './fakes'

class FakeChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough()
  exitCode: number | null = null; signalCode: string | null = null
  sent: any[] = []
  onWrite: (message: any) => void = () => undefined
  stdin = new Writable({ write: (chunk, _e, done) => {
    for (const line of String(chunk).trim().split('\n')) { const m = JSON.parse(line); this.sent.push(m); queueMicrotask(() => this.onWrite(m)) }
    done()
  } })
  emitMessage(m: unknown): void { this.stdout.write(JSON.stringify(m) + '\n') }
  exit(code = 0): void { if (this.exitCode !== null) return; this.exitCode = code; this.emit('exit', code, null); this.stdout.end(); this.stderr.end(); this.emit('close', code, null) }
  kill(): boolean { this.exit(); return true }
  asChild(): ChildProcessWithoutNullStreams { return this as unknown as ChildProcessWithoutNullStreams }
}
const fakeHome = (name: string) => path.resolve(__dirname, '../.tmp-test/fake-cli-homes', name)

test('Claude login info shows email, plan and method and never secrets', () => {
  const info = parseClaudeStatus(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'me@example.com', orgName: '내 조직',
    subscriptionType: 'pro', accessToken: 'sk-ant-oat01-SECRETSECRET', apiKey: 'sk-ant-api03-xyz' }), 5)
  assert.deepEqual(info, { loggedIn: true, email: 'me@example.com', plan: 'Pro', method: '구독 로그인(claude.ai)', subscription: true, org: '내 조직', checkedAt: 5 })
  assert.ok(!JSON.stringify(info).includes('SECRET'))
  assert.equal(parseClaudeStatus('{"loggedIn":false}').loggedIn, false)
  assert.equal(parseClaudeStatus('{"loggedIn":true,"authMethod":"console"}').method, 'API 사용(Anthropic Console)')
  assert.equal(parseClaudeStatus('Not logged in').loggedIn, false)
})

test('Codex login info combines login status with account/read and masks keys', () => {
  const info = parseCodexStatus({ account: { type: 'chatgpt', email: 'a@b.c', planType: 'plus', workspaceName: null } }, undefined, 1)
  assert.deepEqual(info, { loggedIn: true, email: 'a@b.c', plan: 'Plus', method: 'ChatGPT 구독 로그인', subscription: true, org: undefined, note: undefined, checkedAt: 1 })
  const key = parseCodexStatus({ account: { type: 'apiKey' } })
  assert.equal(key.method, 'API 키'); assert.ok(!JSON.stringify(key).includes('abcdef123456'))
  const out = parseCodexStatus({ account: null })
  assert.equal(out.loggedIn, false); assert.equal(out.note, 'Not logged in')
  assert.equal(maskSecret('key sk-ant-api03-AAAA and eyJhbGciOi.eyJzdWIiOjF9.sig and 0123456789abcdef0123456789abcdefXYZ'), 'key sk-•••• and •••• and ••••')
  assert.equal(maskSecret('me@example.com'), 'me@example.com')
})

test('official status and logout commands run with each account home and the default home is detected', async () => {
  const runs: { bin: string; args: string[]; home?: string }[] = []
  const spawn: SpawnCli = (bin, args, acc) => {
    runs.push({ bin, args, home: acc?.home })
    const child = new FakeChild()
    child.onWrite = m => { if (m.method === 'initialize') child.emitMessage({ id: m.id, result: {} }); if (m.method === 'account/read') child.emitMessage({ id: m.id, result: { account: { type: 'chatgpt', email: 'x@y.z', planType: 'pro' } } }) }
    queueMicrotask(() => {
      if (args[0] === 'app-server') return
      child.stdout.write(args.join(' ') === 'auth status --json' ? '{"loggedIn":true,"email":"c@d.e"}' : args.join(' ') === 'login status' ? 'Logged in using ChatGPT' : '')
      child.exit(0)
    })
    return child.asChild()
  }
  const claudeAcc: Account = { id: 'c', provider: 'claude', name: 'C', home: fakeHome('claude-extra') }
  const codexAcc: Account = { id: 'x', provider: 'codex', name: 'X', home: fakeHome('codex-extra') }
  const claude = new ClaudeAdapter(spawn), codex = new CodexAdapter(spawn)
  assert.equal((await claude.loginInfo(claudeAcc)).email, 'c@d.e')
  assert.equal((await codex.loginInfo(codexAcc)).plan, 'Pro')
  await claude.logout(claudeAcc); await codex.logout(codexAcc)
  assert.deepEqual(runs.filter(r => r.args[0] !== 'app-server').map(r => `${r.bin} ${r.args.join(' ')} @${path.basename(r.home!)}`), [
    'claude auth status --json @claude-extra', 'claude auth logout @claude-extra', 'codex logout @codex-extra'])
  assert.equal(runs.filter(r => r.args[0] === 'app-server').length, 1)
  assert.equal(isDefaultHome({ provider: 'claude', home: path.join(homedir(), '.claude') }), true)
  assert.equal(isDefaultHome({ provider: 'codex', home: path.join(homedir(), '.CODEX') }), true)
  assert.equal(isDefaultHome({ provider: 'claude', home: fakeHome('x') }), false)
})

test('default account logout needs confirmation; sessions close before logout; delete only added accounts', async () => {
  const f = fixture()
  try {
    const order: string[] = []
    const logouts: string[] = []
    for (const a of Object.values(f.adapters)) Object.assign(a, { logout: async (acc: Account) => { order.push(`logout ${acc.id}`); logouts.push(acc.home) } })
    const accounts = new Accounts(f.db, f.dir, f.adapters)
    accounts.closeSessions = async id => { order.push(`close ${id}`) }
    const asked: string[] = []
    let answer = false
    accounts.confirm = async message => { asked.push(message); return answer }
    const main = defaultAccount(f.db, 'claude')
    // 기본 계정: 확인 창에서 취소하면 아무것도 실행하지 않는다
    assert.equal(await accounts.logout(main.id), false)
    assert.match(asked[0], /이 PC의 Claude 로그인이 끊깁니다\. VS Code·터미널 등 다른 곳에서도 로그아웃됩니다\. 계속할까요\?/)
    assert.deepEqual(order, [])
    answer = true
    assert.equal(await accounts.logout(main.id), true)
    assert.deepEqual(order, [`close ${main.id}`, `logout ${main.id}`])
    // 기본 계정은 지울 수 없고, 홈 폴더(~/.claude)는 건드리지 않는다
    await assert.rejects(accounts.remove(main.id), /기본 계정은 지울 수 없습니다/)
    // 추가 계정: 확인 없이 연결 끊기, 계정을 지워도 대화 기록은 남긴다
    const extra = await accounts.add('codex')
    const history = path.join(extra.home, 'sessions', 'chat.jsonl')
    mkdirSync(path.dirname(history), { recursive: true })
    writeFileSync(history, '{}')
    asked.length = 0; order.length = 0
    assert.equal(await accounts.logout(extra.id), true)
    assert.equal(asked.length, 0)
    assert.ok(existsSync(extra.home))
    answer = false
    assert.equal(await accounts.remove(extra.id), false)
    // 연결을 끊지 못하면 지우지 않고 이유를 알린다
    answer = true
    const logout = (f.adapters.codex as Adapter).logout
    Object.assign(f.adapters.codex, { logout: async () => { throw new Error('broken') } })
    await assert.rejects(accounts.remove(extra.id), /연결을 끊지 못해 계정을 제거하지 않았습니다\. broken/)
    assert.equal(accounts.get(extra.id).id, extra.id)
    Object.assign(f.adapters.codex, { logout })
    order.length = 0
    assert.equal(await accounts.remove(extra.id), true)
    assert.deepEqual(order, [`close ${extra.id}`, `logout ${extra.id}`])
    assert.equal(readFileSync(history, 'utf8'), '{}')
    assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE id=?').get(extra.id) as { n: number }).n, 0)
    // 추가 계정의 home이 앱 폴더 밖이면 그 폴더는 지우지 않는다
    const outside = fakeHome('outside-home'); mkdirSync(outside, { recursive: true }); writeFileSync(path.join(outside, 'keep.txt'), 'x')
    f.db.prepare("INSERT INTO accounts(id,provider,name,home) VALUES('o','claude','밖',?)").run(outside)
    assert.equal(await accounts.remove('o'), true)
    assert.ok(existsSync(path.join(outside, 'keep.txt')))
    await rm(outside, { recursive: true, force: true })
    // 공식 도구가 없으면 로그인 정보가 남을 수 있다고 묻고, 로그아웃 없이 목록에서 뺀다
    const noTool = await accounts.add('codex'), check = f.adapters.codex.checkInstalled
    Object.assign(f.adapters.codex, { checkInstalled: async () => ({ installed: false }) })
    asked.length = 0; order.length = 0; answer = false
    assert.equal(await accounts.remove(noTool.id), false)
    assert.match(asked[0], /Codex을\(를\) 실행할 수 없어 로그아웃하지 못합니다.*로그인 정보가 이 PC에 남을 수 있습니다/)
    answer = true
    assert.equal(await accounts.remove(noTool.id), true)
    assert.deepEqual(order, [`close ${noTool.id}`])
    Object.assign(f.adapters.codex, { checkInstalled: check })
    // 목록은 기본 계정 먼저
    await accounts.add('claude')
    const list = await accounts.list()
    assert.deepEqual(list.map(r => r.isDefault), [true, true, false])
  } finally { await f.cleanup() }
})

test('Claude lead session asks for its start information and reports commands per account and folder', async () => {
  const child = new FakeChild()
  child.onWrite = m => {
    if (m.type === 'control_request' && m.request?.subtype === 'initialize') child.emitMessage({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [{ name: 'review', description: 'r' }] } } })
  }
  const adapter = new ClaudeAdapter(() => child.asChild())
  const seen: [string, string, string[]][] = []
  adapter.onCommands = (acc, cwd, list) => seen.push([acc.id, cwd, list.map(c => c.name)])
  const acc: Account = { id: 'lead-acc', provider: 'claude', name: 'L', home: fakeHome('lead') }
  const session = await adapter.open({ acc, cwd: 'C:\\한글', role: 'lead', instructions: '' })
  await waitFor(() => seen.length === 1)
  child.emitMessage({ type: 'system', subtype: 'init', session_id: 's', slash_commands: ['compact'], skills: [] })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(seen, [['lead-acc', 'C:\\한글', ['review']]])
  assert.equal(child.sent[0].request.subtype, 'initialize')
  await session.close()
  // 워커 세션은 묻지 않는다
  const worker = new FakeChild()
  const w = await new ClaudeAdapter(() => worker.asChild()).open({ acc, cwd: 'C:\\한글', role: 'worker', instructions: '' })
  assert.equal(worker.sent.length, 0)
  await w.close()
})

test('pane widths are clamped, keep the editor minimum and are saved in settings', () => {
  assert.deepEqual(clampPanes(null), DEFAULT_PANES)
  assert.deepEqual(clampPanes({ sidebar: 10, chat: 99999 }), { sidebar: PANE_MIN.sidebar, chat: 4000 })
  assert.deepEqual(clampPanes({ sidebar: 'x' as unknown as number, chat: NaN }), DEFAULT_PANES)
  const fit = clampPanes({ sidebar: 500, chat: 800 }, 1200)
  assert.equal(fit.sidebar + fit.chat + PANE_MIN.editor, 1200); assert.equal(fit.chat, 380)
  assert.deepEqual(movePane(DEFAULT_PANES, 'sidebar', 40), { sidebar: 300, chat: 380 })
  assert.deepEqual(movePane(DEFAULT_PANES, 'chat', 40), { sidebar: 260, chat: 340 })
  const f = fixture()
  try {
    assert.deepEqual(getPaneWidths(f.db), DEFAULT_PANES)
    assert.deepEqual(setPaneWidths(f.db, { sidebar: 300, chat: 5000 }), { sidebar: 300, chat: 4000 })
    assert.deepEqual(getPaneWidths(f.db), { sidebar: 300, chat: 4000 })
    f.db.prepare("UPDATE settings SET value='{broken' WHERE key='paneWidths'").run()
    assert.deepEqual(getPaneWidths(f.db), DEFAULT_PANES)
  } finally { void f.cleanup() }
})
