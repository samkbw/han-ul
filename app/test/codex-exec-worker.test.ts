import './helpers/i18n'
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { CodexAdapter } from '../src/main/adapters/codex'
import { codexExecControl, codexExecEvents, type ExecTurn } from '../src/main/adapters/codexExec'
import { RelayChild } from '../src/main/spawnThreads/relay'
import type { SpawnCli } from '../src/main/adapters/process'
import type { Account, AiEvent, OpenOptions } from '../src/main/adapters/types'
import { fixture } from './fakes'

const FAKE = path.join(__dirname, 'codex-exec-fake.cjs')
const acc: Account = { id: 'codex-test', provider: 'codex', name: 'Codex', home: path.join(tmpdir(), 'hanul-fake-codex-home') }

function fakeCodex(mode = 'ok') {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-exec-'))
  const logFile = path.join(dir, 'calls.jsonl')
  const spawned: { bin: string; args: string[]; proc: ChildProcessWithoutNullStreams; exited: Promise<unknown[]> }[] = []
  const spawnFn: SpawnCli = (bin, args, _acc, cwd) => {
    const proc = spawn(process.execPath, [FAKE, ...args], { cwd, env: { ...process.env, FAKE_CODEX_LOG: logFile, FAKE_CODEX_MODE: mode } })
    spawned.push({ bin, args, proc, exited: once(proc, 'exit') })
    return proc
  }
  const calls = () => existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { args: string[]; input: string; pid: number }) : []
  return { dir, spawnFn, spawned, calls, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}
const options = (extra: Partial<OpenOptions> = {}): OpenOptions => ({ acc, cwd: tmpdir(), role: 'worker', instructions: 'Worker rules\n"quoted"', model: 'gpt-x', effort: 'high', mcpServers: [{ name: 'hanul', url: 'http://127.0.0.1:1/mcp' }], ...extra })
async function collect(events: AsyncIterable<AiEvent>) { const out: AiEvent[] = []; for await (const e of events) out.push(e); return out }

test('codex worker first turn runs exec --json with the bypass flag, never app-server; resume uses exec resume <id>', async () => {
  const fake = fakeCodex()
  try {
    const session = await new CodexAdapter(fake.spawnFn).open(options())
    const image = { path: path.join(fake.dir, 'photo 1.png'), mediaType: 'image/png', data: '' }
    const events = await collect(session.send('do it', { images: [image] }))
    assert.equal(fake.spawned.some(s => s.args.includes('app-server')), false)
    const [first] = fake.calls()
    assert.deepEqual(first.args.slice(0, 2), ['exec', '--json'])
    assert.ok(first.args.includes('--dangerously-bypass-approvals-and-sandbox'))
    assert.deepEqual(first.args.slice(first.args.indexOf('-m'), first.args.indexOf('-m') + 2), ['-m', 'gpt-x'])
    assert.ok(first.args.includes('model_reasoning_effort="high"'))
    assert.ok(first.args.includes(`developer_instructions=${JSON.stringify('Worker rules\n"quoted"')}`))
    assert.ok(first.args.some(a => a.startsWith('mcp_servers.hanul=')))
    assert.equal(first.args.at(-1), '-')
    assert.ok(first.args.includes(`--image=${image.path}`))
    assert.equal(first.input, 'do it')
    assert.equal(session.sessionId, '01fake00-0000-7000-8000-000000000001')
    assert.deepEqual(events.at(-1), { t: 'done', text: 'finished' })
    await fake.spawned[0].exited
    assert.equal(codexExecControl(session)!.processPending(), false)
    const again = await collect(session.send('more', { images: [image] }))
    const second = fake.calls()[1]
    assert.deepEqual(second.args.slice(0, 4), ['exec', 'resume', session.sessionId, '--json'])
    assert.ok(second.args.includes(`--image=${image.path}`))
    assert.deepEqual(again.at(-1), { t: 'done', text: 'resumed' })
    // 앱을 다시 켠 뒤(저장된 thread id로 다시 열기)도 exec resume
    const reopened = await new CodexAdapter(fake.spawnFn).open(options({ resumeId: 'saved-thread' }))
    await collect(reopened.send('after restart'))
    assert.deepEqual(fake.calls()[2].args.slice(0, 3), ['exec', 'resume', 'saved-thread'])
    // 허용 창 없음, 권한 모드는 기록만 하고 바꾸지 않음
    assert.equal(reopened.readPermissionMode, undefined)
    assert.deepEqual(await reopened.setPermissionMode!('never'), { mode: '', modes: [] })
  } finally { fake.cleanup() }
})

test('codex exec filters control items and keeps compaction progress', () => {
  const turn: ExecTurn = { text: '', run: 1, finished: false }
  for (const type of ['sleep', 'entered_review_mode', 'exited_review_mode', 'function_call_output'])
    assert.deepEqual(codexExecEvents({ type: 'item.completed', item: { type } }, turn), [])
  assert.deepEqual(codexExecEvents({ type: 'item.completed', item: { type: 'context_compaction' } }, turn),
    [{ t: 'notice', kind: 'thread/compacted', label: '대화 압축', text: '' }])
})

test('codex exec JSONL events map to Han-ul events in one function', () => {
  const turn: ExecTurn = { text: '', run: 1, finished: false }
  const all = [
    { type: 'thread.started', thread_id: 't1' }, { type: 'turn.started' },
    { type: 'error', message: 'Reconnecting... 1/5' },
    { type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: 'plan' } },
    { type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: 'ls', status: 'in_progress' } },
    { type: 'item.updated', item: { id: 'item_1', type: 'command_execution', command: 'ls', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: 'ls', status: 'failed' } },
    { type: 'item.completed', item: { id: 'item_2', type: 'file_change', status: 'completed', changes: [{ path: 'a.txt', kind: 'add' }, { path: 'b.txt', kind: 'delete' }, { path: 'c.txt', kind: 'update' }] } },
    { type: 'item.completed', item: { id: 'item_3', type: 'mcp_tool_call', server: 'hanul', tool: 'ask_lead', status: 'completed' } },
    { type: 'item.completed', item: { id: 'item_4', type: 'error', message: 'warning' } },
    { type: 'item.completed', item: { id: 'item_5', type: 'agent_message', text: 'one' } },
    { type: 'item.completed', item: { id: 'item_6', type: 'agent_message', text: 'two' } },
    { type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } }
  ].flatMap(m => codexExecEvents(m, turn))
  assert.equal(turn.threadId, 't1')
  assert.deepEqual(all, [
    { t: 'notice', kind: 'error', label: 'Reconnecting... 1/5', text: '' },
    { t: 'thinking', delta: 'plan', section: true },
    { t: 'tool', id: 't1:1:item_1', name: 'ls', phase: 'start', ok: true },
    { t: 'tool', id: 't1:1:item_1', name: 'ls', phase: 'end', ok: false },
    { t: 'file', path: 'a.txt', change: 'create' }, { t: 'file', path: 'b.txt', change: 'delete' }, { t: 'file', path: 'c.txt', change: 'edit' },
    { t: 'tool', id: 't1:1:item_2', name: 'file_change', phase: 'end', ok: true },
    { t: 'tool', id: 't1:1:item_3', name: 'ask_lead', server: 'hanul', phase: 'end', ok: true },
    { t: 'text', id: 't1:1:item_5', delta: 'one' }, { t: 'reply', id: 't1:1:item_5', text: 'one' },
    { t: 'text', id: 't1:1:item_6', delta: 'two' }, { t: 'reply', id: 't1:1:item_6', text: 'two' },
    { t: 'done', text: 'one\ntwo' }
  ])
  const failed = codexExecEvents({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }, { text: '', run: 1, finished: false })
  assert.equal(failed[0].t, 'error')
  assert.equal((failed[0] as any).code, 'process')
})

test('codex exec failure ends the turn with an error', async () => {
  const fake = fakeCodex('fail')
  try {
    const session = await new CodexAdapter(fake.spawnFn).open(options())
    const events = await collect(session.send('x'))
    assert.equal(events.at(-1)?.t, 'error')
    assert.equal(events.filter(e => e.t === 'error').length, 1)
  } finally { fake.cleanup() }
})

test('codex worker cancel kills the exec process and ends the turn without an error', async t => {
  const fake = fakeCodex('hang')
  const session = await new CodexAdapter(fake.spawnFn).open(options())
  try {
    const events: AiEvent[] = []
    let toolStarted!: () => void
    const running = new Promise<void>(resolve => { toolStarted = resolve })
    const reading = (async () => { for await (const e of session.send('long')) { events.push(e); if (e.t === 'tool') toolStarted() } })()
    await Promise.race([running, reading])
    assert.ok(events.some(e => e.t === 'tool'))
    const { pid } = fake.calls()[0]
    const proc = fake.spawned[0].proc
    assert.equal(proc.pid, pid)
    const started = performance.now()
    try {
      await session.cancel()
    } catch (error) {
      t.diagnostic(`cancel failed after ${Math.round(performance.now() - started)}ms: pid=${pid} exitCode=${proc.exitCode} signal=${proc.signalCode}`)
      throw error
    }
    const [code, signal] = await fake.spawned[0].exited
    assert.ok(code != null || signal != null)
    await reading
    assert.deepEqual(events.at(-1), { t: 'done', text: '' })
    assert.throws(() => process.kill(pid, 0))
  } finally { await session.close(); fake.cleanup() }
})

test('official completion ends the stream while exec is alive and ignores a second terminal event', { timeout: 30_000 }, async () => {
  const fake = fakeCodex('linger')
  const session = await new CodexAdapter(fake.spawnFn).open(options())
  try {
    const events = await collect(session.send('finish and stay alive'))
    assert.deepEqual(events.filter(e => e.t === 'done' || e.t === 'error'), [{ t: 'done', text: 'finished' }])
    assert.equal(process.kill(fake.calls()[0].pid, 0), true)
    const closed = once(fake.spawned[0].proc, 'close')
    await assert.rejects(collect(session.send('too early')), /아직 종료되지/)
    await closed
    assert.equal(codexExecControl(session)!.processPending(), false)
    assert.throws(() => process.kill(fake.calls()[0].pid, 0))
  } finally { await session.close(); fake.cleanup() }
})

test('relay kill acknowledgement keeps the previous process guarded until exit', async () => {
  let kills = 0
  const proc = new RelayChild(1, msg => {
    if (msg.type === 'write' || msg.type === 'end') queueMicrotask(() => proc.receive({ id: 1, type: 'ack', seq: msg.seq }))
    if (msg.type === 'kill') { kills++; proc.receive({ id: 1, type: 'killed' }) }
  })
  const session = await new CodexAdapter(() => proc.asChild()).open(options())
  const reading = collect(session.send('cancel'))
  let confirmed = false
  const closing = session.cancel().then(() => { confirmed = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(confirmed, false)
  assert.equal(kills, 1)
  await assert.rejects(collect(session.send('too early')), /아직 종료되지/)
  proc.receive({ id: 1, type: 'exit', code: 0 })
  await closing
  assert.deepEqual(await reading, [{ t: 'done', text: '' }])
  assert.equal(codexExecControl(session)!.processPending(), false)
  proc.receive({ id: 1, type: 'close', code: 0 })
})

test('relay disconnect rejects cancellation and app shutdown releases the reader without claiming an exit', async () => {
  const proc = new RelayChild(1, msg => {
    if (msg.type === 'write' || msg.type === 'end') proc.receive({ id: 1, type: 'ack', seq: msg.seq })
  })
  const session = await new CodexAdapter(() => proc.asChild()).open(options())
  const reading = collect(session.send('cancel'))
  const closing = session.cancel()
  proc.fail(new Error('relay disconnected'))
  await assert.rejects(closing, /relay disconnected/)
  await assert.rejects(session.cancel(), /relay disconnected/)
  assert.equal(codexExecControl(session)!.processPending(), true)
  codexExecControl(session)!.shutdown()
  await reading
  assert.equal(proc.exitCode, null)
})

test('closing a completed Codex session does not wait for a missing exit or issue another kill', async () => {
  let kills = 0
  const proc = new RelayChild(1, msg => {
    if (msg.type === 'write' || msg.type === 'end') proc.receive({ id: 1, type: 'ack', seq: msg.seq })
    if (msg.type === 'kill') kills++
  })
  const session = await new CodexAdapter(() => proc.asChild()).open(options())
  const reading = collect(session.send('done'))
  proc.receive({ id: 1, type: 'data', stream: 'stdout', data: Buffer.from('{"type":"turn.completed"}\n').toString('base64') })
  assert.deepEqual(await reading, [{ t: 'done', text: '' }])
  await session.close()
  assert.equal(codexExecControl(session)!.processPending(), true)
  codexExecControl(session)!.shutdown()
  assert.equal(kills, 1)
  proc.receive({ id: 1, type: 'exit', code: 0 })
  assert.equal(codexExecControl(session)!.processPending(), false)
  proc.receive({ id: 1, type: 'close', code: 0 })
})

test('orchestra stores the exec thread id as the worker session and resumes it on continue', async () => {
  const f = fixture()
  const fake = fakeCodex()
  try {
    for (const adapter of Object.values(f.adapters)) adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 30 }], checkedAt: Date.now() })
    const real = new CodexAdapter(fake.spawnFn)
    f.adapters.codex.open = (opts: OpenOptions) => real.open(opts)
    const claude = f.adapters.claude
    const open = claude.open.bind(claude)
    const leadSent = new Promise<void>(resolve => {
      claude.open = async opts => {
        const session = await open(opts)
        const send = session.send.bind(session)
        session.send = async function* (...args) {
          for await (const event of send(...args)) {
            if (event.t === 'user') resolve()
            yield event
          }
        }
        return session
      }
    })
    const service = f.createService()
    const id = service.create(f.project.id, '총괄', 'claude').id
    const image = path.join(f.cwd, 'photo,1.png')
    writeFileSync(image, 'fixture image')
    await service.send(id, 'See the image.', [{ path: image, name: 'photo,1.png', kind: 'image', size: 13 }])
    await leadSent
    assert.ok(f.adapters.claude.sessions[0].sent.length)
    const { taskIds: [taskId] } = service.orchestra.dispatch(id, [{ title: '기록', prompt: `Inspect ${image}`, files: ['note.txt'], worker: 'codex' }])
    assert.equal((await service.orchestra.wait(id, taskId)).status, 'done')
    const task = service.orchestra.status(id, taskId)[0]
    assert.equal(task.status, 'done')
    const row = f.db.prepare('SELECT provider_session_id, role FROM sessions WHERE id=?').get(task.session_id) as { provider_session_id: string; role: string }
    assert.deepEqual(row, { provider_session_id: '01fake00-0000-7000-8000-000000000001', role: 'worker' })
    const first = fake.calls()[0]
    const delivered = first.args.find(arg => arg.startsWith('--image='))?.slice('--image='.length)
    assert.ok(delivered && !delivered.includes(','))
    assert.equal(readFileSync(delivered, 'utf8'), 'fixture image')
    assert.ok(first.input.includes(`[HANUL:attachments]${JSON.stringify([delivered])}`))
    await fake.spawned[0].exited
    assert.notEqual(fake.spawned[0].proc.exitCode, null)
    service.orchestra.continue(id, taskId, 'follow-up')
    assert.equal((await service.orchestra.wait(id, taskId)).status, 'done')
    assert.equal(service.orchestra.status(id, taskId)[0].status, 'done')
    assert.equal(fake.calls().length, 2)
    assert.deepEqual(fake.calls()[1].args.slice(0, 3), ['exec', 'resume', '01fake00-0000-7000-8000-000000000001'])
    assert.ok(!fake.calls()[1].args.some(arg => arg.startsWith('--image=')))
  } finally {
    // 프로세스가 작업 폴더를 쓰는 동안에는 폴더를 지울 수 없다
    await Promise.all(fake.spawned.map(s => s.exited))
    await f.cleanup(); fake.cleanup()
  }
})
