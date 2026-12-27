import './helpers/i18n'
// 단독 사용·팀원에서 제외 (PLAN 오케스트라): 단독 판단, 단독 지시문, 단독 도구 목록, 팀원 제외 저장
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { teamMode, type TeamAccount } from '../src/main/orchestra/choice'
import { leadInstructions, modeSwitchNote, BASE_INSTRUCTIONS } from '../src/main/conversation/instructions'
import { Bridge, leadTools, workerTools } from '../src/main/bridge'
import { openDb } from '../src/main/store/db'
import { readSetting } from '../src/main/store/settings'
import { readWorkerRules, saveWorkerRules } from '../src/main/orchestra/workerRules'
import { Accounts } from '../src/main/accounts'
import type { Adapter, AiEvent, LeadInput, Provider } from '../src/main/adapters/types'
import { fixture, waitFor } from './fakes'
import { Orchestra } from '../src/main/orchestra'
import { EventQueue } from '../src/main/adapters/process'

for (const unsolicited of [true, false]) {
  test(`Claude ${unsolicited ? 'unsolicited' : 'user'} turn receives the mode change on the next input`, async () => {
    const f = fixture()
    const service = f.createService()
    f.adapters.claude.readUsage = async () => usage(10)
    f.adapters.codex.readUsage = async () => usage(90)
    const queue = new EventQueue()
    let receive!: (stream: AsyncIterable<AiEvent>) => void
    const open = f.adapters.claude.open.bind(f.adapters.claude)
    f.adapters.claude.open = async options => Object.assign(await open(options), {
      onUnsolicited(handler: typeof receive) { receive = handler }
    })
    try {
      const { id } = service.create(f.project.id, 'lead', 'claude')
      service.send(id, 'first')
      await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
      const lead = f.adapters.claude.sessions[0]
      if (unsolicited) {
        lead.emit({ t: 'done', text: 'ok' })
        await waitFor(() => !service.snapshot(id).active)
        receive(queue.read())
        await waitFor(() => service.snapshot(id).active)
      }
      assert.equal((await service.orchestra.setKeepTeam(id, true)).solo, false)
      let input: LeadInput | undefined
      lead.enqueue = async (_text, options) => { input = options }
      await service.send(id, 'next')
      assert.ok(input?.leadNote)
      assert.match(await lead.submitPrompt(input) ?? '', /back on/)
      await service.send(id, 'again')
      assert.equal(await lead.submitPrompt(input), undefined)
    } finally {
      queue.end()
      await f.cleanup()
    }
  })
}

for (const ending of ['done', 'cancelled', 'reverted'] as const) {
  test(`Claude handles a mode change before UserPromptSubmit (${ending})`, async () => {
    const f = fixture()
    const service = f.createService()
    f.adapters.claude.readUsage = async () => usage(10)
    f.adapters.codex.readUsage = async () => usage(90)
    try {
      const { id } = service.create(f.project.id, 'lead', 'claude')
      const send = async (text: string) => {
        service.send(id, text)
        await waitFor(() => f.adapters.claude.sessions.at(-1)?.sent.at(-1) === text)
        return f.adapters.claude.sessions.at(-1)!
      }
      const first = await send('first')
      first.emit({ t: 'done', text: 'ok' })
      await waitFor(() => !service.snapshot(id).active)
      await service.orchestra.setKeepTeam(id, true)
      const pending = await send('pending')
      await waitFor(() => service.snapshot(id).messages.some(m => m.text === 'pending'))
      if (ending === 'reverted') {
        await service.orchestra.setKeepTeam(id, false)
        assert.equal(await pending.submitPrompt(), undefined)
      } else {
        if (ending === 'cancelled') await service.cancel(id)
        else pending.emit({ t: 'done', text: 'ok' })
        await waitFor(() => !service.snapshot(id).active)
        const next = await send('next')
        assert.match(await next.submitPrompt() ?? '', /back on/)
        assert.deepEqual(service.snapshot(id).messages.filter(m => m.role === 'user').map(m => m.text), ['first', 'pending', 'next'])
      }
    } finally { await f.cleanup() }
  })
}

test('재시작 후 첫 일반 메시지에서만 모드 전환을 전달하고 공식 세션별로 기억한다', async () => {
  const f = fixture()
  let service = f.createService()
  let percent = 90
  f.adapters.claude.readUsage = async () => usage(10)
  f.adapters.codex.readUsage = async () => usage(percent)
  try {
    const chat = service.create(f.project.id, 'lead', 'claude')
    const send = async (id: string, text: string) => {
      service.send(id, text)
      await waitFor(() => f.adapters.claude.sessions.at(-1)?.sent.at(-1) === text)
      const session = f.adapters.claude.sessions.at(-1)!
      const note = await session.submitPrompt()
      session.emit({ t: 'done', text: 'ok' })
      await waitFor(() => !service.snapshot(id).active)
      return note
    }
    const restart = async () => {
      await service.close()
      service = f.createService()
      await service.list(f.project.id)
    }
    assert.equal(await send(chat.id, 'first'), undefined)
    const id = service.currentId(chat.id)
    percent = 10
    await restart()
    await service.orchestra.teamMode(id)
    assert.equal(await send(id, '/status'), undefined)
    assert.match(await send(id, 'team') ?? '', /back on/)
    assert.equal(service.snapshot(id).messages.filter(m => m.text.includes('팀 모드로 돌아왔습니다')).length, 1)
    assert.equal(await send(id, 'same'), undefined)
    await restart()
    assert.equal(await send(id, 'still team'), undefined)
    percent = 90
    await restart()
    assert.match(await send(id, 'solo') ?? '', /Switched to solo use/)
    assert.equal(service.snapshot(id).messages.filter(m => m.text.includes('단독 사용으로 바꿨습니다')).length, 1)
    percent = 10
    await restart()
    assert.match(await send(id, 'team again') ?? '', /back on/)
    assert.equal(await send(id, 'last'), undefined)
  } finally { await f.cleanup() }
})

test('기존 대화의 모드가 없으면 CLI에서 한 번만 안내하고 다른 계정과 섞지 않는다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    f.adapters.claude.readUsage = f.adapters.codex.readUsage = async () => usage(10)
    service.accountForLead('claude')
    f.adapters.claude.records.set('old', [{ type: 'user', uuid: 'first', timestamp: new Date().toISOString(), message: { content: 'first' } }])
    await service.list(f.project.id)
    const cli = await service.enterCli('old')
    const hook = (prompt = 'hello') => service.orchestra.bridge.hookExtra({ hook_event_name: 'UserPromptSubmit', session_id: 'old', prompt })
    assert.equal(await hook('/status'), undefined)
    assert.match(JSON.stringify(await hook()), /remains active/)
    assert.equal(await hook(), undefined)
    assert.ok(!service.snapshot('old').messages.some(m => m.text.includes('팀 모드로 돌아왔습니다')))
    const account = new Accounts(f.db, f.dir, f.adapters)
    const other = new Orchestra(f.db, f.dir, f.adapters, account, f.permissions, () => {}, () => {}, async () => {})
    try {
      const leadId = (await account.add('claude', '다른 계정')).id
      assert.notEqual(leadId, cli.account.id)
      other.lookup = () => ({ leadId, cwd: f.cwd, projectId: f.project.id })
      await other.launchMode('old', leadId, false, { provider: 'claude', sessionId: 'old' })
      assert.match(await other.leadNote('old') ?? '', /remains active/)
    } finally { await other.close() }
  } finally { await f.cleanup() }
})

test('다른 기본 계정이 로그아웃 상태인 기존 단독 대화는 안내를 붙이지 않는다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    service.accountForLead('claude')
    f.adapters.codex.loginStatus = async () => 'logged_out'
    f.adapters.claude.records.set('old', [{ type: 'user', uuid: 'first', timestamp: new Date().toISOString(), message: { content: 'first' } }])
    await service.list(f.project.id)
    await service.enterCli('old')
    assert.equal(await service.orchestra.cliNote('old'), undefined)
  } finally { await f.cleanup() }
})

test('Codex 복귀는 새 지시를 적용하고 화면에만 전환을 알린다', async () => {
  const f = fixture()
  let service = f.createService()
  try {
    f.adapters.codex.readUsage = async () => usage(10)
    f.adapters.claude.readUsage = async () => usage(90)
    const chat = service.create(f.project.id, 'lead', 'codex')
    service.send(chat.id, 'first')
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: 'ok' })
    await waitFor(() => !service.snapshot(chat.id).active)
    const id = service.currentId(chat.id)
    await service.close()
    f.adapters.claude.readUsage = async () => usage(10)
    service = f.createService()
    await service.list(f.project.id)
    service.send(id, 'resume')
    await waitFor(() => !!f.adapters.codex.sessions[1]?.sent.length)
    assert.match(f.adapters.codex.opens[1].instructions!, /Your role is LEAD/)
    assert.equal((f.adapters.codex.sessions[1].sendOpts[0] as { note?: string })?.note, undefined)
    assert.equal(service.snapshot(id).messages.filter(m => m.text.includes('팀 모드로 돌아왔습니다')).length, 1)
    f.adapters.codex.sessions[1].emit({ t: 'done', text: 'ok' })
    await waitFor(() => !service.snapshot(id).active)
  } finally { await f.cleanup() }
})

const usage = (percent: number, weekly = 10) => ({ windows: [{ label: 'primary', minutes: 300, percent }, { label: 'secondary', minutes: 10080, percent: weekly }], checkedAt: Date.now() })
const acc = (id: string, name: string, extra: Partial<TeamAccount> & { excluded?: boolean } = {}): TeamAccount =>
  ({ account: { id, provider: 'codex', name, home: id, workerModel: 'default', teamExcluded: extra.excluded }, login: extra.login ?? 'ok', usage: extra.usage === undefined ? usage(10) : extra.usage })
const lead = acc('lead', 'Claude')

test('teammate available → orchestra', () => {
  assert.deepEqual(teamMode([lead, acc('c', 'Codex')], 'lead', false), { solo: false, reasons: [], keep: false, teammateStopPercent: 90, stoppedByUsage: false, autoExcluded: {} })
})
test('no usable teammate → solo with reasons', () => {
  const mode = teamMode([lead, acc('a', 'Codex', { usage: usage(99) }), acc('b', 'Codex2', { excluded: true }), acc('c', 'Codex3', { login: 'logged_out' }), acc('d', 'Codex4', { usage: null }), acc('e', 'Codex5', { usage: usage(90) })], 'lead', false)
  assert.equal(mode.solo, true)
  assert.deepEqual(mode.reasons, ['Codex 한도', 'Codex2 팀원 제외', 'Codex3 로그인 안 됨', 'Codex4 사용량 모름', 'Codex5 사용량 90% 이상'])
  // 자동 제외는 직접 제외(b)와 따로, reasons의 같은 글로
  assert.deepEqual(mode.autoExcluded, { a: 'Codex 한도', c: 'Codex3 로그인 안 됨', d: 'Codex4 사용량 모름', e: 'Codex5 사용량 90% 이상' })
})
test('팀원 배정 중단 기준을 5시간·7일에 따로 적용한다', () => {
  const mode = (fiveHours: number, week: number, stop?: number) =>
    teamMode([lead, acc('c', 'Codex', { usage: usage(fiveHours, week) })], 'lead', false, stop)
  assert.equal(mode(80, 89).solo, false)
  assert.equal(mode(89, 80).solo, false)
  assert.equal(mode(90, 89).stoppedByUsage, true)
  assert.equal(mode(89, 90).stoppedByUsage, true)
  assert.equal(mode(10, 90, 91).solo, false)
  assert.equal(mode(99, 10).stoppedByUsage, false)
})
test('무료 계정(30일 창 하나)도 팀원으로 쓰고 멈춤·한도는 그 창에 적용한다', () => {
  const monthly = (percent: number) => ({ windows: [{ label: '30일', minutes: 43200, percent }], checkedAt: Date.now() })
  assert.equal(teamMode([lead, acc('f', 'Free', { usage: monthly(3) })], 'lead', false).solo, false)
  assert.equal(teamMode([lead, acc('f', 'Free', { usage: monthly(90) })], 'lead', false).stoppedByUsage, true)
  assert.deepEqual(teamMode([lead, acc('f', 'Free', { usage: monthly(99) })], 'lead', false).reasons, ['Free 한도'])
})
test('only lead → solo', () => { assert.deepEqual(teamMode([lead], 'lead', false).reasons, ['다른 계정 없음']) })
test('keep team allows teammates at the stop threshold and excludes unavailable accounts', () => {
  assert.equal(teamMode([lead, acc('e', 'C', { usage: usage(90) })], 'lead', true).solo, false)
  assert.equal(teamMode([lead, acc('a', 'C', { usage: usage(99) }), acc('b', 'D', { excluded: true })], 'lead', true).solo, true)
})
test('solo instructions drop team and delegation guidance', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-solo-'))
  try {
    const solo = leadInstructions(dir, true)
    assert.doesNotMatch(solo, /dispatch_tasks|Teammate rules|LEAD/)
    assert.match(solo, /continue_task/)
    assert.match(solo, /keep_team/)
    assert.ok(leadInstructions(dir, false).startsWith(BASE_INSTRUCTIONS))
    assert.match(modeSwitchNote(dir, false), /dispatch_tasks/)
    assert.match(modeSwitchNote(dir, true), /solo/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
test('bridge lead tool list is fixed (includes delegation tools and keep_team)', async () => {
  for (const name of ['dispatch_tasks', 'wait_task', 'task_status', 'cancel_task', 'continue_task', 'keep_team']) assert.ok(leadTools.some(t => t.name === name), name)
  const bridge = new Bridge()
  const config = await bridge.endpoint('lead', () => 'ok') as { url: string }
  try {
    const tools = ((await (await fetch(config.url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json()) as any).result.tools.map((t: any) => t.name)
    assert.deepEqual(tools, leadTools.map(t => t.name))
  } finally { await bridge.close() }
})
test('team excluded is saved per account (migration 19)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-exclude-'))
  const db = openDb(path.join(dir, 'db.sqlite'))
  try {
    const accounts = new Accounts(db, dir, {} as Record<Provider, Adapter>)
    db.prepare("INSERT INTO accounts(id,provider,name,home) VALUES('x','codex','X','h')").run()
    assert.equal(accounts.get('x').teamExcluded, false)
    accounts.setTeamExcluded('x', true)
    assert.equal(accounts.get('x').teamExcluded, true)
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('팀원 제외를 저장하면 사용량을 기다리던 배정 판단에도 반영된다', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-exclude-pending-'))
  const db = openDb(path.join(dir, 'db.sqlite'))
  const accounts = new Accounts(db, dir, {} as Record<Provider, Adapter>)
  const orchestra = new Orchestra(db, dir, {} as any, accounts, {} as any, () => undefined, () => undefined, async () => {})
  orchestra.lookup = () => ({ cwd: dir, leadId: 'lead', projectId: 'p' })
  try {
    db.exec("INSERT INTO accounts(id,provider,name,home) VALUES('lead','claude','리드','h1'),('other','codex','다른 계정','h2')")
    accounts.list = async () => ['lead', 'other'].map(id => ({ account: accounts.get(id), isDefault: true, installed: true, login: 'ok' }))
    let release!: () => void
    let reading!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const started = new Promise<void>(resolve => { reading = resolve })
    accounts.usage = async id => {
      if (id === 'other') { reading(); await pending }
      return usage(10)
    }
    const dispatch = orchestra.call('conv', 'dispatch_tasks', { tasks: [{ title: '시험', prompt: '시험', files: [], readOnly: true }] })
    await started
    accounts.setTeamExcluded('other', true)
    release()
    await assert.rejects(dispatch, /다른 계정 excluded/)
    accounts.setTeamExcluded('other', false)
    assert.equal((await orchestra.teamMode('conv')).solo, false)
  } finally { await orchestra.close(); db.close(); rmSync(dir, { recursive: true, force: true }) }
})

// ---- 도구 목록 고정: 연결기 · 부를 때 한울이 판단 ----
import { spawn } from 'node:child_process'

const CONNECTOR = path.resolve(__dirname, '../resources/hanul-mcp.cjs')
function connector(discovery: string, key: string) {
  const child = spawn(process.execPath, [CONNECTOR, discovery, key], { stdio: ['pipe', 'pipe', 'pipe'] })
  const lines: any[] = [], waiters: (() => void)[] = []
  let rest = '', stderr = ''
  child.stderr.on('data', d => { stderr += d })
  child.stdout.setEncoding('utf8').on('data', chunk => {
    rest += chunk; let i
    while ((i = rest.indexOf('\n')) >= 0) { const line = rest.slice(0, i).trim(); rest = rest.slice(i + 1); if (line) lines.push(JSON.parse(line)); waiters.splice(0).forEach(w => w()) }
  })
  const until = async (test: (m: any) => boolean, ms = 8000) => {
    const end = Date.now() + ms
    for (;;) {
      const found = lines.find(test); if (found) { lines.splice(lines.indexOf(found), 1); return found }
      if (Date.now() > end) throw new Error(`timeout; stderr=${stderr}`)
      await new Promise<void>(ok => { waiters.push(ok); setTimeout(ok, 100) })
    }
  }
  let id = 0
  const request = async (method: string, params: unknown = {}) => { const n = ++id; child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); return until(m => m.id === n) }
  const notify = (method: string) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n')
  return { child, until, request, notify, stderr: () => stderr }
}
const names = async (c: ReturnType<typeof connector>) => (await c.request('tools/list')).result.tools.map((t: any) => t.name) as string[]

test('connector passes a fixed tool list and does not announce list changes', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-events-'))
  const discovery = path.join(dir, 'mcp-bridge.json'), key = 'k1'
  const bridge = new Bridge(); bridge.configure({ discoveryFile: discovery })
  await bridge.endpoint('lead', () => 'ok', key)
  const c = connector(discovery, key)
  try {
    const init = await c.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    assert.ok(!init.result.capabilities.tools.listChanged)
    c.notify('notifications/initialized')
    assert.deepEqual(await names(c), leadTools.map(t => t.name))
    assert.ok(!/events/.test(c.stderr()), 'no event stream is opened')
  } finally { c.child.kill(); await bridge.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('lead tool list stays fixed in solo for Claude and Codex; Han-ul refuses dispatch on call', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-orch-'))
  const db = openDb(path.join(dir, 'db.sqlite'))
  db.prepare("INSERT INTO accounts(id,provider,name,home) VALUES('cl','claude','Claude','h1'),('cx','codex','Codex','h2')").run()
  let teammateUsage = 99, leadId = 'cl'
  const accounts = new Accounts(db, dir, {} as Record<Provider, Adapter>)
  accounts.list = (async () => ['cl', 'cx'].map(id => ({ account: accounts.get(id), isDefault: true, installed: true, login: 'ok' as const }))) as any
  accounts.usage = (async (id: string) => usage(id === leadId ? 10 : teammateUsage)) as any
  const notices: string[] = []
  const orchestra = new Orchestra(db, dir, {} as any, accounts, {} as any, () => undefined, (_id, text) => notices.push(text), async () => {})
  const desktop: { id: string; percent: number }[] = []
  orchestra.onUsageSolo = (id, percent) => desktop.push({ id, percent })
  orchestra.lookup = () => ({ cwd: dir, leadId, projectId: 'p' })
  try {
    await orchestra.launchMode('conv', leadId)
    assert.equal((orchestra as any).modes.get('conv'), true)
    await assert.rejects(orchestra.call('conv', 'dispatch_tasks', { tasks: [] }), /Solo mode/)
    teammateUsage = 10
    await orchestra.teamMode('conv')
    assert.equal((orchestra as any).modes.get('conv'), false)
    assert.ok(await orchestra.leadNote('conv'))
    assert.deepEqual(notices, ['팀원이 다시 일을 맡을 수 있어 팀 모드로 돌아왔습니다.'])
    teammateUsage = 90
    await orchestra.teamMode('conv')
    assert.ok(await orchestra.leadNote('conv'))
    assert.equal(notices.length, 2)
    assert.match(notices[1], /팀원 사용량 90% 넘어도 계속 맡기기/)
    assert.doesNotMatch(notices[1], /keep_team/)
    assert.deepEqual(desktop, [{ id: 'conv', percent: 90 }])
    teammateUsage = 10
    await orchestra.teamMode('draft:cl', leadId)
    teammateUsage = 90
    await orchestra.teamMode('draft:cl', leadId)
    assert.equal(notices.length, 2)
    assert.deepEqual(desktop, [{ id: 'conv', percent: 90 }])
    leadId = 'cx'; teammateUsage = 99
    await orchestra.teamMode('conv')
    await assert.rejects(orchestra.call('conv', 'dispatch_tasks', { tasks: [] }), /Solo mode/)
  } finally { await orchestra.close(); db.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('리드 도구로 팀원을 하나씩 또는 모두 제외하고 다시 넣는다', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-exclude-tool-'))
  const db = openDb(path.join(dir, 'db.sqlite'))
  db.prepare("INSERT INTO accounts(id,provider,name,home) VALUES('cl','claude','Claude','h1'),('c1','codex','Codex','h2'),('c2','codex','Codex 2','h3')").run()
  const accounts = new Accounts(db, dir, {} as Record<Provider, Adapter>)
  accounts.list = (async () => ['cl', 'c1', 'c2'].map(id => ({ account: accounts.get(id), isDefault: true, installed: true, login: 'ok' as const }))) as any
  accounts.usage = (async () => usage(10)) as any
  const orchestra = new Orchestra(db, dir, {} as any, accounts, {} as any, () => undefined, () => undefined, async () => {})
  orchestra.lookup = () => ({ cwd: dir, leadId: 'cl', projectId: 'p' })
  const set = (accountIds: unknown, excluded: unknown) => orchestra.call('conv', 'set_team_excluded', { accountIds, excluded }) as Promise<{ solo: boolean; excludedAccountIds: string[] }>
  try {
    assert.ok(leadTools.some(t => t.name === 'set_team_excluded'), '단독일 때도 다시 넣을 수 있다')
    assert.ok(!workerTools.some(t => t.name === 'set_team_excluded'))
    const one = await set(['c1'], true)
    assert.deepEqual([one.solo, one.excludedAccountIds], [false, ['c1']])
    assert.equal((await set(['c1', 'c2'], true)).solo, true)
    const back = await set(['c2'], false)
    assert.deepEqual([back.solo, back.excludedAccountIds], [false, ['c1']])
    const rows = await orchestra.call('conv', 'get_usage', {}) as { accountId: string; teamExcluded: boolean }[]
    assert.deepEqual(rows.map(row => [row.accountId, row.teamExcluded]), [['cl', false], ['c1', true], ['c2', false]])
    assert.ok(rows.every(row => !('autoExcluded' in row)), '오케스트라일 때는 자동 제외 없음')
    await assert.rejects(set(['c2', 'missing'], true))
    await assert.rejects(set([], true), /Check account IDs/)
    await assert.rejects(set(['c2'], 'yes'), /Check account IDs/)
    assert.deepEqual([...accounts.teamExcludedIds()], ['c1'])
  } finally { await orchestra.close(); db.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('Claude CLI UserPromptSubmit http hook answer carries the mode note as additionalContext', async () => {
  const bridge = new Bridge()
  bridge.hookExtra = async body => body.hook_event_name === 'UserPromptSubmit' ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'NOTE' } } : undefined
  const seen: string[] = []
  const url = await bridge.hookUrl(body => seen.push(body.hook_event_name))
  try {
    const post = async (event: string) => (await fetch(url, { method: 'POST', body: JSON.stringify({ hook_event_name: event }) })).json() as Promise<any>
    assert.equal((await post('UserPromptSubmit')).hookSpecificOutput.additionalContext, 'NOTE')
    assert.deepEqual(await post('Stop'), {})
    assert.deepEqual(seen, ['UserPromptSubmit', 'Stop'])
  } finally { await bridge.close() }
})

test('팀 계속 쓰기 스위치와 도구가 대화별 값을 공유하고 끄면 배정 기준을 복원한다', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-keep-switch-'))
  const db = openDb(path.join(dir, 'db.sqlite'))
  const accounts = new Accounts(db, dir, {} as Record<Provider, Adapter>)
  const notices: string[] = []
  const orchestra = new Orchestra(db, dir, {} as any, accounts, {} as any, () => undefined, (_id, text) => notices.push(text), async () => {})
  orchestra.lookup = () => ({ cwd: dir, leadId: 'lead', projectId: 'p' })
  try {
    db.exec("INSERT INTO accounts(id,provider,name,home) VALUES('lead','claude','리드','h1'),('other','codex','팀원','h2')")
    accounts.list = async () => ['lead', 'other'].map(id => ({ account: accounts.get(id), isDefault: true, installed: true, login: 'ok' }))
    let percent = 90
    accounts.usage = async id => usage(id === 'lead' ? 10 : percent)
    assert.equal(await orchestra.launchMode('conv', 'lead'), true)
    assert.equal((await orchestra.setKeepTeam('conv', true)).solo, false)
    assert.match(await orchestra.leadNote('conv') ?? '', /authorized continued team use/)
    assert.equal((await orchestra.teamMode('other-conv')).keep, false)
    const turningOff = orchestra.setKeepTeam('conv', false)
    // 사용량 재조회가 끝나기 전부터 새 배정에는 복원된 기준을 적용한다.
    assert.equal(orchestra.keepsTeam('conv'), false)
    assert.equal(db.prepare("SELECT key FROM settings WHERE key='orchestra.keep.conv'").get(), undefined)
    assert.equal((await turningOff).solo, true)
    assert.match(await orchestra.leadNote('conv') ?? '', /The teammate assignment threshold applies/)
    assert.match(await orchestra.call('conv', 'keep_team', {}) as string, /authorized continued team use/)
    assert.equal((await orchestra.teamMode('conv')).keep, true)
    percent = 10
    assert.equal((await orchestra.setKeepTeam('conv', false)).solo, false)
    assert.match(await orchestra.leadNote('conv') ?? '', /The teammate assignment threshold applies/)
    assert.match(notices.at(-1) ?? '', /팀원 사용량 90% 넘어도 계속 맡기기’를 껐습니다/)
    percent = 99
    assert.equal((await orchestra.setKeepTeam('conv', true)).solo, true)
  } finally { await orchestra.close(); db.close(); rmSync(dir, { recursive: true, force: true }) }
})


test('팀 계속 쓰기는 쓰인 뒤 모든 팀원 사용량이 기준 미만이면 자동으로 해제한다', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-keep-auto-'))
  const db = openDb(path.join(dir, 'db.sqlite'))
  const accounts = new Accounts(db, dir, {} as Record<Provider, Adapter>)
  const notices: { id: string; text: string }[] = []
  const orchestra = new Orchestra(db, dir, {} as any, accounts, {} as any, () => undefined, (id, text) => notices.push({ id, text }), async () => {})
  orchestra.lookup = () => ({ cwd: dir, leadId: 'lead', projectId: 'p' })
  try {
    db.exec("INSERT INTO accounts(id,provider,name,home) VALUES('lead','claude','리드','h1'),('a','codex','A','h2'),('b','codex','B','h3'),('excluded','codex','제외','h4'),('logout','codex','로그아웃','h5')")
    accounts.setTeamExcluded('excluded', true)
    const loggedOut = new Set(['logout'])
    accounts.list = async () => ['lead', 'a', 'b', 'excluded', 'logout'].map(id => ({ account: accounts.get(id), isDefault: true, installed: true, login: loggedOut.has(id) ? 'logged_out' : 'ok' }))
    const usages: Record<string, ReturnType<typeof usage> | null> = {
      lead: usage(95), a: usage(86), b: usage(10), excluded: usage(90), logout: usage(90),
    }
    accounts.usage = async id => usages[id]
    saveWorkerRules(dir, { ...readWorkerRules(dir), teammateStopPercent: 87 })
    const used = (id: string) => readSetting(db, `orchestra.keepUsed.${id}`)
    const automaticNotice = '사용량이 초기화되어 팀원 배정 기준(87%)을 다시 적용합니다'

    // 미리 켠 대화는 리드·제외·로그아웃 계정의 사용량과 무관하게 유지한다.
    assert.equal((await orchestra.setKeepTeam('conv', true)).keep, true)
    assert.equal(used('conv'), undefined)
    assert.equal((await orchestra.teamMode('conv')).keep, true)
    await orchestra.setKeepTeam('other', true)
    usages.a = usage(99)
    assert.equal((await orchestra.teamMode('conv')).keep, true)
    assert.equal(used('conv'), undefined)
    usages.a = usage(87)
    assert.equal((await orchestra.teamMode('conv')).keep, true)
    assert.equal(used('conv'), '["a"]')
    assert.equal(used('other'), undefined)
    assert.match(await orchestra.leadNote('conv') ?? '', /authorized continued team use/)

    // 대화 번호가 바뀌어도 사용 여부가 함께 이동한다.
    orchestra.rekey('conv', 'renamed')
    assert.equal(used('conv'), undefined)
    assert.equal(used('renamed'), '["a"]')
    assert.equal(orchestra.keepsTeam('renamed'), true)
    // 기준을 넘은 당사자가 빠져도 다른 팀원의 낮은 사용량으로 해제할 수 없다.
    usages.a = usage(86)
    loggedOut.add('a')
    assert.equal((await orchestra.teamMode('renamed')).keep, true)
    assert.equal(used('renamed'), '["a"]')
    loggedOut.delete('a')
    accounts.setTeamExcluded('a', true)
    assert.equal((await orchestra.teamMode('renamed')).keep, true)
    assert.equal(used('renamed'), '["a"]')
    accounts.setTeamExcluded('a', false)
    usages.a = null
    assert.equal((await orchestra.teamMode('renamed')).keep, true)
    assert.equal(used('renamed'), '["a"]')
    usages.a = usage(86)
    usages.b = usage(10, 87)
    assert.equal((await orchestra.teamMode('renamed')).keep, true)
    usages.b = usage(99)
    assert.equal((await orchestra.teamMode('renamed')).keep, true)
    usages.b = null
    assert.equal((await orchestra.teamMode('renamed')).keep, true)
    usages.b = usage(10, 86)
    // 이전 조회가 늦게 끝나더라도 더 최신인 기준 이상 사용량이 있으면 해제하지 않는다.
    const knownUsage = accounts.knownUsage.bind(accounts)
    const newer = { ...usage(10, 87), checkedAt: usages.b.checkedAt + 1 }
    accounts.knownUsage = id => id === 'b' ? newer : knownUsage(id)
    await orchestra.leadNote('renamed')
    assert.equal(orchestra.keepsTeam('renamed'), true)
    accounts.knownUsage = knownUsage
    assert.equal((await orchestra.teamMode('renamed')).keep, false)
    assert.equal(used('renamed'), undefined)
    assert.equal(readSetting(db, 'orchestra.keep.renamed'), undefined)
    assert.equal((await orchestra.teamMode('renamed')).keep, false)
    assert.deepEqual(notices.filter(n => n.text === automaticNotice), [{ id: 'renamed', text: automaticNotice }])
    assert.match(await orchestra.leadNote('renamed') ?? '', /The teammate assignment threshold applies/)
    assert.equal((await orchestra.teamMode('other')).keep, true)

    // 직접 끄면 쓰임 표시도 없어지고, 기준 미만에서 다시 켜면 미리 켜 둔 상태가 된다.
    usages.a = usage(87)
    assert.match(await orchestra.call('renamed', 'keep_team', {}) as string, /authorized continued team use/)
    assert.equal(used('renamed'), '["a"]')
    assert.equal((await orchestra.setKeepTeam('renamed', false)).keep, false)
    assert.equal(used('renamed'), undefined)
    usages.a = usage(86)
    await orchestra.setKeepTeam('renamed', true)
    assert.equal((await orchestra.teamMode('renamed')).keep, true)
    assert.equal(used('renamed'), undefined)

    // 단독에서 복귀할 때 자동 해제와 복귀를 한 번만 알리고 같은 모드 이벤트를 보낸다.
    usages.a = usage(87)
    await orchestra.teamMode('renamed')
    usages.a = usage(99)
    usages.b = usage(99)
    assert.equal((await orchestra.teamMode('renamed')).solo, true)
    const previousNotices = notices.length
    const modeEvents: { id: string; keep: boolean; solo: boolean }[] = []
    orchestra.onTeamModeChanged = (id, mode) => modeEvents.push({ id, keep: mode.keep, solo: mode.solo })
    usages.a = usage(86)
    usages.b = usage(86)
    assert.equal((await orchestra.teamMode('renamed')).keep, false)
    assert.deepEqual(notices.slice(previousNotices), [{ id: 'renamed', text: automaticNotice + ' 팀 모드로 돌아왔습니다.' }])
    assert.deepEqual(modeEvents, [{ id: 'renamed', keep: false, solo: false }])

    // 켜기 전에 시작한 캐시 조회는 뒤늦게 완료되어도 쓰임으로 기록되지 않는다.
    let release!: () => void
    let started!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const reading = new Promise<void>(resolve => { started = resolve })
    accounts.usage = async (id, options) => {
      if (id === 'a' && !options?.fresh) { started(); await pending; return usage(90) }
      return usages[id]
    }
    const cached = orchestra.teamMode('racing')
    await reading
    const armed = await orchestra.setKeepTeam('racing', true)
    assert.equal(armed.keep, true)
    release()
    await cached
    assert.equal(used('racing'), undefined)
    assert.equal(orchestra.keepsTeam('racing'), true)

    // 늦게 완료한 사용량을 다시 조회하지 않고 그대로 판단해 모드 이벤트로 전달한다.
    usages.a = usage(87)
    await orchestra.teamMode('racing')
    assert.equal(used('racing'), '["a"]')
    usages.a = usage(86)
    let reads = 0
    accounts.usage = async id => {
      if (id === 'a' && ++reads > 1) return null
      return usages[id]
    }
    const refreshed = new Promise<boolean>(resolve => {
      orchestra.onTeamModeChanged = (id, mode) => { if (id === 'racing') resolve(mode.keep) }
    })
    assert.equal((await orchestra.usageForTeam('racing', 'a'))?.windows[0].percent, 86)
    assert.equal(await refreshed, false)
    assert.equal(reads, 1)
  } finally { await orchestra.close(); db.close(); rmSync(dir, { recursive: true, force: true }) }
})
