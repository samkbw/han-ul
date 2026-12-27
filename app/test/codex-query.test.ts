import './helpers/i18n'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'
import type { Account } from '../src/main/adapters/types'
import { OfficialSessions } from '../src/main/sessions'

type Request = { id?: number; method: string; params: Record<string, unknown> }
class QueryServer extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode = null
  calls: Request[] = []
  holdList = false
  historyUnavailable = false
  constructor(login: unknown) {
    super()
    this.stdin.on('data', chunk => {
      for (const line of String(chunk).trim().split('\n')) {
        const call: Request = JSON.parse(line)
        this.calls.push(call)
        switch (call.method) {
          case 'initialize': this.reply(call, { userAgent: 'codex/0.172.0' }); break
          case 'thread/list':
            if (!this.holdList) this.reply(call, { data: [{ id: 'thread' }], nextCursor: call.params.cursor || call.params.includedThreadIds ? null : 'next' })
            break
          case 'thread/turns/list': this.send({ id: call.id, error: { message: 'thread not loaded' } }); break
          case 'thread/read':
            if (this.historyUnavailable) this.send({ id: call.id, error: { message: 'thread not loaded' } })
            else this.reply(call, { thread: { turns: ['saved turn'] } })
            break
          case 'thread/archive':
          case 'thread/name/set': this.reply(call, {}); break
          case 'skills/list': this.reply(call, { data: [] }); break
          case 'account/read': this.reply(call, { account: login }); break
          case 'model/list': this.reply(call, { data: [], nextCursor: null }); break
          case 'account/rateLimits/read': this.send({ id: call.id, error: { message: 'usage failed' } }); break
        }
      }
    })
  }
  send(value: unknown) { this.stdout.write(JSON.stringify(value) + '\n') }
  reply(call: Request, result: unknown) { this.send({ id: call.id, result }) }
  kill(code = 0) {
    if (this.exitCode !== null) return true
    this.exitCode = code
    this.emit('exit', code)
    this.emit('close', code)
    return true
  }
}

const account: Account = { id: 'codex-1', provider: 'codex', name: 'Codex', home: 'C:/codex-one' }
function setup() {
  const servers: QueryServer[] = [], cwds: Array<string | undefined> = [], logoutExitCodes: Array<number | null> = []
  let login: unknown = null
  const spawn: SpawnCli = (_bin, args, _acc, cwd) => {
    const child = new QueryServer(login)
    if (args[0] === 'logout') {
      logoutExitCodes.push(...servers.map(server => server.exitCode))
      queueMicrotask(() => child.kill())
    } else {
      assert.equal(args[0], 'app-server')
      servers.push(child)
      cwds.push(cwd)
    }
    return child as unknown as ReturnType<SpawnCli>
  }
  return { spawn, adapter: new CodexAdapter(spawn), servers, cwds, logoutExitCodes, setLogin: (value: unknown) => { login = value } }
}

test('concurrent and sequential queries share one initialized process across adapters and folders', async () => {
  const { spawn, adapter, servers, cwds } = setup()
  const sessions = new CodexAdapter(spawn)
  const [list, found] = await Promise.all([
    sessions.listSessions(account, 'C:/one'),
    sessions.findSession(account, 'C:/two', 'thread'),
    adapter.listModels(account)
  ])
  assert.equal(list.length, 2)
  assert.equal(found.id, 'thread')
  assert.deepEqual(await sessions.readSession(account, 'thread', 'C:/three'), ['saved turn'])
  await adapter.listCommands(account, 'C:/four')
  await sessions.threadRequest(account, 'thread/archive', { threadId: 'thread' })
  assert.deepEqual(cwds, [undefined])
  const calls = servers[0].calls
  assert.equal(calls.filter(call => call.method === 'initialize').length, 1)
  assert.equal(calls.filter(call => call.method === 'initialized').length, 1)
  assert.deepEqual(calls.filter(call => call.method === 'thread/list').map(call => call.params.cwd).sort(), ['C:/one', 'C:/one', 'C:/two'])
  assert.deepEqual(calls.find(call => call.method === 'skills/list')?.params.cwds, ['C:/four'])
})

test('the next query reconnects after a process exit or a closed stream', async () => {
  const { adapter, servers } = setup()
  assert.equal((await adapter.findSession(account, 'C:/one', 'thread')).id, 'thread')
  servers[0].kill(1)
  assert.equal((await adapter.findSession(account, 'C:/one', 'thread')).id, 'thread')
  assert.equal(servers.length, 2)
  const closed = new Promise<void>(resolve => servers[1].stdout.once('close', resolve))
  servers[1].stdout.destroy()
  await closed
  assert.equal((await adapter.findSession(account, 'C:/one', 'thread')).id, 'thread')
  assert.equal(servers.length, 3)
})

test('an RPC failure leaves a concurrent thread lookup and the shared connection intact', async () => {
  const { adapter, servers } = setup()
  await adapter.findSession(account, 'C:/one', 'thread')
  const server = servers[0]
  server.holdList = true
  server.historyUnavailable = true
  const listing = adapter.findSession(account, 'C:/two', 'thread')
  const failure = assert.rejects(adapter.readSession(account, 'thread', 'C:/two'), /thread not loaded/)
  await failure
  assert.equal(server.exitCode, null)
  const call = server.calls.find(call => call.method === 'thread/list' && call.params.cwd === 'C:/two')!
  assert.ok(call)
  server.holdList = false
  server.reply(call, { data: [{ id: 'thread' }] })
  assert.equal((await listing)?.id, 'thread')
  assert.equal((await adapter.findSession(account, 'C:/three', 'thread'))?.id, 'thread')
  assert.equal(servers.length, 1)
})

test('account ID and home isolate connections and logout closes the shared account connection first', async () => {
  const { spawn, adapter, servers, logoutExitCodes } = setup()
  await adapter.listSessions(account, 'C:/one')
  await adapter.listSessions({ ...account, id: 'codex-2' }, 'C:/one')
  await adapter.listSessions({ ...account, home: 'C:/codex-two' }, 'C:/one')
  await new CodexAdapter(spawn).logout(account)
  assert.deepEqual(logoutExitCodes, [0, null, null])
  await adapter.listSessions(account, 'C:/one')
  assert.equal(servers.length, 4)
})

test('login status checks open a fresh connection and see changes outside Hanul', async () => {
  const { adapter, servers, setLogin } = setup()
  await adapter.listSessions(account, 'C:/one')
  assert.equal((await adapter.check(account)).login, 'logged_out')
  setLogin({ type: 'apiKey' })
  assert.equal((await adapter.loginInfo(account)).loggedIn, true)
  assert.equal((await adapter.check(account)).login, 'ok')
  await adapter.listSessions(account, 'C:/one')
  assert.deepEqual(servers.map(server => server.exitCode), [null, 0, 0, 0])
})

test('fresh waits for the original cold list after the screen timeout', async () => {
  let finish!: (value: unknown) => void
  let reads = 0
  const sessions = new OfficialSessions(undefined, () => {
    reads++
    return new Promise(resolve => { finish = resolve })
  })
  const claude = { ...account, provider: 'claude' as const }
  assert.equal(await sessions.listSessions(claude, 'C:/one'), null)
  const fresh = sessions.listSessions(claude, 'C:/one', { fresh: true })
  const same = sessions.listSessions(claude, 'C:/one', { fresh: true })
  finish([{ sessionId: 'thread', lastModified: 1 }])
  assert.equal(fresh, same)
  assert.equal((await fresh)?.[0].id, 'thread')
  assert.equal(reads, 1)
})

test('a list started before a rename cannot replace the updated list', async () => {
  const pending: Array<(value: unknown) => void> = []
  const sessions = new OfficialSessions(undefined, (_acc, request) => request.action === 'list'
    ? new Promise(resolve => { pending.push(resolve) })
    : Promise.resolve(undefined))
  const claude = { ...account, provider: 'claude' as const }, cwd = 'C:/one'
  const before = sessions.listSessions(claude, cwd, { fresh: true })
  await sessions.rename(claude, 'thread', cwd, 'New name')
  const after = sessions.listSessions(claude, cwd, { fresh: true })
  pending[1]([{ sessionId: 'thread', customTitle: 'New name', lastModified: 2 }])
  assert.equal((await after)?.[0].title, 'New name')
  pending[0]([{ sessionId: 'thread', customTitle: 'Old name', lastModified: 1 }])
  assert.equal((await before)?.[0].title, 'New name')
  assert.equal(pending.length, 2)
})

test('a session-changed signal drops the remembered list so the next list reads the new session at once', async () => {
  let lists = 0
  const sessions = new OfficialSessions(undefined, async (_acc, request) => {
    if (request.action !== 'list') return undefined
    lists++
    return lists === 1 ? [{ sessionId: 'old', lastModified: 1 }] : [{ sessionId: 'old', lastModified: 1 }, { sessionId: 'new', lastModified: 2 }]
  })
  const claude = { ...account, provider: 'claude' as const }, cwd = 'C:/one'
  await sessions.listSessions(claude, cwd, { fresh: true })
  // 2초 안의 기억한 목록은 다시 읽지 않는다: 신호가 없으면 옛 목록 그대로
  assert.deepEqual((await sessions.listSessions(claude, cwd))?.map(s => s.id), ['old'])
  assert.equal(lists, 1)
  sessions.invalidate(claude, cwd, 'new', 'turn done')
  assert.deepEqual((await sessions.listSessions(claude, cwd))?.map(s => s.id), ['old', 'new'])
  assert.equal(lists, 2)
})
