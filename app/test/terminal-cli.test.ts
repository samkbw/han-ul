import './helpers/i18n'
// 터미널 패널·CLI 화면·로그인 상태 기억 (PLAN "터미널·CLI 화면")
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { cliArgs, resolveInteractiveCli } from '../src/main/terminal/cli'
import { Terminals, type PtyLike } from '../src/main/terminal'
import { TerminalService } from '../src/main/terminal/service'
import { defaultShell } from '../src/main/terminal/shell'
import { getTerminalLayout, setTerminalLayout } from '../src/main/store/settings'
import { Accounts } from '../src/main/accounts'
import { Bridge } from '../src/main/bridge'
import { MessengerRooms } from '../src/main/messenger/rooms'
import type { TerminalEvent } from '../src/shared/ipc-types'
import { fixture, waitFor } from './fakes'

const server = { name: 'hanul', url: 'http://127.0.0.1:1234/token' }

test('interactive JavaScript shims use console Node instead of Electron Node mode', () => {
  for (const resumeId of [undefined, 'thread-id']) {
    const args = cliArgs({ provider: 'codex', pluginBase: '.', resumeId, servers: [server], codexHooks: true })
    const env = { PATH: 'test-path', HANUL_CODEX_HOOK_URL: 'http://hook' }
    const calls: string[] = []
    const launch = resolveInteractiveCli('codex', args, env, (bin, actualArgs, actualEnv, hidden) => {
      calls.push(bin)
      assert.equal(hidden, false)
      if (bin === 'codex') return { executable: 'electron.exe', args: ['wrapper.mjs', ...actualArgs], env: { ...actualEnv, ELECTRON_RUN_AS_NODE: '1' } }
      assert.equal(bin, 'node')
      assert.deepEqual(actualArgs, ['wrapper.mjs', ...args])
      assert.equal(actualEnv.ELECTRON_RUN_AS_NODE, undefined)
      assert.equal(actualEnv.HANUL_CODEX_HOOK_URL, env.HANUL_CODEX_HOOK_URL)
      return { executable: 'node.exe', args: actualArgs, env: actualEnv }
    })
    assert.equal(launch.executable, 'node.exe')
    assert.deepEqual(calls, ['codex', 'node'])
  }
})

test('interactive native CLI keeps its resolved executable, arguments and environment', () => {
  const native = { executable: 'codex.exe', args: ['resume', 'thread-id'], env: { TERM: 'xterm-256color' } }
  assert.equal(resolveInteractiveCli('codex', native.args, native.env, () => native), native)
})

class FakePty implements PtyLike {
  pid = 4321; written: string[] = []; size: number[] = []; killed = 0
  private exit?: (e: { exitCode: number }) => void
  data?: (d: string) => void
  constructor(public file: string, public args: string[], public opts: { cwd: string; env: NodeJS.ProcessEnv }) {}
  onData(cb: (d: string) => void) { this.data = cb }
  onExit(cb: (e: { exitCode: number }) => void) { this.exit = cb }
  write(d: string) { this.written.push(d) }
  resize(c: number, r: number) { this.size = [c, r] }
  end() { this.exit?.({ exitCode: 0 }) }
  kill() { this.killed++; this.end() }
}
function terminals() {
  const ptys: FakePty[] = [], events: TerminalEvent[] = [], killedTrees: number[] = []
  const t = new Terminals(e => events.push(e), (file, args, opts) => { const p = new FakePty(file, args, opts); p.pid += ptys.length; ptys.push(p); return p }, async pid => { killedTrees.push(pid) },
    // 가짜 PID는 실제 프로세스를 보면 안 된다(Windows는 PID 아래 2비트를 무시해 4321을 실제 4320으로 본다)
    pid => ptys.some(p => p.pid === pid && !p.killed))
  return { t, ptys, events, killedTrees }
}

test('terminal position and size are saved, and bad values fall back to bottom', () => {
  const f = fixture()
  try {
    assert.deepEqual(getTerminalLayout(f.db), { position: 'bottom', size: 260 })
    assert.deepEqual(setTerminalLayout(f.db, { position: 'right', size: 480 }), { position: 'right', size: 480 })
    assert.deepEqual(getTerminalLayout(f.db), { position: 'right', size: 480 })
    setTerminalLayout(f.db, { position: 'tab', size: 5 })
    assert.deepEqual(getTerminalLayout(f.db), { position: 'tab', size: 120 })
    setTerminalLayout(f.db, { position: 'top' as never, size: 99999 })
    assert.deepEqual(getTerminalLayout(f.db), { position: 'bottom', size: 1200 })
    assert.throws(() => setTerminalLayout(f.db, null as never), /터미널 위치/)
  } finally { void f.cleanup() }
})

test('default shell is PowerShell 7 when present, else Windows PowerShell, with UTF-8 set up', () => {
  const env = { PATH: ['C:\\a', 'C:\\b'].join(path.delimiter) }
  const pwsh = defaultShell(env, file => file === path.join('C:\\b', 'pwsh.exe'))
  assert.equal(pwsh.file, path.join('C:\\b', 'pwsh.exe'))
  assert.match(pwsh.args.join(' '), /UTF8Encoding/)
  assert.equal(defaultShell(env, file => file === path.join('C:\\a', 'powershell.exe')).file, path.join('C:\\a', 'powershell.exe'))
})

test('Store PowerShell alias resolves when existsSync is false or stat is denied', () => {
  const env = { LOCALAPPDATA: 'C:\\local', PATH: 'C:\\Windows' }
  const alias = path.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'pwsh.exe')
  const target = path.resolve('C:\\Program Files\\WindowsApps\\PowerShell', 'pwsh.exe')
  const readlink = (file: string) => { assert.equal(file, alias); return target }
  assert.equal(defaultShell(env, file => file === target, readlink).file, target)
  assert.equal(defaultShell(env, file => {
    if (file === alias) throw Object.assign(new Error('access denied'), { code: 'EACCES' })
    return file === target
  }, readlink).file, target)
})

test('PowerShell installs precede the Store alias, and missing aliases fall back to Windows PowerShell', () => {
  const env = { ProgramFiles: 'C:\\native', 'ProgramFiles(x86)': 'C:\\other', LOCALAPPDATA: 'C:\\local', PATH: 'C:\\Windows' }
  const native = path.join(env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe')
  const other = path.join(env['ProgramFiles(x86)'], 'PowerShell', '7', 'pwsh.exe')
  const alias = path.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'pwsh.exe')
  const target = path.resolve('C:\\Store', 'pwsh.exe')
  const readlink = (file: string) => {
    if (file === alias) return target
    throw Object.assign(new Error('not found'), { code: 'ENOENT' })
  }
  assert.equal(defaultShell(env, file => [native, other, target].includes(file), readlink).file, native)
  assert.equal(defaultShell(env, file => [other, target].includes(file), readlink).file, other)
  const windows = path.join(env.PATH, 'powershell.exe')
  assert.equal(defaultShell(env, file => file === windows, readlink).file, windows)
  assert.equal(defaultShell(env, () => false, readlink).file, 'powershell.exe')
})

test('CLI args: resume and new for each provider, with the team bridge attached like the lead session', () => {
  const base = path.resolve(__dirname, '../.tmp-test/cli-args')
  const claudeResume = cliArgs({ provider: 'claude', resumeId: 'sess-1', servers: [server], pluginBase: base, instructionsFile: 'C:\\i.md' })
  assert.ok(!claudeResume.includes('--mcp-config'))
  const dir = claudeResume[claudeResume.indexOf('--plugin-dir') + 1]
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, '.mcp.json'), 'utf8')), { mcpServers: { hanul: { type: 'http', url: server.url } } })
  assert.equal(JSON.parse(readFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'hanul')
  assert.deepEqual(claudeResume.slice(-4), ['--append-system-prompt-file', 'C:\\i.md', '--resume', 'sess-1'])
  assert.deepEqual(cliArgs({ provider: 'claude', pluginBase: base }), [])
  assert.deepEqual(cliArgs({ provider: 'codex', resumeId: 'thread-1', servers: [server], pluginBase: base }),
    ['-c', 'mcp_servers.hanul={"url"="http://127.0.0.1:1234/token"}', 'resume', 'thread-1'])
  assert.deepEqual(cliArgs({ provider: 'codex', servers: [server], pluginBase: base }), ['-c', 'mcp_servers.hanul={"url"="http://127.0.0.1:1234/token"}'])
})

test('terminals forward input, output and exit, and close kills the pty before considering force cleanup', async () => {
  const { t, ptys, events, killedTrees } = terminals()
  let exited = 0
  const id = t.open({ file: 'pwsh.exe', args: [], cwd: 'C:\\p', env: {}, label: 'shell', onExit: () => exited++ })
  ptys[0].data!('안녕')
  t.write(id, '한글\r'); t.resize(id, 120, 40)
  assert.deepEqual(ptys[0].written, ['한글\r']); assert.deepEqual(ptys[0].size, [120, 40])
  await t.close(id)
  assert.deepEqual(killedTrees, []); assert.equal(exited, 1)
  assert.deepEqual(events, [{ terminalId: id, data: '안녕' }, { terminalId: id, exit: 0 }])
  assert.doesNotThrow(() => t.write(id, 'x')) // 닫힌 터미널 입력은 조용히 버린다
  t.open({ file: 'a', args: [], cwd: '.', env: {}, label: 'x' }); t.open({ file: 'b', args: [], cwd: '.', env: {}, label: 'y' })
  await t.closeAll()
  assert.equal(ptys.filter(p => p.killed).length, 3)
})

test('terminal close returns before cleanup, keeps the event loop free, and forces only after the grace period', async () => {
  const order: string[] = []
  let alive = true
  const pty = new FakePty('shell', [], { cwd: '.', env: {} })
  pty.kill = () => { order.push('pty') }
  const t = new Terminals(() => undefined, () => pty, async pid => {
    assert.equal(pid, pty.pid)
    order.push('tree'); alive = false
  }, () => alive)
  const id = t.open({ file: 'shell', args: [], cwd: '.', env: {}, label: 'test' })
  await t.close(id)
  assert.equal(t.has(id), false)
  assert.deepEqual(order, ['pty'])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(order, ['pty'], 'the event loop runs before force cleanup')
  let drained = false
  const all = t.closeAll().then(() => { drained = true })
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(drained, false, 'app quit waits even for a terminal already removed from the UI')
  assert.deepEqual(order, ['pty'], 'no taskkill during the grace period')
  await all
  assert.deepEqual(order, ['pty', 'tree'])
})

test('terminal close skips taskkill when the process dies within the grace period', async () => {
  let alive = true
  const pty = new FakePty('shell', [], { cwd: '.', env: {} }), killed: number[] = []
  const t = new Terminals(() => undefined, () => pty, async pid => { killed.push(pid) }, () => alive)
  const id = t.open({ file: 'shell', args: [], cwd: '.', env: {}, label: 'test' })
  await t.close(id)
  alive = false
  await t.closeAll()
  assert.deepEqual(killed, [])
})

test('terminal close cleans an owned console host even after the pty exit event', async () => {
  const pty = Object.assign(new FakePty('shell', [], { cwd: '.', env: {} }), { cleanupPids: [987654] })
  const alive = new Set(pty.cleanupPids), killed: number[] = []
  const t = new Terminals(() => undefined, () => pty, async pid => { killed.push(pid); alive.delete(pid) }, pid => alive.has(pid))
  const id = t.open({ file: 'shell', args: [], cwd: '.', env: {}, label: 'test' })
  pty.end()
  await t.closeAll()
  assert.equal(t.has(id), false)
  assert.equal(pty.killed, 0)
  assert.deepEqual(killed, pty.cleanupPids)
})

test('CLI resume closes the Han-ul lead process first, blocks chat meanwhile, and resumes the same session after', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '대화', 'claude')
    service.send(conversation.id, '안녕')
    await waitFor(() => f.adapters.claude.sessions[0]?.sent.length === 1)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '네' })
    await waitFor(() => !service.snapshot(conversation.id).active)
    const lead = f.adapters.claude.sessions[0]
    assert.equal(lead.closeCount, 0)
    const { t, ptys } = terminals()
    const cli = new TerminalService(f.db, t, service, f.dir, () => f.cwd)
    const opened = await cli.openCli({ projectId: f.project.id, conversationId: conversation.id, provider: 'claude', mode: 'resume' })
    assert.equal(lead.closeCount, 1, 'Han-ul lead process is closed before the CLI starts')
    assert.equal(opened.bridge, true)
    const args = ptys[0].args
    assert.deepEqual(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2), ['--resume', 'claude-session-1'])
    assert.ok(args.includes('--plugin-dir'))
    assert.equal(ptys[0].opts.cwd, f.cwd)
    assert.throws(() => service.send(conversation.id, '또'), /CLI 화면/)
    service.warm(conversation.id)
    assert.equal(f.adapters.claude.opens.length, 1, 'no Han-ul lead process while the CLI uses the session')
    const closing = t.close(opened.terminalId)
    const alsoClosing = t.close(opened.terminalId)
    assert.equal(ptys[0].killed, 1)
    assert.throws(() => service.send(conversation.id, '닫는 중'), /CLI 화면/)
    assert.equal(f.adapters.claude.opens.length, 1)
    f.adapters.claude.records.get(lead.sessionId)!.push({
      type: 'user', uuid: 'cli-question', timestamp: new Date().toISOString(),
      message: { content: 'CLI 질문' }
    }, {
      type: 'assistant', uuid: 'cli-last', timestamp: new Date().toISOString(),
      message: { content: [{ type: 'text', text: 'CLI 마지막 답' }] }
    })
    f.adapters.claude.revision++
    assert.equal(service.snapshot(conversation.id).messages.some(m => m.text === 'CLI 마지막 답'), false)
    await Promise.all([closing, alsoClosing])
    await waitFor(() => f.adapters.claude.opens.length === 2)
    await waitFor(() => service.snapshot(conversation.id).messages.some(m => m.text === 'CLI 마지막 답'))
    assert.equal(f.adapters.claude.opens[1].resumeId, 'claude-session-1')
    assert.equal(service.snapshot(conversation.id).messages.some(m => m.role === 'system' && m.text.includes('CLI 화면')), false)
    // 새로 열기: 대화와 연결하지 않고(이어 쓰지 않음) 팀 도구만 붙인다. 대화가 없으면 팀 도구 없이
    const fresh = await cli.openCli({ projectId: f.project.id, conversationId: conversation.id, provider: 'claude', mode: 'new' })
    assert.ok(!ptys[1].args.includes('--resume')); assert.equal(fresh.bridge, true)
    const draft = await cli.openCli({ projectId: f.project.id, provider: 'codex', mode: 'new' })
    assert.ok(!ptys[2].args.includes('-c') && !ptys[2].args.includes('resume')); assert.equal(draft.bridge, false)
    await assert.rejects(cli.openCli({ projectId: f.project.id, provider: 'claude', mode: 'resume' }), /이어서 열 대화가 없습니다/)
    await t.closeAll()
  } finally { await f.cleanup() }
})

test('Codex command hook reports state only after receiving a lifecycle event and is revoked on exit', async () => {
  const f = fixture()
  const bridge = new Bridge()
  const { t, ptys, events } = terminals()
  try {
    const cli = new TerminalService(f.db, t, f.createService(), f.dir, () => f.cwd, bridge)
    const { terminalId } = await cli.openCli({ projectId: f.project.id, provider: 'codex', mode: 'new' })
    const url = ptys[0].opts.env.HANUL_CODEX_HOOK_URL!
    assert.equal(cli.cliState(terminalId), 'unknown')
    const runHook = (event: string, turn = 'turn-1') => new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', path.resolve(__dirname, '../src/main/terminal/codexHook.ts')], {
        env: { ...process.env, HANUL_CODEX_HOOK_URL: url }, stdio: ['pipe', 'ignore', 'inherit']
      })
      child.once('error', reject)
      child.once('close', code => code === 0 ? resolve() : reject(new Error(`Hook exited ${code}`)))
      child.stdin.end(JSON.stringify({ hook_event_name: event, turn_id: turn, prompt: 'not forwarded' }))
    })
    await runHook('UserPromptSubmit')
    assert.equal(cli.cliState(terminalId), 'busy')
    await runHook('Interrupt')
    assert.equal(cli.cliState(terminalId), 'idle')
    // async hooks: a turn's late start after its end must not flip the state back to busy
    await runHook('Stop', 'turn-2'); await runHook('UserPromptSubmit', 'turn-2')
    assert.equal(cli.cliState(terminalId), 'idle')
    ptys[0].end()
    assert.deepEqual(events, [])
    await t.close(terminalId)
    assert.deepEqual(events, [{ terminalId, exit: 0 }])
    assert.equal(cli.cliState(terminalId), 'unknown')
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 404)
  } finally {
    await t.closeAll()
    await bridge.close()
    await f.cleanup()
  }
})

test('CLI hooks report busy, finished and exited states for the linked conversation', async () => {
  const f = fixture()
  const bridge = new Bridge()
  const { t, ptys } = terminals()
  const activity: Array<{ id: string; terminalId: string; running: boolean; unread: boolean }> = []
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '대화', 'claude')
    service.send(conversation.id, '안녕')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '네' })
    await waitFor(() => !service.snapshot(conversation.id).active)
    const id = service.currentId(conversation.id)
    const cli = new TerminalService(f.db, t, service, f.dir, () => f.cwd, bridge, undefined,
      (id: string, terminalId: string, running: boolean, unread: boolean) => { activity.push({ id, terminalId, running, unread }) })
    const { terminalId } = await cli.openCli({ projectId: f.project.id, conversationId: id, provider: 'claude', mode: 'resume' })
    const { args } = ptys[0]
    const { hooks } = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8'))
    const url = hooks.UserPromptSubmit[0].hooks[0].url
    const hook = async (name: string) => assert.equal((await fetch(url, {
      method: 'POST', body: JSON.stringify({ hook_event_name: name, session_id: id })
    })).status, 200)
    await hook('UserPromptSubmit')
    await hook('Stop')
    await hook('UserPromptSubmit')
    ptys[0].end()
    await t.close(terminalId)
    assert.deepEqual(activity, [
      { id, terminalId, running: true, unread: false },
      { id, terminalId, running: false, unread: true },
      { id, terminalId, running: true, unread: false },
      { id, terminalId, running: false, unread: false }
    ])
  } finally {
    await t.closeAll()
    await bridge.close()
    await f.cleanup()
  }
})

for (const provider of ['claude', 'codex'] as const) for (const active of [false, true]) test(`CLI /resume follows an already ${active ? 'running' : 'warmed'} ${provider} session without moving the old conversation`, async () => {
  const f = fixture()
  const bridge = new Bridge()
  const { t, ptys } = terminals()
  try {
    const service = f.createService()
    const adapter = f.adapters[provider]
    const source = service.create(f.project.id, 'source', provider)
    service.send(source.id, 'source input')
    await waitFor(() => !!adapter.sessions[0]?.sent.length)
    adapter.sessions[0].emit({ t: 'done', text: 'source answer' })
    await waitFor(() => !service.snapshot(source.id).active)
    const target = service.create(f.project.id, 'target', provider)
    service.send(target.id, 'target input')
    await waitFor(() => !!adapter.sessions[1]?.sent.length)
    const existing = adapter.sessions[1]
    if (!active) {
      existing.emit({ t: 'done', text: 'target answer' })
      await waitFor(() => !service.snapshot(target.id).active)
    }
    const sourceId = service.currentId(source.id)
    const rooms = new MessengerRooms(f.db)
    const sourceRoom = rooms.createChat(f.project.id, sourceId)
    const targetRoom = rooms.createChat(f.project.id, existing.sessionId)
    let shown: string | undefined
    const cli = new TerminalService(f.db, t, service, f.dir, () => f.cwd, bridge, (_terminalId, conversation) => { shown = conversation.id })
    const { terminalId } = await cli.openCli({ projectId: f.project.id, conversationId: sourceId, provider, mode: 'resume' })
    const { args } = ptys[0]
    let url: string
    if (provider === 'claude') {
      const config = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8'))
      url = config.hooks.SessionStart[0].hooks[0].url
    } else {
      assert.ok(args.some(arg => arg.startsWith('hooks.SessionStart=[{matcher="resume",')))
      url = ptys[0].opts.env.HANUL_CODEX_HOOK_URL!
    }
    const response = await fetch(url, { method: 'POST', body: JSON.stringify({
      hook_event_name: 'SessionStart', ...(provider === 'claude' ? { source: 'resume' } : {}), session_id: existing.sessionId
    }) })
    assert.equal(response.status, 200)
    await waitFor(() => shown === existing.sessionId)
    assert.equal(existing.closeCount, 1)
    assert.equal(service.snapshot(sourceId).sessionId, sourceId)
    assert.ok(service.snapshot(sourceId).messages.some(message => message.text === 'source answer'))
    assert.equal(rooms.roomOfConversation(sourceId), sourceRoom.id)
    assert.equal(rooms.roomOfConversation(existing.sessionId), targetRoom.id)
    assert.throws(() => service.send(existing.sessionId, 'duplicate'), /CLI 화면/)
    await t.close(terminalId)
    await waitFor(() => adapter.opens.length === 3)
    assert.equal(adapter.opens[2].resumeId, existing.sessionId)
  } finally {
    await t.closeAll()
    await bridge.close()
    await f.cleanup()
  }
})

test('login status is read once per account and refreshed only on login, logout or explicit recheck', async () => {
  const f = fixture()
  try {
    let reads = 0
    f.adapters.claude.loginStatus = async () => { reads++; return 'ok' }
    Object.assign(f.adapters.claude, { loginInfo: async () => ({ loggedIn: true, checkedAt: 0 }) })
    const accounts = new Accounts(f.db, f.dir, f.adapters)
    await accounts.list(); await accounts.list(); await accounts.list()
    assert.equal(reads, 1)
    const id = (await accounts.list()).find(r => r.account.provider === 'claude')!.account.id
    await accounts.loginInfo(id, true)
    await accounts.list()
    assert.equal(reads, 2)
    await accounts.login(id)
    await accounts.list()
    assert.equal(reads, 3)
  } finally { await f.cleanup() }
})

test('CLI run and exit state reaches the same chat tab activity path as the lead and workers', () => {
  const ipc = readFileSync(path.join(__dirname, '../src/main/ipc.ts'), 'utf8')
  assert.match(ipc, /new TerminalService\([\s\S]*?chatTabs\.activityChanged\(conversationId, terminalId, running, unread\)\)/)
})

test('계정 종료는 열려 있거나 여는 중인 해당 CLI의 종료만 기다린다', async () => {
  const f = fixture()
  const { t, ptys, events } = terminals()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '대화', 'claude')
    const accountId = service.leadAccount(conversation.id)!.id
    const cli = new TerminalService(f.db, t, service, f.dir, () => f.cwd)
    cli.openShell(f.project.id)
    await cli.openCli({ projectId: f.project.id, provider: 'codex', mode: 'new' })
    const draft = await cli.openCli({ projectId: f.project.id, provider: 'claude', mode: 'new' })
    const opening = cli.openCli({ projectId: f.project.id, provider: 'codex', mode: 'new', conversationId: conversation.id })
    await cli.closeAccount(accountId)
    const linked = await opening
    assert.deepEqual(ptys.map(p => p.killed), [0, 0, 1, 1])
    assert.deepEqual(events.map(e => e.terminalId).sort(), [draft.terminalId, linked.terminalId].sort())
  } finally { await t.closeAll(); await f.cleanup() }
})

for (const outcome of ['switched', 'failed'] as const) {
  test(`계정 종료는 CLI에서 예약한 나가는 리드 전환을 기다린 뒤 정리한다 (${outcome})`, async () => {
    const f = fixture()
    const { t } = terminals()
    let open!: () => void
    try {
      const service = f.createService()
      const { id } = service.create(f.project.id, '대화', 'claude')
      service.send(id, '안녕')
      await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
      f.adapters.claude.sessions[0].emit({ t: 'done', text: '네' })
      await waitFor(() => !service.snapshot(id).active)
      const accountId = service.leadAccount(id)!.id
      const cli = new TerminalService(f.db, t, service, f.dir, () => f.cwd)
      await cli.openCli({ projectId: f.project.id, conversationId: id, provider: 'claude', mode: 'resume' })
      service.orchestra.switchLead(id, 'codex', 'default')
      f.adapters.codex.opening = new Promise<void>((resolve, reject) => { open = outcome === 'switched' ? resolve : () => reject(new Error('열기 실패')) })
      let closed = false
      const closing = cli.closeAccount(accountId).then(() => service.closeAccount(accountId)).then(() => { closed = true })
      await waitFor(() => f.adapters.codex.opens.length === 1)
      await new Promise(resolve => setTimeout(resolve, 20))
      assert.equal(closed, false, '이전 계정을 쓰는 동안 로그아웃으로 넘어가지 않는다')
      open()
      await closing
      await waitFor(() => !service.leadSwitching(id))
      assert.equal(service.snapshot(id).account?.provider, outcome === 'switched' ? 'codex' : 'claude')
      if (outcome === 'switched') assert.equal(f.adapters.codex.sessions[0].closeCount, 0, '새 리드는 닫지 않는다')
      assert.ok(f.adapters.claude.sessions.every(session => session.closeCount > 0))
    } finally { open?.(); await t.closeAll(); await f.cleanup() }
  })
}

test('서로 반대로 전환 중인 두 계정을 함께 종료해도 들어오는 전환을 취소하고 모두 끝난다', async () => {
  const f = fixture()
  let open!: () => void
  try {
    const service = f.createService()
    const first = service.create(f.project.id, '하나', 'claude'), second = service.create(f.project.id, '둘', 'codex')
    const claude = service.leadAccount(first.id)!.id, codex = service.leadAccount(second.id)!.id
    f.adapters.claude.opening = f.adapters.codex.opening = new Promise<void>(resolve => { open = resolve })
    service.switchLead(first.id, 'codex', 'default')
    service.switchLead(second.id, 'claude', 'default')
    const closing = Promise.all([service.closeAccount(claude), service.closeAccount(codex)])
    open()
    await closing
    await waitFor(() => !service.leadSwitching(first.id) && !service.leadSwitching(second.id))
    assert.equal(service.snapshot(first.id).account?.id, claude)
    assert.equal(service.snapshot(second.id).account?.id, codex)
    assert.ok([...f.adapters.claude.sessions, ...f.adapters.codex.sessions].every(session => session.closeCount > 0))
  } finally { open?.(); await f.cleanup() }
})

test('계정 종료는 그 계정으로 들어오는 리드 전환을 취소하고 원래 리드로 남긴다', async () => {
  const f = fixture()
  let open!: () => void
  try {
    const service = f.createService()
    const { id } = service.create(f.project.id, '대화', 'claude')
    const target = service.accountForLead('codex').id
    f.adapters.codex.opening = new Promise<void>(resolve => { open = resolve })
    service.switchLead(id, 'codex', 'default')
    await waitFor(() => f.adapters.codex.opens.length === 1)
    const closing = service.closeAccount(target)
    open()
    await closing
    await waitFor(() => !service.leadSwitching(id))
    assert.equal(service.snapshot(id).account?.provider, 'claude')
    assert.ok(f.adapters.codex.sessions.every(session => session.closeCount > 0))
  } finally { open?.(); await f.cleanup() }
})
