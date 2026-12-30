import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { MessengerRooms } from '../src/main/messenger/rooms'
import { ScheduleRepository } from '../src/main/schedule/repository'
import { Accounts } from '../src/main/accounts'
import { CodexAdapter } from '../src/main/adapters/codex'
import { RelayChild } from '../src/main/spawnThreads/relay'
import { Bridge, workerTools } from '../src/main/bridge'
import { WORKER_INSTRUCTIONS } from '../src/main/conversation/instructions'
import { Orchestra, type TaskMessage } from '../src/main/orchestra'
import { chooseWorker, headroom, type Candidate } from '../src/main/orchestra/choice'
import { comparisonWindow, usageGroup } from '../src/shared/usageWindows'
import { PermissionQueue } from '../src/main/permission'
import { migrate } from '../src/main/store/db'
import { migrations } from '../src/main/store/migrations'
import { fixture, postMcp, tick, waitFor } from './fakes'
import { workActivityLabel } from '../src/shared/ipc-types'

function setup() {
  const f = fixture()
  for (const adapter of Object.values(f.adapters)) adapter.readUsage = async () => ({ windows: [{ label: 'primary', minutes: 300, percent: 30 }], checkedAt: Date.now() })
  const service = f.createService()
  const conversation = service.create(f.project.id, '총괄', 'claude')
  return { ...f, service, id: conversation.id }
}
const input = { title: '기록', prompt: 'Write ok.', files: ['note.txt'], worker: 'codex' }

test('dispatch returns before opening; busy lead receives stored result only on the next turn; follow-up reuses worker session', async () => {
  const f = setup()
  try {
    f.service.send(f.id, '첫 질문')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    let release!: () => void
    f.adapters.codex.opening = new Promise<void>(r => { release = r })
    assert.throws(() => f.service.orchestra.dispatch(f.id, [{ ...input, worker: 'unknown-provider' }]), /Claude, Codex or a registered account ID/)
    const { taskIds: [taskId] } = f.service.orchestra.dispatch(f.id, [{ ...input, worker: 'Codex' }])
    assert.equal(f.adapters.codex.sessions.length, 0)
    await waitFor(() => f.adapters.codex.opens.length === 1)
    release()
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const worker = f.adapters.codex.sessions[0]
    worker.emit({ t: 'file', path: 'outside.txt', change: 'edit' })
    worker.emit({ t: 'done', text: '완료했습니다.' })
    await waitFor(() => f.service.orchestra.status(f.id, taskId)[0]?.status === 'done')
    assert.equal(f.adapters.claude.sessions[0].sent.length, 1)
    // 전하기 전에는 결과를 채팅에 따로 그리지 않는다
    assert.equal(f.service.snapshot(f.id).messages.some(m => m.kind === 'task_result'), false)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '총괄의 첫 답' })
    await waitFor(() => f.adapters.claude.sessions[0].sent.length === 2)
    const [header, body] = f.adapters.claude.sessions[0].sent[1].split('\n')
    assert.match(header, /^\[HANUL:task_result\]/)
    assert.deepEqual(JSON.parse(header.slice('[HANUL:task_result]'.length)).undeclaredFiles, ['outside.txt'])
    assert.equal(body, '완료했습니다.')
    await waitFor(() => f.service.snapshot(f.id).messages.some(m => m.kind === 'task_result'))
    const messages = f.service.snapshot(f.id).messages
    assert.equal(messages.find(m => m.kind === 'task_result')?.text, '완료했습니다.')
    assert.ok(!messages.some(m => m.role === 'system' && /목록 밖 파일|선언 밖 변경 파일/.test(m.text)))
    assert.equal((await f.service.orchestra.workerHistory(f.id, taskId)).result?.text, '완료했습니다.')
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '워커 결과 확인' })
    await waitFor(() => !f.service.snapshot(f.id).active)
    const row = f.service.orchestra.status(f.id, taskId)[0]
    assert.equal(row.status, 'done')
    assert.ok(row.session_id)
    assert.equal('result' in row, false); assert.equal('prompt' in row, false)
    f.service.orchestra.continue(f.id, taskId, '둘째 줄 추가')
    await waitFor(() => worker.sent.length === 2)
    assert.equal(f.adapters.codex.opens.length, 1)
    worker.emit({ t: 'done', text: '추가 완료' })
    await waitFor(() => f.adapters.claude.sessions[0].sent.length === 3)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '확인' })
  } finally { await f.cleanup() }
})

test('ten idle minutes closes the process; continue resumes the saved provider session', async t => {
  const f = setup(), messages: TaskMessage[] = []
  const runtime = new Orchestra(f.db, f.dir, f.adapters, new Accounts(f.db, f.dir, f.adapters), f.permissions, m => messages.push(m), () => {}, async () => {})
  runtime.lookup = () => ({ cwd: f.cwd, projectId: f.project.id, leadId: f.service.snapshot(f.id).account!.id })
  try {
    const { taskIds: [id] } = runtime.dispatch(f.id, [input])
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const first = f.adapters.codex.sessions[0]
    const close = first.close.bind(first)
    let closeReason: string | undefined
    first.close = async (reason?: string) => { closeReason = reason; await close() }
    first.emit({ t: 'done', text: 'ok' })
    await waitFor(() => messages.length === 1)
    t.mock.timers.tick(599999); assert.equal(first.closeCount, 0)
    t.mock.timers.tick(1); await tick(); assert.equal(first.closeCount, 1)
    assert.equal(closeReason, 'worker idle')
    runtime.continue(f.id, id, 'follow-up')
    await waitFor(() => !!f.adapters.codex.sessions[1]?.sent.length)
    assert.equal(f.adapters.codex.opens[1].resumeId, first.sessionId)
    assert.equal(f.adapters.codex.sessions[1].sessionId, first.sessionId)
    f.adapters.codex.sessions[1].emit({ t: 'done', text: 'ok2' })
    await waitFor(() => messages.length === 2)
  } finally { t.mock.timers.reset(); await runtime.close(); await f.cleanup() }
})

test('failed worker reports its error and an explicit follow-up resumes the saved thread', async () => {
  const f = setup(), messages: TaskMessage[] = []
  const runtime = new Orchestra(f.db, f.dir, f.adapters, new Accounts(f.db, f.dir, f.adapters), f.permissions, m => messages.push(m), () => {}, async () => {})
  runtime.lookup = () => ({ cwd: f.cwd, projectId: f.project.id, leadId: f.service.snapshot(f.id).account!.id })
  try {
    const { taskIds: [id] } = runtime.dispatch(f.id, [input])
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const first = f.adapters.codex.sessions[0]
    first.emit({ t: 'error', code: 'process', message: 'Process exited' })
    await waitFor(() => messages.length === 1)
    assert.equal(messages[0].task.status, 'error')
    assert.match(messages[0].text, /Process exited/)
    assert.equal(first.closeCount, 1)
    runtime.continue(f.id, id, '다시 이어서 확인')
    await waitFor(() => !!f.adapters.codex.sessions[1]?.sent.length)
    assert.equal(f.adapters.codex.opens[1].resumeId, first.sessionId)
    await runtime.cancel(f.id, id)
    assert.equal(runtime.status(f.id, id)[0].status, 'cancelled')
  } finally { await runtime.close(); await f.cleanup() }
})

for (const logoutFirst of [false, true]) {
  test(`removing a worker cancels its question and releases files (logout first: ${logoutFirst})`, async () => {
    const f = setup()
    try {
      const accounts = f.service['accounts'], runtime = f.service.orchestra
      accounts.confirm = async () => true
      accounts.closeSessions = id => f.service.closeAccount(id)
      Object.assign(f.adapters.codex, { logout: async () => {} })
      const extra = await accounts.add('codex')
      const { taskIds: [taskId] } = runtime.dispatch(f.id, [{ ...input, worker: extra.id }])
      await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
      const response = await postMcp(f.adapters.codex.opens[0].mcpServers![0], {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_lead', arguments: { question: 'Which line?' } }
      })
      await response.text()
      f.adapters.codex.sessions[0].emit({ t: 'done', text: '' })
      await waitFor(() => runtime.status(f.id, taskId)[0].status === 'question')
      const stopped: string[] = []
      runtime.onProgress = ({ taskId, event }) => {
        if (taskId && event.t === 'idle' && event.status === 'stopped') stopped.push(taskId)
      }
      if (logoutFirst) {
        assert.equal(await accounts.logout(extra.id), true)
        assert.equal(runtime.taskActivity().questions, 1)
        assert.deepEqual(stopped, [])
        assert.throws(() => runtime.dispatch(f.id, [input]), /File already assigned/)
      }
      assert.equal(await accounts.remove(extra.id), true)
      assert.equal(runtime.status(f.id, taskId)[0].status, 'cancelled')
      assert.equal(runtime.taskActivity().questions, 0)
      assert.deepEqual(stopped, [taskId])
      const { taskIds: [next] } = runtime.dispatch(f.id, [input])
      await runtime.cancel(f.id, next)
    } finally { await f.cleanup() }
  })
}

test('worker question reaches lead; popup includes account and title; read-only and file conflicts are enforced', async () => {
  const f = setup(), messages: TaskMessage[] = []
  const permissions = new PermissionQueue(() => {})
  const runtime = new Orchestra(f.db, f.dir, f.adapters, new Accounts(f.db, f.dir, f.adapters), permissions, m => messages.push(m), () => {}, async () => {})
  runtime.lookup = () => ({ cwd: f.cwd, projectId: f.project.id, leadId: f.service.snapshot(f.id).account!.id })
  try {
    assert.throws(() => runtime.dispatch(f.id, [{ ...input, files: [], prompt: 'read-only' }]), /readOnly/)
    assert.throws(() => runtime.dispatch(f.id, [{ ...input, readOnly: true }]), /readOnly/)
    const { taskIds: [id] } = runtime.dispatch(f.id, [input])
    assert.throws(() => runtime.dispatch(f.id, [input]), /File already assigned/)
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const worker = f.adapters.codex.sessions[0], options = f.adapters.codex.opens[0]
    assert.equal(options.role, 'worker'); assert.ok(options.instructions.includes(WORKER_INSTRUCTIONS))
    assert.doesNotMatch(options.instructions, /dispatch_tasks|continue_task/)
    assert.equal(workerTools.some(t => t.name === 'dispatch_tasks'), false)
    const server = options.mcpServers![0]
    assert.ok('command' in server)
    const pending = worker.handler({ id: 'permission', provider: 'codex', accountId: options.acc.id, accountName: options.acc.name, sessionId: worker.sessionId, kind: 'command', tool: 'shell', detail: 'write note', raw: {} })
    await waitFor(() => !!permissions.current())
    assert.equal(permissions.current()!.taskTitle, '기록')
    assert.equal(permissions.current()!.accountName, options.acc.name)
    permissions.answer('permission', 'allow'); assert.equal(await pending, 'allow')
    assert.equal(await worker.handler({ id: 'outside', provider: 'codex', accountId: options.acc.id, sessionId: worker.sessionId, kind: 'file', tool: 'fileChange', detail: '', raw: { changes: { 'other.txt': {} } } }), 'deny')
    const call = await postMcp(server, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_lead', arguments: { question: '어떤 줄인가요?' } } })
    assert.equal(call.status, 200)
    worker.emit({ t: 'done', text: '' })
    await waitFor(() => messages.length === 1)
    assert.equal(worker.cancelCount, 0)
    assert.equal(messages[0].kind, 'task_question'); assert.equal(messages[0].text, '어떤 줄인가요?')
    runtime.continue(f.id, id, '두 번째 줄')
    await waitFor(() => worker.sent.length === 2)
    worker.emit({ t: 'done', text: '완료' })
    await waitFor(() => messages.length === 2)
  } finally { await runtime.close(); permissions.denyAll('test'); await f.cleanup() }
})

test('choice compares five-hour remaining percent only, skips exhausted accounts, and prefers the teammate when headroom differs by less than 10', () => {
  const now = Date.now()
  const candidate = (id: string, percent: number, hours = 5, weekly = 10): Candidate => ({ account: { id, provider: id === 'lead' ? 'claude' : 'codex', name: id, home: id, workerModel: 'default' }, usage: { checkedAt: now, windows: [{ label: 'primary', minutes: 300, percent, resetsAt: now / 1000 + hours * 3600 }, { label: 'secondary', minutes: 10080, percent: weekly }] } })
  const lead = candidate('lead', 70), worker = candidate('worker', 79)
  assert.equal(chooseWorker([lead, worker], 'lead', undefined)?.account.id, 'worker')
  assert.equal(headroom(candidate('worker', 70, 1).usage), headroom(lead.usage))
  assert.equal(headroom(candidate('worker', 10, 5, 99).usage), -1)
  assert.equal(chooseWorker([candidate('worker', 99)], 'lead', undefined), undefined)
  assert.equal(chooseWorker([lead, worker], 'lead', 'codex')?.account.id, 'worker')
  assert.equal(chooseWorker([lead, worker], 'lead', 'Codex')?.account.id, 'worker')
})

test('usage without a known period compares the most-used window and stays in the free group', () => {
  const windows: Candidate['usage']['windows'] = [{ label: '5시간', percent: 12 }, { label: 'secondary', percent: 65 }]
  assert.equal(comparisonWindow(windows), windows[1])
  assert.equal(usageGroup(windows), 'free')
  assert.equal(headroom({ windows, checkedAt: 0 }), 35)
  assert.equal(headroom({ windows: [], checkedAt: 0 }), -1)
})

test('free accounts (no five-hour window) compare only within their group; paid first unless freeAccountsFirst', () => {
  const now = Date.now()
  const paid = (id: string, percent: number): Candidate => ({ account: { id, provider: 'codex', name: id, home: id, workerModel: 'default' }, usage: { checkedAt: now, windows: [{ label: '5시간', minutes: 300, percent }, { label: '7일', minutes: 10080, percent: 10 }] } })
  const free = (id: string, percent: number): Candidate => ({ account: { id, provider: 'codex', name: id, home: id, workerModel: 'default' }, usage: { checkedAt: now, windows: [{ label: '30일', minutes: 43200, percent }] } })
  const claudeLead: Candidate = { account: { id: 'lead', provider: 'claude', name: 'lead', home: 'lead', workerModel: 'default' }, usage: { checkedAt: now, windows: [{ label: 'five_hour', key: 'five_hour', percent: 50 }, { label: 'seven_day', key: 'seven_day', percent: 10 }] } }
  assert.equal(headroom(free('f', 3).usage), 97)
  assert.equal(headroom(claudeLead.usage), 50)
  // 무료가 더 여유 있어도 기본은 유료 묶음 먼저
  assert.equal(chooseWorker([claudeLead, paid('p', 59), free('f', 1)], 'lead')?.account.id, 'p')
  assert.equal(chooseWorker([claudeLead, paid('p', 59), free('f', 1)], 'lead', undefined, 30, true)?.account.id, 'f')
  // 유료 팀원이 한도면 무료 묶음, 리드(유료)와는 비교하지 않는다
  assert.equal(chooseWorker([claudeLead, paid('p', 99), free('f', 80)], 'lead')?.account.id, 'f')
  // 리드는 같은 묶음 팀원과만 비교
  assert.equal(chooseWorker([claudeLead, paid('p', 90)], 'lead')?.account.id, 'lead')
  assert.equal(chooseWorker([claudeLead, paid('p', 59), free('f', 0)], 'lead')?.account.id, 'p')
  assert.equal(chooseWorker([free('f', 99)], 'lead'), undefined)
})

test('account discovery excludes logged-out accounts; worker uses account model; all exhausted accounts notify chat', async () => {
  const f = setup(), notices: string[] = [], messages: TaskMessage[] = []
  const accounts = new Accounts(f.db, f.dir, f.adapters)
  // login status is remembered per account (re-read only on login/logout/recheck), so set it before the first read
  f.adapters.claude.loginStatus = async () => 'logged_out'
  await accounts.list()
  const codex = (f.db.prepare("SELECT id FROM accounts WHERE provider='codex'").get() as { id: string }).id
  f.db.prepare("UPDATE accounts SET worker_model='account-model' WHERE id=?").run(codex)
  const runtime = new Orchestra(f.db, f.dir, f.adapters, accounts, f.permissions, m => messages.push(m), (_id, text) => notices.push(text), async () => {})
  runtime.lookup = () => ({ cwd: f.cwd, projectId: f.project.id, leadId: f.service.snapshot(f.id).account!.id })
  try {
    assert.deepEqual((await runtime.candidates()).map(c => c.account.provider), ['codex'])
    const usage = await runtime.call(f.id, 'get_usage', {}) as { provider: string; login: string; usage: unknown }[]
    assert.equal(usage.find(u => u.provider === 'claude')!.login, 'logged_out')
    assert.equal(usage.find(u => u.provider === 'claude')!.usage, null)
    runtime.dispatch(f.id, [input])
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    assert.equal(f.adapters.codex.opens[0].model, 'account-model')
    f.adapters.codex.sessions[0].emit({ t: 'done', text: 'ok' })
    await waitFor(() => messages.length === 1)
    const exhausted = new Accounts(f.db, f.dir, f.adapters)
    f.adapters.codex.readUsage = async () => ({ windows: [{ label: 'primary', minutes: 300, percent: 99 }], checkedAt: Date.now() })
    const limited = new Orchestra(f.db, f.dir, f.adapters, exhausted, f.permissions, m => messages.push(m), (_id, text) => notices.push(text), async () => {})
    try { await limited.candidates(); await limited.leadNote(f.id); assert.ok(notices.some(text => text.includes('모든 계정'))) }
    finally { await limited.close() }
  } finally { await runtime.close(); await f.cleanup() }
})

test('migration from current schema preserves task references and removes instruction and output columns', () => {
  const db = new Database(':memory:')
  try {
    db.pragma('foreign_keys=ON')
    db.exec('CREATE TABLE schema_version(version INTEGER NOT NULL, applied_at INTEGER NOT NULL)')
    for (const m of migrations.filter(m => m.version <= 4)) { db.exec(m.sql); db.prepare('INSERT INTO schema_version VALUES(?,0)').run(m.version) }
    db.exec("INSERT INTO projects(id,name,path,created_at,last_opened_at) VALUES('p','p','p',0,0); INSERT INTO conversations(id,project_id,title,created_at,updated_at) VALUES('c','p','c',0,0)")
    db.exec("INSERT INTO tasks(id,conversation_id,prompt,result,status,started_at) VALUES('t','c','private prompt','private result','done',0); INSERT INTO messages(id,conversation_id,role,task_id,text,created_at,kind) VALUES('m','c','worker','t','keep',0,'task_result')")
    assert.equal(migrate(db), migrations.length)
    assert.deepEqual((db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[]).map(r => r.name), ['id', 'conversation_id', 'project_id', 'lead_account_id', 'worker_account_id', 'session_id', 'title', 'files', 'status', 'started_at', 'ended_at'])
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='messages'").get(), undefined)
    db.exec("UPDATE tasks SET status='stopped'")
    assert.deepEqual(db.pragma('foreign_key_check'), [])
  } finally { db.close() }
})

test('bridge exposes role-specific tools and rejects dispatch from a worker endpoint', async () => {
  const bridge = new Bridge()
  try {
    const endpoint = await bridge.endpoint('worker', async () => 'unreachable')
    assert.ok('url' in endpoint)
    const response = await fetch(endpoint.url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'dispatch_tasks' } }) })
    assert.equal(response.status, 400)
  } finally { await bridge.close() }
})

for (const failure of ['error', 'cancelled'] as const) {
  test(`final ${failure} result is published with status after close`, async () => {
    const f = setup(), messages: TaskMessage[] = []
    const runtime = new Orchestra(f.db, f.dir, f.adapters, new Accounts(f.db, f.dir, f.adapters), f.permissions, m => messages.push(m), () => {}, async () => {})
  runtime.lookup = () => ({ cwd: f.cwd, projectId: f.project.id, leadId: f.service.snapshot(f.id).account!.id })
    let release!: () => void
    try {
      const { taskIds: [id] } = runtime.dispatch(f.id, [input])
      await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
      const session = f.adapters.codex.sessions[0]
      session.emit({ t: 'done', text: 'previous result' })
      await waitFor(() => messages.length === 1)
      runtime.continue(f.id, id, 'next turn')
      await waitFor(() => session.sent.length === 2)
      const closing = new Promise<void>(resolve => { release = resolve })
      let closeStarted = false
      const originalClose = session.close.bind(session)
      session.close = async () => { closeStarted = true; await closing; await originalClose() }
      let delivered = 0
      runtime.delivered = () => { delivered++ }
      const pending = runtime.wait(f.id, id, 10)
      let cancelling: Promise<void> | undefined
      if (failure === 'error') session.emit({ t: 'error', code: 'other', message: 'current failure' })
      else cancelling = runtime.cancel(f.id, id)
      await waitFor(() => closeStarted)
      assert.equal(runtime.status(f.id, id)[0].status, 'running')
      assert.equal(delivered, 0)
      assert.equal((await runtime.call(f.id, 'task_status', { taskId: id }) as any[])[0].result, undefined)
      release()
      const result = await pending
      await cancelling
      assert.equal(result.status, failure)
      assert.equal(result.result, failure === 'error' ? 'Error: current failure' : '')
      assert.equal(delivered, 1)
      assert.equal((await runtime.call(f.id, 'task_status', { taskId: id }) as any[])[0].result, result.result)
    } finally { release?.(); await runtime.close(); await f.cleanup() }
  })
}

for (const action of ['delete', 'closeAccount'] as const) {
  for (const state of ['running', 'done', 'killFailed', 'doneKillFailed'] as const) {
    test(`Codex exec ${action} joins the ${state} worker's termination in one call`, async () => {
      const f = setup()
      const runtime = f.service.orchestra
      const completed = state === 'done' || state === 'doneKillFailed'
      const failed = state === 'killFailed' || state === 'doneKillFailed'
      let kills = 0
      let launched!: () => void
      const started = new Promise<void>(resolve => { launched = resolve })
      let requested!: () => void
      const requestedKill = new Promise<void>(resolve => { requested = resolve })
      const proc = new RelayChild(1, msg => {
        if (msg.type === 'write' || msg.type === 'end') proc.receive({ id: 1, type: 'ack', seq: msg.seq })
        if (msg.type === 'kill') {
          kills++
          proc.receive({ id: 1, type: 'killed', error: failed ? 'taskkill failed (1)' : undefined })
          requested()
        }
      })
      const adapter = new CodexAdapter(() => { launched(); return proc.asChild() })
      f.adapters.codex.open = adapter.open.bind(adapter) as typeof f.adapters.codex.open
      try {
        const task = runtime.dispatch(f.id, [input]).taskIds[0]
        await started
        const account = runtime.taskAccountId(task)!
        if (completed) {
          proc.receive({ id: 1, type: 'data', stream: 'stdout', data: Buffer.from('{"type":"turn.completed"}\n').toString('base64') })
          assert.equal((await runtime.wait(f.id, task)).status, 'done')
        }
        let finished = false
        const closing = (action === 'delete' ? f.service.delete(f.id) : f.service.closeAccount(account))
          .then(result => { finished = true; return result })
        await requestedKill
        assert.equal(kills, 1)
        assert.equal(runtime.taskAccountId(task), account)
        if (failed) {
          await assert.rejects(closing, completed ? /taskkill failed/ : /Codex 팀원을 중지하지 못했습니다/)
          if (!completed) assert.equal(runtime.taskWork(task).stopFailed, true)
          assert.equal(runtime.taskAccountId(task), account)
          assert.equal(runtime.status(f.id, task)[0].status, completed ? 'done' : 'running')
        } else {
          assert.equal(finished, false)
          proc.receive({ id: 1, type: 'exit', code: 0 })
          const result = await closing
          assert.equal(finished, true)
          assert.equal(runtime.taskAccountId(task), undefined)
          if (action === 'delete') assert.equal(result, true)
          assert.equal(runtime.status(f.id, task)[0].status, state === 'done' ? 'done' : 'cancelled')
        }
        assert.equal(kills, 1)
      } finally {
        proc.receive({ id: 1, type: 'close', code: 0 })
        await f.cleanup()
      }
    })
  }
}

for (const first of ['done', 'cancelled', 'error', 'killFailed', 'retry', 'shutdown'] as const) {
  test(`Codex exec ${first} respects process exit and publishes a single result`, async () => {
    const f = setup(), messages: TaskMessage[] = []
    const procs: RelayChild[] = []
    const launches: string[][] = []
    let kills = 0
    let launched!: () => void
    const started = new Promise<void>(resolve => { launched = resolve })
    const adapter = new CodexAdapter((_bin, args) => {
      launches.push(args)
      const proc = new RelayChild(procs.length + 1, msg => {
        if (msg.type === 'kill') {
          kills++
          const failed = kills === 1 && (first === 'killFailed' || first === 'retry')
          proc.receive({ id: proc.id, type: 'killed', error: failed ? 'taskkill failed (1)' : undefined })
        }
        if (msg.type === 'write' || msg.type === 'end') queueMicrotask(() => proc.receive({ id: proc.id, type: 'ack', seq: msg.seq }))
      })
      procs.push(proc)
      launched()
      return proc.asChild()
    })
    const emit = (proc: RelayChild, ...events: object[]) => proc.receive({
      id: proc.id, type: 'data', stream: 'stdout',
      data: Buffer.from(events.map(e => JSON.stringify(e)).join('\n') + '\n').toString('base64')
    })
    const close = (proc: RelayChild) => proc.receive({ id: proc.id, type: 'close', code: 0 })
    f.adapters.codex.open = adapter.open.bind(adapter) as typeof f.adapters.codex.open
    const runtime = new Orchestra(f.db, f.dir, f.adapters, new Accounts(f.db, f.dir, f.adapters), f.permissions, m => messages.push(m), () => {}, async () => {})
    runtime.lookup = () => ({ cwd: f.cwd, projectId: f.project.id, leadId: f.service.snapshot(f.id).account!.id })
    try {
      const { taskIds: [id] } = runtime.dispatch(f.id, [input])
      await started
      const [proc] = procs
      const labels: string[] = []
      const ready = new Promise<void>(resolve => {
        runtime.onProgress = ({ event }) => {
          if (event.t === 'text') resolve()
          if (event.t === 'workActivity') labels.push(workActivityLabel(event.activity)!)
        }
      })
      emit(proc, { type: 'thread.started', thread_id: 'test-thread' },
        { type: 'item.completed', item: { type: 'agent_message', text: 'ready' } })
      await ready
      const done = { type: 'turn.completed' }
      const fail = { type: 'turn.failed', error: { message: 'test failure' } }
      const pending = first === 'shutdown' || first === 'killFailed' || first === 'retry' ? undefined : runtime.wait(f.id, id)
      if (first === 'done' || first === 'error') emit(proc, first === 'done' ? done : fail)
      const cancelling = runtime.call(f.id, 'cancel_task', { taskId: id })
      emit(proc, done)
      if (first === 'done' || first === 'error') {
        assert.deepEqual(await cancelling, { cancelled: false })
        assert.equal((await pending)?.status, first)
        assert.throws(() => runtime.continue(f.id, id, 'too early'), /still running/)
      } else {
        const duplicate = runtime.call(f.id, 'cancel_task', { taskId: id })
        const account = runtime.taskAccountId(id)!
        assert.deepEqual(runtime.taskWork(id), { stopping: true })
        assert.deepEqual(runtime.accountWork(account), { stopping: true })
        assert.equal(workActivityLabel(runtime.accountWork(account)), '중지하는 중')
        assert.equal(labels.at(-1), '중지하는 중')
        assert.equal(runtime.workerView(f.id).tasks[0].workActivity?.stopping, true)
        assert.equal(runtime.status(f.id, id)[0].status, 'running')
        assert.throws(() => runtime.continue(f.id, id, 'too early'), /already running/)
        assert.throws(() => runtime.dispatch(f.id, [{ ...input, prompt: 'other' }]), /File already assigned/)
        assert.equal(runtime.taskAccountId(id), account)
        assert.equal(kills, 1)
        assert.equal(messages.length, 0)
        if (first === 'shutdown') {
          const rejected = Promise.all([assert.rejects(cancelling), assert.rejects(duplicate)])
          await runtime.close()
          await rejected
          assert.equal(runtime.status(f.id, id)[0].status, 'stopped')
          assert.equal(proc.exitCode, null)
          return
        }
        if (first === 'killFailed' || first === 'retry') {
          await Promise.all([assert.rejects(cancelling, /Codex 팀원을 중지하지 못했습니다/), assert.rejects(duplicate, /Codex 팀원을 중지하지 못했습니다/)])
          assert.deepEqual(runtime.taskWork(id), { stopFailed: true })
          assert.equal(labels.at(-1), '중지 실패 · 종료 미확인')
          assert.equal(runtime.status(f.id, id)[0].status, 'running')
          await assert.rejects(runtime.wait(f.id, id), /Codex 팀원을 중지하지 못했습니다/)
          assert.equal(kills, 1)
        }
        const other = runtime.dispatch(f.id, [{ ...input, prompt: 'other', files: ['other.txt'], worker: account }]).taskIds[0]
        assert.equal((await runtime.wait(f.id, other)).status, 'error')
        assert.equal(launches.length, 1)
        if (first === 'retry') {
          const retry = runtime.call(f.id, 'cancel_task', { taskId: id })
          const joined = runtime.call(f.id, 'cancel_task', { taskId: id })
          assert.equal(kills, 2)
          assert.deepEqual(runtime.taskWork(id), { stopping: true })
          assert.equal(runtime.status(f.id, id)[0].status, 'running')
          proc.receive({ id: proc.id, type: 'exit', code: 1 })
          assert.deepEqual(await retry, { cancelled: true })
          assert.deepEqual(await joined, { cancelled: true })
        } else proc.receive({ id: proc.id, type: 'exit', code: 1 })
        if (first === 'cancelled') {
          assert.deepEqual(await cancelling, { cancelled: true })
          assert.deepEqual(await duplicate, { cancelled: true })
        }
        if (first === 'killFailed') {
          assert.equal((await runtime.wait(f.id, id)).status, 'error')
        } else assert.equal((await (pending ?? runtime.wait(f.id, id))).status, 'cancelled')
        assert.deepEqual(runtime.accountWork(account), {})
        assert.equal(runtime.workerView(f.id).tasks[0].status, first === 'killFailed' ? 'error' : 'cancelled')
      }
      assert.equal(messages.filter(m => m.task.id === id).length, 1)
      close(proc)
      runtime.continue(f.id, id, 'follow-up')
      await waitFor(() => procs.length === 2)
      assert.deepEqual(launches[1].slice(0, 3), ['exec', 'resume', 'test-thread'])
      emit(procs[1], done)
      close(procs[1])
      assert.equal((await runtime.wait(f.id, id)).status, 'done')
      assert.equal(messages.filter(m => m.task.id === id).length, 2)
    } finally { procs.forEach(close); await runtime.close(); await f.cleanup() }
  })
}

test('목록·방·AI 완료가 같은 방을 완료하고 도구 호출 뒤의 답도 기록한다', async () => {
  const f = setup()
  try {
    const rooms = new MessengerRooms(f.db)
    const repo = new ScheduleRepository(f.db)
    const runtime = f.service.orchestra
    runtime.scheduleTools = { mark: repo.mark.bind(repo) } as NonNullable<typeof runtime.scheduleTools>
    for (const source of ['list', 'room', 'ai']) {
      const { id, date, title } = repo.add({ title: source, date: '2026-12-13' })
      const room = rooms.start(f.project.id, { scheduleId: id, date, title, body: '' })
      if (source === 'ai') {
        rooms.attach(room, f.id)
        f.service.send(f.id, '완료해 줘')
        await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
        await runtime.call(f.id, 'complete_schedule', { id, date })
        assert.ok(rooms.room(room).completedAt)
        assert.equal(f.service.snapshot(f.id).active, true)
        f.adapters.claude.sessions[0].emit({ t: 'done', text: '일정을 완료했습니다.' })
        await waitFor(() => !f.service.snapshot(f.id).active)
        assert.ok(f.service.snapshot(f.id).messages.some(m => m.text === '일정을 완료했습니다.'))
      } else if (source === 'room') rooms.complete(room, repo)
      else repo.mark(id, date, 'complete')
      const done = rooms.room(room)
      assert.ok(done.completedAt)
      assert.equal(done.autoDone, false)
      assert.equal(repo.progress().size, 0)
      assert.deepEqual([...repo.states().values()], ['complete'])
      repo.mark(id, date, 'pending')
      assert.equal(repo.states().size, 0)
      assert.equal(rooms.room(room).completedAt, done.completedAt)
    }
  } finally { await f.cleanup() }
})
