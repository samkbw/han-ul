import './helpers/i18n'
// 서브에이전트 이벤트·진행 카드 상태·화면 모드 시험 (가짜 CLI 프로세스, AI 호출 없음).
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { ClaudeAdapter, claudeBackgroundActive, claudeTaskActivity, onClaudeBackgroundChanged } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'
import type { Account, AiEvent, OpenOptions } from '../src/main/adapters/types'
import { activeWorkerCards, cardsByRequest, consumeWorkerEvent, elapsedMs, formatElapsed, isCollapsedByDefault, leadProgressLabel, progressReducer, stepText, workerProgressLabel, type ProgressAction, type ProgressState } from '../src/renderer/src/progress'
import { applyTranscriptEvent, combineWorkActivity, mergeTranscript, workActivityLabel, type ChatEvent, type Message, type WorkActivity } from '../src/shared/ipc-types'
import { mapClaudeMessages, parseCodexTurns } from '../src/main/transcript'
import { withLocalCommands } from '../src/main/transcript/local-command'
import { claudeToolState } from '../src/renderer/src/claudeToolDisplay'
import type { DB } from '../src/main/store/db'
import { showSandboxNotice } from '../src/main/store/settings'
import { fixture, waitFor } from './fakes'

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: string | null = null
  onWrite: (message: any) => void = () => undefined
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    for (const line of String(chunk).trim().split('\n')) { const message = JSON.parse(line); queueMicrotask(() => this.onWrite(message)) }
    done()
  } })
  emitMessage(message: unknown): void { this.stdout.write(JSON.stringify(message) + '\n') }
  exit(code = 0): void { this.exitCode = code; this.emit('exit', code, null); this.stdout.end(); this.stderr.end(); this.emit('close', code, null) }
  kill(): boolean { this.exit(); return true }
  asChild(): ChildProcessWithoutNullStreams { return this as unknown as ChildProcessWithoutNullStreams }
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const collect = async (stream: AsyncIterable<AiEvent>) => { const events: AiEvent[] = []; for await (const event of stream) events.push(event); return events }
const account = (provider: 'claude' | 'codex'): Account => ({ id: 'account', provider, name: '시험', home: `C:\\사용자\\.${provider}` })
const options = (provider: 'claude' | 'codex'): OpenOptions => ({ acc: account(provider), cwd: 'C:\\한글 프로젝트', role: 'lead', instructions: 'LEAD rules' })

const codexChild = () => {
  const child = new FakeChild()
  child.onWrite = m => {
    if (m.method === 'initialize') child.emitMessage({ id: m.id, result: {} })
    if (m.method === 'thread/start') child.emitMessage({ id: m.id, result: { thread: { id: 'thread-1' } } })
    if (m.method === 'turn/start') child.emitMessage({ id: m.id, result: { turn: { id: 'turn-1' } } })
  }
  return child
}

test('Claude Agent/Task tool_use start and its tool_result end become subagent events (any name)', async () => {
  const child = new FakeChild()
  const session = await new ClaudeAdapter((() => child.asChild()) as SpawnCli).open(options('claude'))
  const result = collect(session.send('go')); await tick()
  child.emitMessage({ type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'a1', name: 'Agent', input: { subagent_type: '내-검토자', description: 'x' } },
    { type: 'tool_use', id: 't1', name: 'Task', input: { description: '파일 찾기' } },
    { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'a' } }] } })
  child.emitMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a1' }, { type: 'tool_result', tool_use_id: 't1', is_error: true }, { type: 'tool_result', tool_use_id: 'r1' }] } })
  child.emitMessage({ type: 'result', result: 'ok' })
  assert.deepEqual((await result).filter(e => e.t === 'subagent'), [
    { t: 'subagent', id: 'a1', name: '내-검토자', state: 'started' }, { t: 'subagent', id: 't1', name: '파일 찾기', state: 'started' },
    { t: 'subagent', id: 'a1', name: '내-검토자', state: 'completed' }, { t: 'subagent', id: 't1', name: '파일 찾기', state: 'failed' }])
  await session.close()
})

test('Claude background subagent stays running after its tool_result until task_notification', async () => {
  const child = new FakeChild()
  const session = await new ClaudeAdapter((() => child.asChild()) as SpawnCli).open(options('claude'))
  const result = collect(session.send('go')); await tick()
  const sys = (subtype: string, fields: object) => child.emitMessage({ type: 'system', subtype, ...fields })
  const tool = (id: string, background?: boolean) => ({ type: 'tool_use', id, name: 'Agent', input: { description: id, ...(background ? { run_in_background: true } : {}) } })
  child.emitMessage({ type: 'assistant', message: { content: [tool('ok', true), tool('bad', true), tool('stop'), tool('moved'), tool('refused', true), tool('wait')] } })
  sys('task_started', { task_id: 'T-ok', tool_use_id: 'ok', is_backgrounded: true })
  sys('task_started', { task_id: 'T-stop', tool_use_id: 'stop', is_backgrounded: true })
  sys('task_started', { task_id: 'T-moved', tool_use_id: 'moved', is_backgrounded: false })
  sys('task_started', { task_id: 'T-wait', tool_use_id: 'wait', is_backgrounded: false })
  sys('task_updated', { task_id: 'T-moved', patch: { is_backgrounded: true } })
  sys('task_notification', { task_id: 'T-wait', tool_use_id: 'wait', status: 'completed' })
  child.emitMessage({ type: 'user', message: { content: ['ok', 'bad', 'stop', 'moved', 'wait'].map(id => ({ type: 'tool_result', tool_use_id: id, content: 'launched' })).concat([{ type: 'tool_result', tool_use_id: 'refused', is_error: true } as any]) } })
  sys('task_progress', { task_id: 'T-ok', tool_use_id: 'ok', description: 'x' })
  sys('task_notification', { task_id: 'T-other', tool_use_id: 'bash', status: 'failed' })
  sys('task_notification', { task_id: 'T-ok', status: 'completed', usage: { duration_ms: 29201 } })
  sys('task_notification', { task_id: 'T-bad', tool_use_id: 'bad', status: 'failed' })
  sys('task_notification', { task_id: 'T-stop', tool_use_id: 'stop', status: 'stopped' })
  sys('task_notification', { task_id: 'T-moved', status: 'completed' })
  sys('task_notification', { task_id: 'T-ok', tool_use_id: 'ok', status: 'failed' })
  child.emitMessage({ type: 'result', result: 'ok' })
  const events = await result
  assert.deepEqual(events.flatMap(e => e.t === 'subagent' && e.state !== 'started' ? [[e.id, e.state]] : []), [
    ['wait', 'completed'], ['refused', 'failed'], ['ok', 'completed'], ['bad', 'failed'], ['stop', 'interrupted'], ['moved', 'completed']])
  // task_started가 공식 task_id와 running을 같은 줄(id로 덮어쓰기)에 먼저 붙이고, tool_result 뒤에도 running이 유지된다.
  const lastStatus = new Map<string, string>()
  assert.deepEqual(events.flatMap(e => {
    if (e.t !== 'activity' || e.activity.status === 'inProgress' || lastStatus.get(e.id) === e.activity.status) return []
    lastStatus.set(e.id, e.activity.status!); return [[e.id, e.activity.status]]
  }), [
    ['ok', 'running'], ['stop', 'running'], ['moved', 'running'], ['wait', 'running'], ['bad', 'running'], ['wait', 'completed'], ['refused', 'failed'],
    // 백그라운드는 끝 알림에서 같은 카드가 바로 끝난 상태로 바뀐다
    ['ok', 'completed'], ['stop', 'interrupted'], ['moved', 'completed']])
  assert.equal(events.flatMap(e => e.t === 'activity' && e.id === 'ok' ? [e.activity.durationMs] : []).at(-1), 29201)
  // 턴 밖에서 다시 이어 돌린 것(같은 task_id, 다른 tool_use_id)과 이전 실행의 늦은 알림
  let changes = 0
  session.onSubagents!(() => { changes++ })
  sys('task_started', { task_id: 'T-ok', run_id: 'new', tool_use_id: 'send', task_type: 'local_agent', is_backgrounded: true })
  sys('task_notification', { task_id: 'T-ok', run_id: 'old', tool_use_id: 'ok', status: 'failed' })
  sys('task_notification', { task_id: 'T-ok', tool_use_id: 'ok', status: 'failed' })
  sys('task_started', { task_id: 'T-old', tool_use_id: 'send2', task_type: 'local_agent', is_backgrounded: true, description: 'old' })
  await waitFor(() => changes === 2)
  assert.deepEqual([...session.subagents!()], [['ok', 'started'], ['bad', 'failed'], ['stop', 'interrupted'], ['moved', 'completed'], ['refused', 'failed'], ['send2', 'started']])
  sys('task_notification', { task_id: 'T-ok', run_id: 'new', tool_use_id: 'send', status: 'completed' })
  await waitFor(() => session.subagents!().get('ok') === 'completed')
  child.exit()
  await waitFor(() => session.subagents!().get('send2') === 'interrupted')
})

test('official Claude records keep the real end of background subagents', () => {
  const use = (id: string, name = 'Agent') => ({ type: 'assistant', uuid: `u-${id}`, message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name, input: { description: id } }] } })
  const res = (id: string, toolUseResult: object) => ({ type: 'user', uuid: `r-${id}`, toolUseResult, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x' }] } })
  const note = (id: string, status: string, usage = '') => `<task-notification>\n<task-id>t</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>\n${usage}</task-notification>`
  const launch = (id: string) => [use(id), res(id, { status: 'async_launched', agentId: `A-${id}`, isAsync: true })]
  const records: any[] = [...launch('done'), ...launch('fail'), ...launch('queued'), ...launch('lost'), ...launch('again'), use('sync'), res('sync', { status: 'completed', agentId: 'A-sync', totalDurationMs: 5000 }),
    { type: 'user', uuid: 'n1', origin: { kind: 'task-notification' }, message: { content: note('done', 'completed', '<result>x <duration_ms>1</duration_ms></result>\n<usage><subagent_tokens>9</subagent_tokens><duration_ms>29201</duration_ms></usage>\n') } },
    { type: 'attachment', uuid: 'n2', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: note('fail', 'failed') } },
    { type: 'queue-operation', operation: 'enqueue', content: note('queued', 'completed') },
    { type: 'user', uuid: 'n3', origin: { kind: 'task-notification' }, message: { content: note('again', 'completed') } },
    { type: 'user', uuid: 'typed', message: { content: note('lost', 'completed') } },
    use('send', 'SendMessage'), res('send', { success: true, resumedAgentId: 'A-again' }),
    { type: 'attachment', uuid: 'n4', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: note('again', 'completed') } }]
  // getSessionMessages는 toolUseResult와 알림 첨부를 주지 않는다
  const read = () => mapClaudeMessages(withLocalCommands(records.filter(x => x.type === 'user' || x.type === 'assistant').map(({ toolUseResult: _, ...x }) => x), records), 'account')
    .filter(m => m.activity?.name === 'Agent').map(m => [m.id, m.activity!.status])
  assert.deepEqual(read(), [['done', 'completed'], ['fail', 'failed'], ['queued', 'completed'], ['lost', 'interrupted'], ['again', 'interrupted'], ['sync', 'completed']])
  records.push({ type: 'user', uuid: 'n5', origin: { kind: 'task-notification' }, message: { content: note('send', 'completed') } })
  assert.deepEqual(read()[4], ['again', 'completed'])
  const durations = mapClaudeMessages(withLocalCommands(records.filter(x => x.type === 'user' || x.type === 'assistant').map(({ toolUseResult: _, ...x }) => x), records), 'account')
    .flatMap(m => m.activity?.durationMs === undefined ? [] : [[m.id, m.activity.durationMs]])
  assert.deepEqual(durations, [['done', 29201], ['sync', 5000]])
  assert.deepEqual(['running', 'interrupted', 'failed', 'completed'].map(x => claudeToolState(x, false)), ['progress', 'stopped', 'failure', 'success'])
})

test('lead chat keeps a background subagent row running after the turn until its end arrives', async () => {
  const f = fixture()
  const service = f.createService()
  const { id } = service.create(f.project.id, '서브에이전트', 'claude')
  const background: [string, boolean][] = []
  service.onLeadWorkChanged = (id, activity) => background.push([id, !!activity.subagents])
  // 실제 어댑터처럼 여는 때부터 상태와 변경 알림을 준다
  let state: 'started' | 'completed' | 'interrupted' | undefined, changed = () => {}
  const open = f.adapters.claude.open.bind(f.adapters.claude)
  f.adapters.claude.open = async o => Object.assign(await open(o), {
    subagents: () => new Map(state ? [['agent', state] as const] : []), onSubagents: (h: () => void) => { changed = h } })
  try {
    service.send(id, '시작')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const lead = f.adapters.claude.sessions[0]
    lead.emit({ t: 'activity', id: 'agent', activity: { name: 'Agent', status: 'running' } })
    state = 'started'; changed()
    lead.emit({ t: 'done', text: '끝' })
    await waitFor(() => !service.snapshot(id).active)
    const status = () => service.snapshot(id).messages.find(m => m.id === 'agent')?.activity?.status
    const account = service.snapshot(id).account!.id
    assert.equal(status(), 'running')
    assert.deepEqual(service.chattingAccounts(), [account])
    assert.equal(workActivityLabel(service.leadWork(id)), '서브에이전트 1개 작업 중')
    const version = service.snapshot(id).version
    state = 'completed'; changed()
    assert.equal(status(), 'completed')
    assert.deepEqual(service.chattingAccounts(), [])
    assert.ok(service.snapshot(id).version > version)
    state = 'started'; changed()
    await service.closeAccount(account)
    assert.equal(status(), 'interrupted')
    assert.deepEqual(background.map(([, active]) => active), [false, false, true, true, false, true, false])
    assert.equal(background.at(-1)?.[0], service.currentId(id))
  } finally { await f.cleanup() }
})

test('work status text distinguishes the role, agents and background tasks', () => {
  const cases: [WorkActivity, string | undefined][] = [
    [{}, undefined],
    [{ lead: true }, '리드 작업 중'],
    [{ worker: true }, '팀원 진행 중'],
    [{ subagents: 2 }, '서브에이전트 2개 작업 중'],
    [{ background: 3 }, '백그라운드 작업 3개 진행 중'],
    [{ lead: true, subagents: 2 }, '리드 작업 중 · 서브에이전트 2개'],
    [{ worker: true, subagents: 2 }, '팀원 진행 중 · 서브에이전트 2개'],
    [combineWorkActivity([{ subagents: 1, background: 2 }, { subagents: 2 }]), '서브에이전트 3개·백그라운드 2개 진행 중']
  ]
  for (const [activity, label] of cases) assert.equal(workActivityLabel(activity), label)
})

test('only the lead progress label shows the single command and preserves the active turn', () => {
  const single = { background: 1, backgroundTexts: ['npm run dev'] }
  assert.equal(leadProgressLabel(single), '백그라운드 실행 중: npm run dev')
  assert.equal(leadProgressLabel({ ...single, lead: true }), '리드 작업 중 · 백그라운드 실행 중: npm run dev')
  assert.equal(workActivityLabel(single), '백그라운드 작업 1개 진행 중')
  const multiple = combineWorkActivity([single, { background: 1, backgroundTexts: ['npm test'] }])
  assert.deepEqual(multiple.backgroundTexts, ['npm run dev', 'npm test'])
  assert.equal(leadProgressLabel(multiple), '백그라운드 작업 2개 진행 중')
  assert.equal(leadProgressLabel({ ...single, subagents: 1 }), '서브에이전트 1개·백그라운드 1개 진행 중')
})

test('Claude background activity follows the official snapshot and skips ambient work', async () => {
  const child = new FakeChild()
  const session = await new ClaudeAdapter((() => child.asChild()) as SpawnCli).open({ ...options('claude'), role: 'worker' })
  const snapshots: [boolean, number, number][] = []
  onClaudeBackgroundChanged(session, () => {
    const { subagents, background } = claudeTaskActivity(session)!
    snapshots.push([claudeBackgroundActive(session)!, subagents, background])
  })
  const ambient = { task_id: 'watcher', task_type: 'local_agent', ambient: true }
  const level = (...tasks: object[]) => child.emitMessage({ type: 'system', subtype: 'background_tasks_changed', tasks })
  const result = collect(session.send('go')); await tick()
  level(ambient, { task_id: 'shell', task_type: 'local_bash' })
  level(ambient, { task_id: 'shell', task_type: 'local_bash', description: 'first' }, { task_id: 'agent', task_type: 'local_agent', description: 'agent' })
  assert.deepEqual(session.backgroundTexts!(), ['first'])
  assert.deepEqual(session.backgroundIds!(), ['shell'])
  let responseId = 'other'
  child.onWrite = m => {
    assert.equal(m.request.subtype, 'get_task_output')
    assert.equal(m.request.task_id, 'shell')
    child.emitMessage({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success',
      response: { task_id: responseId, output: '\x1b[31m<test>\x1b[0m', truncated: true } } })
  }
  assert.equal(await session.backgroundOutput!('shell'), undefined)
  responseId = 'shell'
  assert.deepEqual(await session.backgroundOutput!('shell'), { text: '<test>', truncated: true })
  child.onWrite = () => undefined
  level(ambient, { task_id: 'shell', task_type: 'local_bash', description: 'second' }, { task_id: 'agent', task_type: 'local_agent' })
  assert.deepEqual(session.backgroundTexts!(), ['second'])
  child.emitMessage({ type: 'system', subtype: 'task_started', task_id: 'agent', task_type: 'local_agent', is_backgrounded: true })
  assert.equal(claudeTaskActivity(session)?.subagents, 1)
  level(ambient)
  child.emitMessage({ type: 'system', subtype: 'task_started', ...ambient, is_backgrounded: true, description: 'watcher' })
  child.emitMessage({ type: 'result', result: 'done' })
  assert.deepEqual((await result).filter(event => event.t === 'done'), [{ t: 'done', text: 'done' }])
  assert.deepEqual(snapshots, [[true, 0, 1], [true, 1, 1], [true, 1, 1], [false, 0, 0]])
  assert.equal(session.subagents!().has('watcher'), false)
  await session.close()
})

test('Claude counts a foreground agent once while official events move it to the background', async () => {
  const child = new FakeChild()
  const session = await new ClaudeAdapter((() => child.asChild()) as SpawnCli).open(options('claude'))
  const sys = (subtype: string, fields: object) => child.emitMessage({ type: 'system', subtype, ...fields })
  const count = () => claudeTaskActivity(session)?.subagents
  sys('background_tasks_changed', { tasks: [] })
  const task = { task_id: 'agent', run_id: 'run', task_type: 'local_agent', description: 'check' }
  sys('task_started', { ...task, is_backgrounded: false })
  assert.equal(count(), 1)
  sys('task_updated', { ...task, patch: { is_backgrounded: true } })
  assert.equal(count(), 1)
  sys('background_tasks_changed', { tasks: [task] })
  assert.equal(count(), 1)
  sys('task_updated', { ...task, patch: { status: 'killed' } })
  assert.equal(session.subagents!().get('agent'), 'interrupted')
  sys('background_tasks_changed', { tasks: [] })
  assert.equal(count(), 0)
  await session.close()
})

test('Codex exec process exit settles a held successful turn and clears unfinished subagents', async () => {
  const child = new FakeChild()
  child.stdin = new Writable({ write: (_chunk, _encoding, done) => done() })
  const session = await new CodexAdapter((() => child.asChild()) as SpawnCli).open({ ...options('codex'), role: 'worker' })
  const result = collect(session.send('go')); await tick()
  child.emitMessage({ type: 'item.completed', item: { id: 'spawn', type: 'collab_tool_call', agents_states: { child: { status: 'running' } } } })
  child.emitMessage({ type: 'item.completed', item: { id: 'reply', type: 'agent_message', text: 'done' } })
  child.emitMessage({ type: 'turn.completed' })
  assert.equal(session.subagents!().get('child'), 'started')
  child.exit()
  const events = await result
  assert.deepEqual(events.filter(e => e.t === 'subagent').map(e => e.state), ['started', 'interrupted'])
  assert.deepEqual(events.filter(e => e.t === 'done' || e.t === 'error'), [{ t: 'done', text: 'done' }])
})

test('Codex exec collab states keep the team account and progress card working after turn completion', async () => {
  const f = fixture()
  for (const adapter of Object.values(f.adapters)) adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 30 }], checkedAt: Date.now() })
  const service = f.createService()
  const { id } = service.create(f.project.id, '팀원 작업 중', 'claude')
  const child = new FakeChild()
  child.stdin = new Writable({ write: (_chunk, _encoding, done) => done() })
  const real = new CodexAdapter((() => child.asChild()) as SpawnCli)
  f.adapters.codex.open = opts => real.open(opts)
  let cards: ProgressState = []
  service.orchestra.onProgress = message => { consumeWorkerEvent(message, action => { cards = progressReducer(cards, action) }) }
  const collab = (states: Record<string, string>) => child.emitMessage({ type: 'item.completed', item: {
    type: 'collab_tool_call', id: 'collab', agents_states: Object.fromEntries(Object.entries(states).map(([id, status]) => [id, { status }]))
  } })
  try {
    const { taskIds: [taskId] } = service.orchestra.dispatch(id, [{ title: '확인', prompt: '읽기 전용 조회', files: [], readOnly: true, worker: 'codex' }])
    await waitFor(() => child.stdin.writableEnded)
    child.emitMessage({ type: 'thread.started', thread_id: 'exec-worker' })
    child.emitMessage({ type: 'item.started', item: { id: 'cmd', type: 'command_execution', status: 'in_progress' } })
    collab({ first: 'pending_init', second: 'running' })
    assert.equal(workerProgressLabel(cards[0].workActivity), '팀원 진행 중 · 서브에이전트 2개')
    child.emitMessage({ type: 'turn.completed' })
    collab({ first: 'completed' })
    await waitFor(() => cards[0]?.subagents[0]?.state === 'completed')
    assert.equal(service.orchestra.status(id, taskId)[0].status, 'running')
    assert.equal(service.orchestra.workingAccounts().length, 1)
    assert.equal(workerProgressLabel(cards[0].workActivity), '서브에이전트 1개 작업 중')
    assert.equal(workerProgressLabel(service.orchestra.workerView(id).tasks[0].workActivity), '서브에이전트 1개 작업 중')
    collab({ second: 'errored' })
    await waitFor(() => cards[0].status === 'done')
    assert.deepEqual(service.orchestra.workingAccounts(), [])
    assert.deepEqual(cards[0].subagents.map(sub => sub.state), ['completed', 'failed'])
  } finally {
    if (child.exitCode === null) child.exit()
    await f.cleanup()
  }
})

// Codex 0.172.0 app-server 실측 순서(모델·시각 등은 뺌)
test('Codex child finishing after the lead turn, and a rerun of the same child, update the same subagent', async () => {
  const child = codexChild()
  const session = await new CodexAdapter((() => child.asChild()) as SpawnCli).open(options('codex'))
  const result = collect(session.send('go')); await tick()
  const states: string[] = []
  session.onSubagents!(() => { states.push(session.subagents!().get('child-1')!) })
  const item = (method: string, id: string, kind: string) => child.emitMessage({ method: `item/${method}`, params: { threadId: 'thread-1', item: { type: 'subAgentActivity', id, kind, agentThreadId: 'child-1', agentPath: '/root/calc' } } })
  const turn = (threadId: string, id: string, status: string) => child.emitMessage({ method: status === 'inProgress' ? 'turn/started' : 'turn/completed', params: { threadId, turn: { id, status } } })
  item('started', 'call_1', 'started'); item('completed', 'call_1', 'started')
  turn('child-1', 'c1', 'inProgress')
  turn('thread-1', 'turn-1', 'completed')
  const events = await result
  assert.deepEqual(events.flatMap(e => e.t === 'activity' ? [e.activity.taskId] : []), ['child-1', 'child-1'])
  assert.deepEqual(states, ['started'])
  item('started', 'subagent-completed-c1', 'completed'); turn('child-1', 'c1', 'completed'); item('completed', 'subagent-completed-c1', 'completed')
  await waitFor(() => states.length === 2)
  turn('thread-1', 'turn-2', 'inProgress')
  item('started', 'call_2', 'interacted'); turn('child-1', 'c2', 'inProgress'); item('completed', 'call_2', 'interacted')
  await waitFor(() => states.length === 3)
  item('started', 'subagent-completed-c2', 'completed'); turn('child-1', 'c2', 'completed'); item('completed', 'subagent-completed-c2', 'completed')
  turn('thread-1', 'turn-2', 'completed')
  await waitFor(() => states.length === 4); await tick()
  assert.deepEqual(states, ['started', 'completed', 'started', 'completed'])
  const record = (...kinds: string[]) => parseCodexTurns([{ id: 't', items: kinds.map((kind, i) => ({ type: 'subAgentActivity', id: `i${i}`, kind, agentThreadId: 'child-1', agentPath: '/root/calc' })) }], 'account')[0].activity!.status
  assert.equal(record('started'), 'interrupted'); assert.equal(record('started', 'completed', 'interacted'), 'completed')
  await session.close()
})

test('worker turn and card stay open until its background subagent finishes', async () => {
  const child = new FakeChild()
  const session = await new ClaudeAdapter((() => child.asChild()) as SpawnCli).open({ ...options('claude'), role: 'worker' })
  let cards: ProgressState = []
  const result = (async () => { for await (const event of session.send('go')) consumeWorkerEvent({ conversationId: 'c', taskId: 'w', event } as unknown as ChatEvent, action => { cards = progressReducer(cards, action) }) })()
  await tick()
  child.emitMessage({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Agent', input: { description: 'x', run_in_background: true } }] } })
  child.emitMessage({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'T' }] })
  child.emitMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'launched' }] } })
  child.emitMessage({ type: 'result', result: 'waiting' })
  await waitFor(() => cards[0]?.subagents.length === 1); await tick()
  assert.equal(cards[0].status, 'running'); assert.equal(cards[0].subagents[0].state, 'started')
  child.emitMessage({ type: 'system', subtype: 'task_notification', task_id: 'T', tool_use_id: 'a', status: 'completed' })
  child.emitMessage({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
  child.emitMessage({ type: 'result', result: 'done' })
  await result
  assert.equal(cards[0].subagents[0].state, 'completed')
  await session.close()
})

test('Codex subAgentActivity started/completed/interrupted become subagent events once each', async () => {
  const child = codexChild()
  const session = await new CodexAdapter((() => child.asChild()) as SpawnCli).open(options('codex'))
  const result = collect(session.send('go')); await tick()
  const item = (kind: string, id: string) => ({ id, type: 'subAgentActivity', kind, agentThreadId: 'child-1', agentPath: '/root/check' })
  for (const [kind, id] of [['started', 'c1'], ['completed', 'c2'], ['interrupted', 'c3']]) {
    child.emitMessage({ method: 'item/started', params: { threadId: 'thread-1', item: item(kind, id) } })
    child.emitMessage({ method: 'item/completed', params: { threadId: 'thread-1', item: item(kind, id) } })
  }
  child.emitMessage({ method: 'item/completed', params: { threadId: 'thread-1', item: { id: 'w', type: 'collabAgentToolCall', tool: 'wait', agentsStates: { 'child-2': { status: 'running' } } } } })
  child.emitMessage({ method: 'item/completed', params: { threadId: 'thread-1', item: { id: 'w2', type: 'collabAgentToolCall', tool: 'wait', agentsStates: {} } } })
  child.emitMessage({ method: 'turn/completed', params: { turn: {} } })
  const events = await result
  assert.deepEqual(events.filter(e => e.t === 'subagent'), [
    { t: 'subagent', id: 'child-1', name: '/root/check', state: 'started' }, { t: 'subagent', id: 'child-1', name: '/root/check', state: 'completed' },
    { t: 'subagent', id: 'child-1', name: '/root/check', state: 'interrupted' }, { t: 'subagent', id: 'child-2', name: 'child-2', state: 'started' }])
  assert.equal(events.some(e => e.t === 'tool' && e.name === 'subAgentActivity'), false)
  await session.close()
})

const run = (actions: ProgressAction[], from: ProgressState = []) => actions.reduce(progressReducer, from)

test('progress reducer: step text, elapsed, nesting, collapse when done', () => {
  let s = run([{ t: 'begin', id: 'c', who: '총괄 Claude', at: 1000 }, { t: 'begin', id: 'c', who: '다시', at: 1500 }])
  assert.equal(s.length, 1)
  assert.equal(isCollapsedByDefault(s[0]), false)
  s = run([{ t: 'tool', id: 'c', name: 'Read\n a.ts', phase: 'start', at: 2000 }], s)
  assert.equal(s[0].step, '작업 중: Read a.ts')
  s = run([{ t: 'tool', id: 'c', name: 'id', phase: 'end', at: 2100 }], s)
  assert.equal(s[0].step, '작업 중: Read a.ts')
  assert.ok(stepText('x'.repeat(200)).length <= 90 && stepText('x'.repeat(200)).endsWith('…'))
  s = run([{ t: 'subagent', id: 'c', sub: 'a', name: '검토자', state: 'started', at: 3000 }, { t: 'subagent', id: 'c', sub: 'b', name: '찾기', state: 'started', at: 3100 },
    { t: 'subagent', id: 'c', sub: 'a', name: '검토자', state: 'completed', at: 5000 }], s)
  assert.deepEqual(s[0].subagents.map(x => [x.id, x.state, elapsedMs(x, 9000)]), [['a', 'completed', 2000], ['b', 'started', 5900]])
  assert.equal(elapsedMs(s[0], 4000), 3000)
  s = run([{ t: 'end', id: 'c', status: 'done', at: 8000 }, { t: 'tool', id: 'c', name: 'late', phase: 'start', at: 8100 }, { t: 'end', id: 'c', status: 'error', at: 8200 }], s)
  assert.equal(s[0].status, 'done'); assert.equal(s[0].step, '작업 중: Read a.ts')
  assert.equal(elapsedMs(s[0], 99999), 7000)
  assert.equal(s[0].subagents[1].state, 'interrupted')
  assert.equal(isCollapsedByDefault(s[0]), true)
  assert.equal(formatElapsed(65000), '1분 5초')
})

test('worker events carry task identity and build separate cards without changing lead text', async () => {
  const f = fixture()
  for (const adapter of Object.values(f.adapters)) adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 30 }], checkedAt: Date.now() })
  const service = f.createService()
  const { id } = service.create(f.project.id, '진행 시험', 'claude')
  const forwarded: ChatEvent[] = []
  let cards = run([{ t: 'begin', id: 'lead', who: '총괄 Claude', at: 1 }])
  let leadText = '총괄 답변'
  service.orchestra.onProgress = message => {
    forwarded.push(message)
    if (consumeWorkerEvent(message, action => { cards = progressReducer(cards, action) })) return
    if (message.event.t === 'text') leadText += message.event.delta
  }
  try {
    service.send(id, '총괄 진행')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    f.adapters.claude.sessions[0].emit({ t: 'text', id: 'lead-reply', delta: leadText })
    await waitFor(() => service.snapshot(id).messages.some(m => m.id === 'lead-reply' && m.text === leadText))
    const { taskIds } = service.orchestra.dispatch(id, [
      { title: '첫 작업', prompt: '읽기 전용 조회만', files: [], readOnly: true, worker: 'codex' },
      { title: '둘째 작업', prompt: '읽기 전용 검토만', files: [], readOnly: true, worker: 'codex' }
    ])
    assert.deepEqual(service.snapshot(id).messages.slice(-3).map(m => [m.kind, m.text]), [
      [null, '총괄 답변'], ['task_dispatch', '팀에 맡김 · 첫 작업'], ['task_dispatch', '팀에 맡김 · 둘째 작업']
    ])
    assert.deepEqual(cards.map(c => c.id), ['lead', ...taskIds])
    await waitFor(() => f.adapters.codex.sessions.length === 2 && f.adapters.codex.sessions.every(s => s.sent.length > 0))
    const worker = f.adapters.codex.sessions[0]
    worker.emit({ t: 'text', id: 'worker-reply', delta: '워커 내부 답변' })
    worker.emit({ t: 'tool', name: 'Read', phase: 'start' })
    worker.emit({ t: 'subagent', id: 'check', name: '검토', state: 'started' })
    await waitFor(() => cards[1].subagents.length === 1)
    assert.equal(cards[1].step, '작업 중: Read')
    assert.equal(cards[1].title, '첫 작업')
    assert.match(cards[1].who, /리드가 Codex에게 맡겼습니다/)
    const textEvent = forwarded.find(e => e.event.t === 'text')!
    assert.equal(textEvent.taskId, taskIds[0])
    assert.equal(textEvent.taskTitle, '첫 작업')
    assert.equal(textEvent.accountName, f.adapters.codex.opens[0].acc.name)
    assert.equal(textEvent.conversationId, service.currentId(id))
    assert.equal(leadText, '총괄 답변')
    assert.deepEqual(service.snapshot(id).messages.filter(m => m.role === 'lead').map(m => m.text), [leadText])
    assert.equal(cards[0].step, '')
    assert.equal(cards[2].subagents.length, 0)
    worker.emit({ t: 'done', text: '완료' })
    await waitFor(() => cards[1].status === 'done')
    assert.equal(cards[1].subagents[0].state, 'interrupted')
    f.adapters.codex.sessions[1].emit({ t: 'error', code: 'process', message: '실패' })
    await waitFor(() => cards[2].status === 'error')
    await waitFor(() => service.orchestra.status(id, taskIds[1])[0].status === 'error')
    service.orchestra.continue(id, taskIds[0], '다시 조회')
    await waitFor(() => worker.sent.length === 2)
    assert.equal(cards.length, 3)
    assert.equal(cards[1].status, 'running')
    await service.orchestra.cancel(id, taskIds[0])
    assert.equal(cards[1].status, 'stopped')
    assert.equal(cards[0].status, 'running')
    assert.equal(consumeWorkerEvent({ conversationId: id, event: { t: 'text', id: 'lead-reply', delta: '총괄' }, version: 5 }, () => assert.fail()), false)
  } finally { await f.cleanup() }
})


test('progress cards stay with their request, including workers that finish after another request', () => {
  const messages = ['first', 'second'].map((id, i) => ({ id, role: 'user' as const, kind: null, text: id, accountId: null, provider: null, createdAt: i }))
  let cards = run([{ t: 'begin', id: 'lead-first', requestId: 'first', who: '총괄', at: 1 }])
  const worker: ChatEvent = { conversationId: 'c', requestId: 'first', taskId: 'worker', event: { t: 'task', status: 'running' }, version: 0 }
  consumeWorkerEvent(worker, a => { cards = progressReducer(cards, a) }, 2)
  cards = run([{ t: 'end', id: 'lead-first', status: 'done', at: 3 },
    { t: 'begin', id: 'lead-second', requestId: 'second', who: '총괄', at: 4 },
    { t: 'begin', id: 'fallback', who: '워커', at: 5 }], cards)
  consumeWorkerEvent({ ...worker, event: { t: 'idle' } }, a => { cards = progressReducer(cards, a) }, 6)
  const groups = cardsByRequest(cards, messages)
  assert.deepEqual(groups.get('first')?.map(c => c.id), ['lead-first', 'worker'])
  assert.deepEqual(groups.get('second')?.map(c => c.id), ['lead-second'])
  assert.ok(groups.get('first')?.every(isCollapsedByDefault))
  assert.equal(cardsByRequest(cards, []).get('first')?.length, 2)
})

const message = (id: string, role: Message['role'], fields: Partial<Message> = {}): Message =>
  ({ id, role, kind: null, text: 'same text', accountId: null, provider: null, createdAt: 0, ...fields })

test('lead card stays above the reply after completion and tracks request history replacements', () => {
  let cards = run([
    { t: 'begin', id: 'lead', requestId: 'echo', who: '리드', at: 1 }
  ])
  const request = message('history-request', 'user', { sourceIds: ['echo'] })
  const answer = message('history-answer', 'lead', { sourceIds: ['earlier-reply', 'final-reply'] })
  const unrelated = [message('later-request', 'user'), message('later-answer', 'lead')]
  const anchors = (...messages: Message[]) => [...cardsByRequest([...cards, ...cards], messages)].map(([id, group]) => [id, group.length])
  assert.deepEqual(anchors(request, answer, ...unrelated), [[request.id, 1]])
  cards = run([{ t: 'end', id: 'lead', status: 'done', at: 2 }], cards)
  assert.deepEqual(anchors(request, message('final-reply', 'lead'), ...unrelated), [[request.id, 1]])
  assert.deepEqual(anchors(request, answer, ...unrelated), [[request.id, 1]])
  assert.deepEqual(anchors(request, ...unrelated), [[request.id, 1]])
})

test('a late worker result moves only the matching task card', () => {
  let cards = run([
    { t: 'begin', id: 'lead', requestId: 'request', who: '리드', at: 1 },
    { t: 'end', id: 'lead', status: 'done', at: 2 }
  ])
  const worker: ChatEvent = { conversationId: 'c', requestId: 'request', taskId: 'task', version: 0, event: { t: 'task', status: 'running' } }
  const dispatch = (a: ProgressAction) => { cards = progressReducer(cards, a) }
  consumeWorkerEvent(worker, dispatch, 1)
  consumeWorkerEvent({ ...worker, event: { t: 'idle' } }, dispatch, 3)
  const transcript = [message('request', 'user'), message('answer', 'lead'), message('next', 'user'),
    message('wrong-result', 'worker', { kind: 'task_result', taskId: 'other' }),
    message('question', 'worker', { kind: 'task_question', taskId: 'task' })]
  const placements = (...extra: Message[]) => [...cardsByRequest(cards, [...transcript, ...extra])].map(([id, group]) => [id, group.map(card => card.id)])
  const original = [['request', ['lead', 'task']]]
  assert.deepEqual(placements(), original)
  const result = message('result', 'worker', { kind: 'task_result', taskId: 'task' })
  const historyResult = message('history-result', 'worker', { kind: 'task_result', taskId: 'task', sourceIds: [result.id] })
  assert.deepEqual(placements(result), [['request', ['lead']], ['result', ['task']]])
  assert.deepEqual(placements(historyResult), [['request', ['lead']], ['history-result', ['task']]])
  consumeWorkerEvent({ ...worker, requestId: 'next' }, dispatch, 4)
  assert.deepEqual(placements(historyResult), original)
})

test('sandbox notice is stored once per account in the triggering chat and deferred outside chat', async () => {
  const f = fixture()
  const service = f.createService()
  const first = service.create(f.project.id, '첫 대화', 'codex').id
  const second = service.create(f.project.id, '다른 대화', 'codex').id
  const show = (account: string, conversationId?: string) => showSandboxNotice(f.db, account, conversationId,
    () => service.infoMessage(conversationId!, account, '격리 실행 안내'))
  const account = service.snapshot(first).account!.id
  try {
    show(account)
    assert.equal(service.snapshot(first).messages.length, 0)
    show(account, first)
    show(account, second)
    assert.equal(service.snapshot(first).messages.filter(m => m.role === 'system').length, 1)
    assert.equal(service.snapshot(second).messages.length, 0)
    const other = service.create(f.project.id, 'Claude 대화', 'claude').id
    show(service.snapshot(other).account!.id, second)
    assert.equal(service.snapshot(second).messages.length, 1)
    assert.equal(f.notifications.filter(n => n.event.t === 'refresh').length, 2)
    const rows = f.db.prepare("SELECT key FROM settings WHERE key LIKE 'codexSandboxNotice:%'").all()
    assert.equal(rows.length, 2)
  } finally { await f.cleanup() }
})

const transcriptRows = (events: AiEvent[], provider: 'claude' | 'codex') => events.reduce<Message[]>((rows, event) =>
  event.t === 'text' || event.t === 'reply' || event.t === 'activity'
    ? applyTranscriptEvent(rows, event, 'account', provider) : rows, [])
const visibleRows = (rows: Message[]) => rows.map(({ id, text, activity }) => ({ id, text, activity }))

test('Claude live blocks match SDK record order after replacing streamed text by official IDs', async () => {
  const child = new FakeChild()
  const session = await new ClaudeAdapter((() => child.asChild()) as SpawnCli).open(options('claude'))
  try {
    const result = collect(session.send('go')); await tick()
    const stream = (event: object) => child.emitMessage({ type: 'stream_event', event })
    const start = (index: number, content_block: object) => stream({ type: 'content_block_start', index, content_block })
    const delta = (index: number, text: string) => stream({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })
    const tool = { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'sample.txt' } }
    const search = { type: 'server_tool_use', id: 'search-1', name: 'web_search', input: { query: 'documentation' } }
    const records = [
      { type: 'assistant', uuid: 'before', message: { id: 'm1', content: [{ type: 'text', text: 'first' }] } },
      { type: 'assistant', uuid: 'tool-record', message: { id: 'm1', content: [
        tool, search, { type: 'web_search_tool_result', tool_use_id: search.id, content: { type: 'web_search_tool_result_error', error_code: 'unavailable' } },
      ] } },
      { type: 'assistant', uuid: 'after', message: { id: 'm1', content: [{ type: 'text', text: 'second' }] } },
      { type: 'user', uuid: 'result', message: { content: [{ type: 'tool_result', tool_use_id: tool.id, content: 'read result body' }] } },
    ]
    stream({ type: 'message_start', message: { id: 'm1' } })
    start(0, { type: 'text', text: '' }); delta(0, 'first')
    start(1, tool)
    start(2, search)
    start(3, { type: 'text', text: '' }); delta(3, 'second')
    for (const record of records) child.emitMessage(record)
    child.emitMessage({ type: 'result', result: 'second' })
    const rows = transcriptRows(await result, 'claude')
    assert.deepEqual(rows.map(row => row.id), ['before', 'tool-1', 'search-1', 'after'])
    const history = mapClaudeMessages(records, 'account')
    assert.deepEqual(visibleRows(rows), visibleRows(history))
    assert.deepEqual(visibleRows(mergeTranscript([history[0], history[3]], rows)), visibleRows(history))
    assert.deepEqual(rows[1].activity, { name: 'Read', input: tool.input, status: 'completed', output: 'read result body' })
    assert.deepEqual(rows[2].activity, { name: 'web_search', input: search.input, status: 'failed', output: { type: 'web_search_tool_result_error', error_code: 'unavailable' } })
  } finally { await session.close() }
})

test('Codex live item order matches thread items, including completion-only activity', async () => {
  const child = codexChild()
  const session = await new CodexAdapter((() => child.asChild()) as SpawnCli).open(options('codex'))
  try {
    const result = collect(session.send('go')); await tick()
    const send = (method: string, payload: object) => child.emitMessage({ method, params: { threadId: 'thread-1', turnId: 'turn-1', ...payload } })
    const first = { type: 'agentMessage', id: 'first', text: 'first text' }
    const tool = { type: 'commandExecution', id: 'cmd', command: 'npm test', status: 'completed', aggregatedOutput: 'passed' }
    const search = { type: 'webSearch', id: 'search', query: 'docs' }
    const second = { type: 'agentMessage', id: 'second', text: 'second text' }
    send('item/started', { item: { ...first, text: '' } })
    send('item/started', { item: { ...tool, status: 'inProgress' } })
    send('item/agentMessage/delta', { itemId: first.id, delta: first.text })
    send('item/completed', { item: first })
    send('item/completed', { item: search })
    send('item/agentMessage/delta', { itemId: second.id, delta: second.text })
    send('item/completed', { item: tool })
    send('item/completed', { item: second })
    send('turn/completed', { turn: { id: 'turn-1' } })
    const events = await result
    assert.deepEqual(events.filter(event => event.t === 'activity' && event.id === 'cmd'), [
      { t: 'activity', id: 'cmd', activity: { name: 'commandExecution', type: 'commandExecution', status: 'inProgress', command: 'npm test', output: 'passed' } },
      { t: 'activity', id: 'cmd', activity: { name: 'commandExecution', type: 'commandExecution', status: 'completed', command: 'npm test', output: 'passed' } },
    ])
    const rows = transcriptRows(events, 'codex')
    assert.deepEqual(rows.map(row => row.id), ['first', 'cmd', 'search', 'second'])
    assert.deepEqual(visibleRows(rows), visibleRows(parseCodexTurns([{ id: 'turn-1', items: [first, tool, search, second] }], 'account')))
    assert.equal(rows[2].activity?.query, 'docs')
  } finally { await session.close() }
})

test('composer counts only active workers and worker questions', () => {
  const cards = run([
    { t: 'begin', id: 'lead', who: 'Claude', at: 1 },
    { t: 'begin', id: 'w1', taskId: 'w1', who: 'Codex', at: 1 },
    { t: 'begin', id: 'w2', taskId: 'w2', who: 'Codex', at: 1 },
    { t: 'begin', id: 'w3', taskId: 'w3', who: 'Codex', at: 1 },
    { t: 'end', id: 'w2', status: 'question', at: 2 },
    { t: 'end', id: 'w3', status: 'done', at: 2 },
  ])
  assert.deepEqual(activeWorkerCards(cards.slice(0, 1)), [])
  assert.deepEqual(activeWorkerCards(cards).map(card => card.id), ['w1', 'w2'])
})
