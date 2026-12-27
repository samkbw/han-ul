import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse } from 'smol-toml'
import { BASE_INSTRUCTIONS, CLI_INSTRUCTIONS } from '../src/main/conversation/instructions'
import { leadTools } from '../src/main/bridge'
import { claudeHookSettings, cliArgs, hookState } from '../src/main/terminal/cli'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { PassThrough, Writable } from 'node:stream'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'
import { OfficialSessions } from '../src/main/sessions'
import { canWaitForAnswer, returnAction } from '../src/renderer/src/cliClose'
import { commandRecord } from '../src/renderer/src/commandRecord'
import { Terminals } from '../src/main/terminal'
import { setSessionService } from '../src/main/transcript/sessions'
import { fixture, waitFor } from './fakes'

function setup() {
  const f = fixture()
  for (const adapter of Object.values(f.adapters)) adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 30 }], checkedAt: Date.now() })
  const service = f.createService()
  const conversation = service.create(f.project.id, '총괄', 'claude')
  return { ...f, service, id: conversation.id }
}
const input = { title: '조회', prompt: 'read-only: say ok.', files: [] as string[], readOnly: true, worker: 'codex' }

test('wait_task blocks until the result, then the result is not delivered again on leaving the CLI', async () => {
  const f = setup()
  try {
    ;(f.service as any).state(f.id).cli = true
    const { taskIds: [taskId] } = f.service.orchestra.dispatch(f.id, [input])
    const waiting = f.service.orchestra.call(f.id, 'wait_task', { taskId, timeoutSeconds: 30 }) as Promise<any>
    let settled = false; void waiting.then(() => { settled = true })
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    assert.equal(settled, false)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '결과 ok' })
    const value = await waiting
    assert.equal(value.status, 'done'); assert.equal(value.result, '결과 ok')
    const status = await f.service.orchestra.call(f.id, 'task_status', { taskId }) as any[]
    assert.equal(status[0].result, '결과 ok')
    assert.equal((f.service as any).pending.get(f.id), undefined)
    f.service.leaveCli(f.id)
    await new Promise(r => setTimeout(r, 50))
    assert.ok(!(f.adapters.claude.sessions[0]?.sent ?? []).some((t: string) => /결과 ok/.test(t)))
  } finally { await f.cleanup() }
})

test('wait_task timeout returns current status; unfetched results stay queued for chat', async () => {
  const f = setup()
  try {
    ;(f.service as any).state(f.id).cli = true
    const { taskIds: [taskId] } = f.service.orchestra.dispatch(f.id, [input])
    const early = await f.service.orchestra.wait(f.id, taskId, 1)
    assert.equal(early.status, 'running'); assert.equal(early.timedOut, true)
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: '안 받은 결과' })
    await waitFor(() => (f.service as any).pending.get(f.id)?.length === 1)
  } finally { await f.cleanup() }
})

test('lead tools include wait_task; CLI instructions mention wait_task and are separate from chat base', () => {
  assert.ok(leadTools.some(t => t.name === 'wait_task'))
  assert.match(CLI_INSTRUCTIONS, /wait_task/); assert.match(CLI_INSTRUCTIONS, /background subagent/)
  assert.doesNotMatch(BASE_INSTRUCTIONS, /wait_task/)
  const src = readFileSync('src/main/conversation/index.ts', 'utf8')
  assert.equal(src.match(/CLI_INSTRUCTIONS/g)?.length, 2) // import + enterCli only
})

test('hook-based busy state: official events map to busy/idle; unknown asks', () => {
  assert.equal(hookState('UserPromptSubmit'), 'busy')
  assert.equal(hookState('Stop'), 'idle'); assert.equal(hookState('StopFailure'), 'idle'); assert.equal(hookState('SessionStart'), undefined)
  assert.equal(hookState('PreToolUse'), undefined)
  assert.equal(hookState('Interrupt', 'codex'), 'idle')
  assert.equal(hookState('StopFailure', 'codex'), undefined)
  assert.equal(returnAction('idle'), 'close-now'); assert.equal(returnAction('busy'), 'ask'); assert.equal(returnAction('unknown'), 'ask')
  assert.equal(canWaitForAnswer('busy'), true); assert.equal(canWaitForAnswer('unknown'), false)
  const s = claudeHookSettings('http://127.0.0.1:1/hook/x') as any
  assert.equal(s.hooks.Stop[0].hooks[0].type, 'http')
  const args = cliArgs({ provider: 'claude', pluginBase: 'x', settingsFile: 'C:/s.json' })
  assert.deepEqual(args.slice(args.indexOf('--settings'), args.indexOf('--settings') + 2), ['--settings', 'C:/s.json'])
  assert.ok(!cliArgs({ provider: 'codex', pluginBase: 'x', settingsFile: 'C:/s.json' }).includes('--settings'))
  const codex = cliArgs({ provider: 'codex', pluginBase: 'x', resumeId: 'thread', codexHooks: true })
  assert.deepEqual(codex.slice(-2), ['resume', 'thread'])
  assert.deepEqual(codex.filter((_, i) => i < codex.length - 2 && i % 2 === 0), ['-c', '-c', '-c'])
  const config = parse(codex.filter((_, i) => i < codex.length - 2 && i % 2 === 1).join('\n')) as any
  assert.deepEqual(Object.keys(config.hooks), ['UserPromptSubmit', 'Stop', 'Interrupt'])
  for (const event of Object.keys(config.hooks)) {
    const [handler] = config.hooks[event][0].hooks
    assert.equal(handler.type, 'command')
    assert.equal(handler.async, true)
    assert.equal(handler.timeout, event === 'Interrupt' ? 3 : 30)
    assert.match(handler.command, /HANUL_CODEX_HOOK_SCRIPT/)
    assert.match(handler.commandWindows, /\$env:HANUL_CODEX_HOOK_URL/)
  }
})

// Codex 0.170 runs Windows hooks as `<pwsh|powershell> -NoProfile -Command "<commandWindows>\nif ($?) …"`
// (codex-rs hooks command_runner build_command), with the hook input JSON on stdin.
for (const shell of ['pwsh', 'powershell']) {
  test(`codex Windows hook posts event and turn id under ${shell}`, { skip: process.platform !== 'win32' || spawnSync(shell, ['-NoProfile', '-Command', 'exit 0']).status !== 0 }, async () => {
    const bodies: string[] = []
    const server = createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { bodies.push(b); res.end() }) })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook/00000000-0000-0000-0000-000000000000`
      const config = parse(cliArgs({ provider: 'codex', pluginBase: 'x', codexHooks: true })[1]) as any
      const command = config.hooks.UserPromptSubmit[0].hooks[0].commandWindows
      const r = await new Promise<number | null>((resolve, reject) => {
        const child = spawn(shell, ['-NoProfile', '-Command', `${command}
if ($?) { exit 0 }
if ($LASTEXITCODE) { exit $LASTEXITCODE }
exit 1`],
          { env: { ...process.env, HANUL_CODEX_HOOK_URL: url }, stdio: ['pipe', 'ignore', 'inherit'] })
        child.once('error', reject); child.once('close', resolve)
        child.stdin.end(JSON.stringify({ session_id: 's', turn_id: 't-1', hook_event_name: 'UserPromptSubmit', prompt: '한글 "따옴표"' }))
      })
      assert.equal(r, 0)
      assert.deepEqual(bodies.map(b => JSON.parse(b)), [{ hook_event_name: 'UserPromptSubmit', session_id: 's', turn_id: 't-1' }])
    } finally { server.close() }
  })
}

test('command records render as the command the user ran', () => {
  assert.equal(commandRecord('<command-name>/config</command-name>\n<command-message>config</command-message>\n<command-args>model=haiku</command-args>'), '/config model=haiku')
  assert.equal(commandRecord('<command-name>/clear</command-name><command-message>clear</command-message><command-args></command-args>'), '/clear')
  assert.equal(commandRecord('보통 질문'), '보통 질문')
})

test('writing to a closed terminal is ignored', () => {
  const t = new Terminals(() => undefined, () => { throw new Error('no') })
  assert.doesNotThrow(() => t.write('gone', 'x'))
})


test('task_status lists all stored tasks without reading or spawning; single-task tools restore the result after restart', async t => {
  const f = setup()
  try {
    ;(f.service as any).state(f.id).cli = true
    const { taskIds } = f.service.orchestra.dispatch(f.id, [input, { ...input, title: '두 번째 조회', prompt: 'read-only: check again.' }])
    const [taskId] = taskIds
    await waitFor(() => f.adapters.codex.sessions.length === 2 && f.adapters.codex.sessions.every(session => session.sent.length > 0))
    for (const session of f.adapters.codex.sessions) session.emit({ t: 'done', text: 'saved official result' })
    await waitFor(() => f.service.orchestra.status(f.id).every(task => task.status === 'done'))
    await f.service.close()
    const restarted = f.createService()
    let appServerStarts = 0
    const spawnAppServer: SpawnCli = (program, args) => {
      assert.equal(program, 'codex')
      assert.equal(args[0], 'app-server')
      appServerStarts++
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null,
        kill() { child.exitCode = 0; child.emit('exit', 0); return true },
        stdin: new Writable({ write(chunk, _encoding, done) {
          const request = JSON.parse(String(chunk))
          const result = request.method === 'thread/turns/list' ? { data: f.adapters.codex.records.get(request.params.threadId) } : {}
          if (request.id) queueMicrotask(() => child.stdout.write(JSON.stringify({ id: request.id, result }) + '\n'))
          done()
        } })
      })
      return child as unknown as ReturnType<SpawnCli>
    }
    const sessions = new OfficialSessions(new CodexAdapter(spawnAppServer))
    const read = t.mock.method(sessions, 'readMessages')
    setSessionService(f.db, sessions)

    const list = await restarted.orchestra.call(f.id, 'task_status', {}) as { id: string; status: string }[]
    assert.deepEqual(new Set(list.map(task => task.id)), new Set(taskIds))
    assert.equal(list.length, taskIds.length)
    assert.ok(list.every(task => task.status === 'done' && !Object.hasOwn(task, 'result')))
    assert.equal(read.mock.callCount(), 0)
    assert.equal(appServerStarts, 0)

    const status = await restarted.orchestra.call(f.id, 'task_status', { taskId }) as { id: string; result: string }[]
    assert.deepEqual(status.map(task => task.id), [taskId])
    assert.equal(status[0].result, 'saved official result')
    assert.equal(read.mock.callCount(), 1)
    assert.equal(appServerStarts, 1)
    assert.equal((await restarted.orchestra.wait(f.id, taskId)).result, 'saved official result')
    await restarted.delete(f.id)
    assert.equal((restarted.orchestra as any).results.size, 0)
  } finally { await f.cleanup() }
})
