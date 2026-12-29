import './helpers/i18n'
// 대기 화면·AI 팀 (PLAN "대기 화면"·"화면 용어"): 용어, 팀 줄, 미리 띄우기 한 번만·그대로 이어 쓰기·멈추기, 생각 내용 이벤트
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'
import type { AiEvent, OpenOptions } from '../src/main/adapters/types'
import type { TeamMember } from '../src/shared/ipc-types'
import { teamStrip, usageWindows } from '../src/renderer/src/team'
import { TEAM_LABELS } from '../src/renderer/src/teamLabels'
import { HANUL_PHRASES, phraseAt, thinkingLine } from '../src/renderer/src/thinking'
import { delegatedTo } from '../src/renderer/src/progress'
import { lazyOnce } from '../src/renderer/src/uiLogic'
import { fixture, waitFor } from './fakes'

// ---- 화면 용어 ----
function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name)
    return statSync(full).isDirectory() ? files(full) : /\.(tsx?|css)$/.test(name) ? [full] : []
  })
}
const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

test('화면 글에 "총괄"·"워커"가 없다(화면 코드 전체, 주석 제외)', () => {
  const offenders = files(path.resolve(__dirname, '../src/renderer/src'))
    .flatMap(file => stripComments(readFileSync(file, 'utf8')).split('\n').map((line, i) => ({ file, line: i + 1, text: line })))
    .filter(l => /총괄|워커/.test(l.text))
  assert.deepEqual(offenders, [])
})

test('맡긴 일 카드는 "리드가 Codex에게 맡겼습니다"처럼 쓴다', () => {
  assert.equal(delegatedTo('codex'), '리드가 Codex에게 맡겼습니다')
  assert.equal(delegatedTo('codex', 'Codex 업무'), '리드가 Codex 업무에게 맡겼습니다')
  assert.equal(delegatedTo('claude'), '리드가 Claude에게 맡겼습니다')
  assert.equal(delegatedTo(undefined), '리드가 팀원에게 맡겼습니다')
})

// ---- AI 팀 줄 ----
const member = (accountId: string, provider: 'claude' | 'codex', isDefault = true, extra: Partial<TeamMember> = {}): TeamMember =>
  ({ accountId, provider, name: `${provider} ${accountId}`, isDefault, usage: null, activity: 'idle', ...extra })

test('팀 줄은 리드만 계정 별칭으로 보인다(AI 이름·모델 없음)', () => {
  const members = [member('c1', 'claude'), member('x1', 'codex'), member('c2', 'claude', false)]
  assert.deepEqual(teamStrip(members, { provider: 'claude', model: 'default' }), { count: 3, lead: '리드 : claude c1', leadAccountId: 'c1' })
  assert.deepEqual(teamStrip(members, { provider: 'codex', model: 'gpt-5' }), { count: 3, lead: '리드 : codex x1', leadAccountId: 'x1' })
  assert.equal(teamStrip([member('c9', 'claude', true, { name: 'Claude' })], { provider: 'claude', model: 'opus' }).lead, '리드 : Claude')
  assert.equal(TEAM_LABELS.connected(3), '팀 : 3 AI')
  // 대화의 리드 계정이 정해져 있으면 그 계정
  assert.equal(teamStrip(members, { provider: 'claude', model: 'haiku', accountId: 'c2' }).leadAccountId, 'c2')
  // 새 대화(아직 팀을 못 읽음)
  assert.deepEqual(teamStrip([], { provider: 'claude', model: 'default' }), { count: 0, lead: '리드 : Claude', leadAccountId: null })
  assert.equal(teamStrip(members, null).lead, '리드 없음')
  assert.equal(teamStrip(members, { provider: 'claude', model: 'haiku', accountId: 'removed' }).lead, '리드 : Claude')
})

test('계정이 바뀌면(지우기 등) 화면에 알리고 설정 목록·팀 줄이 바로 다시 읽는다', () => {
  const read = (file: string) => readFileSync(path.resolve(__dirname, '..', file), 'utf8')
  assert.match(read('src/main/ipc.ts'), /events\.on\('account\.changed'[\s\S]{0,300}t: 'accountsChanged'/)
  for (const file of ['src/renderer/src/components/TeamStrip.tsx', 'src/renderer/src/components/AccountsSettings.tsx'])
    assert.match(read(file), /event\.t === 'accountsChanged'/, file)
})

test('사용량의 남은 시간과 정확한 초기화 시각을 각각 표시한다', () => {
  const resetsAt = Date.UTC(2026, 10, 25, 15, 30) / 1000
  const usage = { windows: [{ label: 'five_hour', key: 'five_hour', percent: 12.4, resetsAt }, { label: 'secondary', minutes: 10080, percent: 40 }, { label: '30일', minutes: 43200, percent: 0, resetsAt: resetsAt + 86400 }], checkedAt: 1 }
  assert.deepEqual(usageWindows(null, 0), [])
  const windows = usageWindows(usage, resetsAt * 1000 - 5_400_000)
  assert.deepEqual(windows.map(w => w.text), ['5시간 12% · 1시간 30분 뒤 초기화', '7일 40%', '30일 0% · 1일 1시간 뒤 초기화'])
  assert.equal(windows[0].title, `초기화 ${new Date(resetsAt * 1000).toLocaleString('ko-KR', { timeZoneName: 'short' })}`)
  assert.equal(windows[1].title, '알 수 없음')
  assert.match(usageWindows(usage, resetsAt * 1000)[0].text, /초기화 시각 지남/)
})

// ---- 미리 띄우기 ----
test('startup team mode treats an unreadable account list as unknown (solo), like a failed usage read', async t => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '목록 실패', 'claude')
    t.mock.method((service.orchestra as unknown as { accounts: { list(): Promise<unknown> } }).accounts, 'list', async () => { throw new Error('db unavailable') })
    assert.equal(await service.orchestra.launchMode(conversation.id, f.adapters.claude.opens[0]?.acc.id ?? 'lead'), true)
  } finally { await f.cleanup() }
})

test('새 대화 화면: 하나만 미리 띄우고 처음 보낼 때 그 프로세스를 그대로 쓴다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const first = service.prestart(f.project.id, 'claude', 'default')
    assert.deepEqual(service.prestart(f.project.id, 'claude', 'default'), first, '같은 조건이면 같은 것을 돌려준다')
    await waitFor(() => f.notifications.some(n => n.id === first.draftId && n.event.t === 'ready'))
    assert.equal(f.adapters.claude.opens.length, 1)
    assert.equal(f.adapters.claude.opens[0].cwd, f.cwd)
    assert.equal(f.adapters.claude.opens[0].role, 'lead')
    assert.deepEqual(f.notifications.find(n => n.id === first.draftId)?.event, { t: 'ready', ok: true })
    assert.deepEqual(service.prestart(f.project.id, 'claude', 'default'), { draftId: first.draftId, ready: true })
    // 아직 대화 행은 없다(보낼 때 만든다)
    assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE role='lead'").get() as { n: number }).n, 0)
    const conversation = service.create(f.project.id, '새 대화', 'claude', 'default', first.draftId)
    assert.equal(conversation.id, first.draftId)
    assert.equal(service.prestartInfo(), null)
    service.send(conversation.id, '안녕')
    const session = f.adapters.claude.sessions[0]
    await waitFor(() => session.sent.length === 1)
    assert.equal(f.adapters.claude.opens.length, 1, '새로 띄우지 않는다')
    assert.equal(session.closeCount, 0)
    session.emit({ t: 'done', text: '네' })
    await waitFor(() => !service.snapshot(conversation.id).active)
    assert.equal(service.snapshot(conversation.id).messages.at(-1)?.text, '네')
    // 화면을 떠나며 멈춤을 불러도 이미 넘겨받은 프로세스는 닫지 않는다
    await service.stopPrestart(first.draftId)
    assert.equal(session.closeCount, 0)
  } finally { await f.cleanup() }
})

test('리드·모델·폴더를 바꾸거나 떠나면 쓰지 않은 미리 띄운 프로세스를 닫는다(언제나 하나)', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const a = service.prestart(f.project.id, 'claude', 'default')
    await waitFor(() => f.adapters.claude.sessions.length === 1)
    const b = service.prestart(f.project.id, 'codex', 'default')
    assert.notEqual(a.draftId, b.draftId)
    await waitFor(() => f.adapters.claude.sessions[0].closeCount === 1)
    await waitFor(() => f.adapters.codex.sessions.length === 1)
    assert.equal(service.prestartInfo()?.provider, 'codex')
    // 모델은 원래 설정에서 바꾸므로 같은 프로세스를 쓴다
    const c = service.prestart(f.project.id, 'codex', 'account-model')
    assert.equal(c.draftId, b.draftId)
    // 다른 번호로 멈추면 아무 일도 없다
    await service.stopPrestart(a.draftId)
    assert.equal(service.prestartInfo()?.draftId, c.draftId)
    // 떠나기
    await service.stopPrestart(c.draftId)
    assert.equal(service.prestartInfo(), null)
    assert.equal(f.adapters.codex.sessions[0].closeCount, 1)
    // 조건이 다른 번호로 만들면 그 번호를 쓰지 않고 새로 띄운다
    const d = service.prestart(f.project.id, 'claude', 'default')
    await waitFor(() => f.adapters.claude.sessions.length === 2)
    const conversation = service.create(f.project.id, '새 대화', 'codex', 'default', d.draftId)
    assert.notEqual(conversation.id, d.draftId)
    await waitFor(() => f.adapters.claude.sessions[1].closeCount === 1)
    assert.equal(service.prestartInfo(), null)
    // 띄우는 중에 멈추면 열리자마자 닫는다
    let release: () => void = () => undefined
    f.adapters.claude.opening = new Promise<void>(resolve => { release = resolve })
    const e = service.prestart(f.project.id, 'claude', 'default')
    const stopped = service.stopPrestart(e.draftId)
    release(); await stopped
    await waitFor(() => f.adapters.claude.sessions.length === 3 && f.adapters.claude.sessions[2].closeCount === 1)
    assert.ok(!f.notifications.some(n => n.id === e.draftId), '멈춘 것은 준비됨을 알리지 않는다')
  } finally { await f.cleanup() }
})

test('lazyOnce는 처음 받은 미리 띄운 번호로 한 번만 만든다', async () => {
  const calls: (string | undefined)[] = []
  const make = lazyOnce(async (draftId?: string) => { calls.push(draftId); return draftId })
  assert.equal(await make('d1'), 'd1')
  assert.equal(await make('d2'), 'd1')
  assert.deepEqual(calls, ['d1'])
})

// ---- 생각 내용 ----
class FakeChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough()
  exitCode: number | null = null; signalCode: string | null = null
  sent: any[] = []
  onWrite: (message: any) => void = () => undefined
  stdin = new Writable({ write: (chunk, _e, done) => {
    for (const line of String(chunk).trim().split('\n')) { const m = JSON.parse(line); this.sent.push(m); queueMicrotask(() => this.onWrite(m)) }
    done()
  } })
  emitMessage(message: unknown): void { this.stdout.write(JSON.stringify(message) + '\n') }
  exit(code = 0): void { this.exitCode = code; this.emit('exit', code, null); this.stdout.end(); this.stderr.end(); this.emit('close', code, null) }
  kill(): boolean { this.exit(); return true }
  asChild(): ChildProcessWithoutNullStreams { return this as unknown as ChildProcessWithoutNullStreams }
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const collect = async (stream: AsyncIterable<AiEvent>) => { const out: AiEvent[] = []; for await (const e of stream) out.push(e); return out }
const opts = (provider: 'claude' | 'codex'): OpenOptions => ({ acc: { id: 'a', provider, name: '시험', home: `C:\\사용자\\.${provider}` }, cwd: 'C:\\한글', role: 'lead', instructions: 'LEAD' })

test('Claude: 생각 요약을 켜고, 시작 응답이 오면 준비됨, 생각 블록은 독립 항목으로 표시됨', async () => {
  const child = new FakeChild()
  const launches: string[][] = []
  const spawn: SpawnCli = (_bin, args) => { launches.push(args); return child.asChild() }
  const session = await new ClaudeAdapter(spawn).open(opts('claude'))
  assert.ok(launches[0].join(' ').includes('--thinking-display summarized'))
  let ready = false
  void session.ready!.then(() => { ready = true })
  await tick(); assert.equal(ready, false, '시작 응답 전에는 준비되지 않음')
  const init = child.sent.find(m => m.type === 'control_request')
  child.emitMessage({ type: 'control_response', response: { subtype: 'success', request_id: init.request_id, response: { commands: [] } } })
  await waitFor(() => ready)
  const stream = collect(session.send('17*23?'))
  await tick()
  const frame = (event: object) => child.emitMessage({ type: 'stream_event', event })
  frame({ type: 'message_start', message: { id: 'm' } })
  frame({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
  frame({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '곱셈을 나눠 ' } })
  frame({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '계산한다.' } })
  frame({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'x' } })
  frame({ type: 'content_block_stop', index: 0 })
  frame({ type: 'content_block_start', index: 1, content_block: { type: 'thinking', thinking: '' } })
  frame({ type: 'content_block_delta', index: 1, delta: { type: 'thinking_delta', thinking: '검산.' } })
  frame({ type: 'content_block_stop', index: 1 })
  frame({ type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } })
  frame({ type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: '391' } })
  child.emitMessage({ type: 'result', subtype: 'success', result: '391' })
  const events = await stream
  // In VS Code, the stream assembler accumulates thinking_delta by block index and completes each block at content_block_stop.
  assert.deepEqual(events.flatMap(event => event.t === 'activity'
    ? [[event.id, event.activity.status, event.activity.thinking]] : []), [
    ['m:thinking:0', 'inProgress', ''],
    ['m:thinking:0', 'inProgress', '곱셈을 나눠 '],
    ['m:thinking:0', 'inProgress', '곱셈을 나눠 계산한다.'],
    ['m:thinking:0', 'completed', '곱셈을 나눠 계산한다.'],
    ['m:thinking:1', 'inProgress', ''],
    ['m:thinking:1', 'inProgress', '검산.'],
    ['m:thinking:1', 'completed', '검산.']
  ])
  assert.deepEqual(events.at(-1), { t: 'done', text: '391' })
  child.exit()
})

test('Claude: 프로세스가 시작 전에 끝나면 준비됨이 실패한다', async () => {
  const child = new FakeChild()
  const session = await new ClaudeAdapter(() => child.asChild()).open(opts('claude'))
  child.exit(1)
  await assert.rejects(session.ready!, /exited/)
})

test('Codex: 생각 요약 제목·글은 thinking 이벤트, 생각 항목은 작업 단계로 보이지 않는다', async () => {
  const child = new FakeChild()
  child.onWrite = m => {
    if (m.method === 'initialize') child.emitMessage({ id: m.id, result: {} })
    if (m.method === 'thread/start') child.emitMessage({ id: m.id, result: { thread: { id: 'thread-1' } } })
    if (m.method === 'turn/start') child.emitMessage({ id: m.id, result: { turn: { id: 'turn-1' } } })
  }
  const session = await new CodexAdapter(() => child.asChild()).open(opts('codex'))
  await session.ready
  const stream = collect(session.send('primes?'))
  await tick()
  const p = { threadId: 'thread-1', itemId: 'r1' }
  child.emitMessage({ method: 'item/started', params: { ...p, item: { type: 'reasoning', id: 'r1' } } })
  child.emitMessage({ method: 'item/reasoning/textDelta', params: { ...p, delta: 'raw ' } })
  child.emitMessage({ method: 'item/reasoning/summaryTextDelta', params: { ...p, delta: '**소수 세기**\n\n' } })
  child.emitMessage({ method: 'item/reasoning/summaryTextDelta', params: { ...p, delta: '100부터 150까지 본다.' } })
  child.emitMessage({ method: 'item/reasoning/textDelta', params: { ...p, delta: 'raw after summary' } })
  child.emitMessage({ method: 'item/reasoning/summaryPartAdded', params: { ...p, summaryIndex: 1 } })
  child.emitMessage({ method: 'item/reasoning/summaryTextDelta', params: { ...p, delta: '**검산**' } })
  child.emitMessage({ method: 'item/completed', params: { ...p, item: { type: 'reasoning', id: 'r1' } } })
  child.emitMessage({ method: 'item/agentMessage/delta', params: { ...p, itemId: 'm1', delta: '10' } })
  child.emitMessage({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } })
  const events = await stream
  assert.deepEqual(events.filter(e => e.t === 'thinking'), [
    { t: 'thinking', delta: 'raw ' }, { t: 'thinking', delta: '**소수 세기**\n\n' }, { t: 'thinking', delta: '100부터 150까지 본다.' },
    { t: 'thinking', delta: '', section: true }, { t: 'thinking', delta: '**검산**' }])
  assert.equal(events.filter(e => e.t === 'tool').length, 0)
  assert.deepEqual(events.at(-1), { t: 'done', text: '10' })
  assert.equal(child.sent.find(m => m.method === 'turn/start').params.summary, 'auto')
  child.exit()
})

test('대화의 생각 내용은 답과 따로 모으고, 턴이 끝나면 비우며 저장하지 않는다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '생각', 'claude')
    service.send(conversation.id, '질문')
    await waitFor(() => f.adapters.claude.sessions[0]?.sent.length === 1)
    const session = f.adapters.claude.sessions[0]
    session.emit({ t: 'thinking', delta: '먼저 살핀다.' })
    session.emit({ t: 'thinking', delta: '', section: true })
    session.emit({ t: 'thinking', delta: '**정리**' })
    await waitFor(() => service.snapshot(conversation.id).thinking === '먼저 살핀다.\n\n**정리**')
    assert.equal(service.snapshot(conversation.id).messages.some(m => m.role === 'lead'), false)
    session.emit({ t: 'done', text: '답' })
    await waitFor(() => !service.snapshot(conversation.id).active)
    const snap = service.snapshot(conversation.id)
    assert.equal(snap.thinking, '')
    assert.deepEqual(snap.messages.map(m => m.text), ['질문', '답'])
  } finally { await f.cleanup() }
})

test('생각 중 한 줄: 공식 문구를 우선하고 없을 때 한울 문구를 순환한다', () => {
  assert.equal(thinkingLine(''), '')
  assert.equal(thinkingLine('**소수 세기**\n\n100부터 본다.\n\n**검산**\n\n다시 센다.'), '검산')
  assert.equal(thinkingLine('곱셈을 나눠 계산한다. 17 곱하기 20은 340이다. 그리고'), '17 곱하기 20은 340이다.')
  assert.equal(thinkingLine('첫 덩어리.\n\n둘째 덩어리에서 답을 확인하는 중'), '둘째 덩어리에서 답을 확인하는 중')
  assert.ok(thinkingLine('가'.repeat(300)).length <= 120)
  assert.equal(phraseAt(HANUL_PHRASES.length + 2), '말을 다듬는 중…')
})

test('새 Codex 대화는 새 대화 화면에서 고른 모델이 저장된 뒤에 첫 턴을 시작한다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const d = service.prestart(f.project.id, 'codex', 'default')
    await waitFor(() => f.notifications.some(n => n.id === d.draftId && n.event.t === 'ready'))
    const session = f.adapters.codex.sessions[0]
    let release!: () => void
    const write = session.writeSettings.bind(session)
    session.writeSettings = async (key, value) => { await new Promise<void>(r => { release = r }); await write(key, value) }
    let modelAtSend = ''
    const send = session.send.bind(session)
    session.send = (text, opts) => { modelAtSend = session.settings.model; return send(text, opts) }
    const picked = service.draftSettings(d.draftId, 'model', 'cheap-model')
    const conversation = service.create(f.project.id, '새 대화', 'codex', 'default', d.draftId)
    service.send(conversation.id, '안녕')
    await waitFor(() => !!release)
    assert.equal(session.sent.length, 0, '모델 저장이 끝나기 전에는 첫 턴을 보내지 않는다')
    release(); await picked
    await waitFor(() => session.sent.length === 1)
    assert.equal(modelAtSend, 'cheap-model')
    session.emit({ t: 'done', text: '답' })
    await waitFor(() => !service.snapshot(conversation.id).active)
  } finally { await f.cleanup() }
})

test('미사용 준비 중단과 열기 실패는 연결을 정리하고 채택 직후 닫기는 유지한다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const count = () => (f.db.prepare('SELECT COUNT(*) AS n FROM mcp_endpoints').get() as { n: number }).n
    const start = () => service.prestart(f.project.id, 'claude').draftId
    const unused = start()
    await waitFor(() => service.prestartInfo()?.ready === true)
    assert.equal(count(), 1)
    await service.stopPrestart(unused)
    assert.equal(count(), 0)
    const open = f.adapters.claude.open
    f.adapters.claude.open = async () => { throw new Error('open failed') }
    start()
    await waitFor(() => !service.prestartInfo())
    assert.equal(count(), 0)
    f.adapters.claude.open = open
    const adopted = start()
    service.create(f.project.id, '채택', 'claude', 'default', adopted)
    await service.stopPrestart(adopted)
    await waitFor(() => f.adapters.claude.sessions.length === 2)
    assert.equal(count(), 1)
  } finally { await f.cleanup() }
})
