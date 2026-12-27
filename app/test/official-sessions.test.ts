import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OfficialSessions } from '../src/main/sessions'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { Account } from '../src/main/adapters/types'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { SpawnCli } from '../src/main/adapters/process'
import { parseCodexTurns } from '../src/main/transcript'
import { setSessionService } from '../src/main/transcript/sessions'
import { fixture, waitFor } from './fakes'

const account: Account = { id: 'a', name: 'a', provider: 'claude', home: 'synthetic-home' }

test('a new Codex turn shows live items until completion loads its official history', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const adapter = f.adapters.codex
    const reads: string[] = []
    let historyReady = false
    setSessionService(f.db, {
      async listSessions(acc) {
        return acc.provider === 'codex' ? [{ id: 'saved', title: 'Existing conversation', lastModified: 1, preview: 'original prompt' }] : []
      },
      async readMessages(acc, id) {
        reads.push(id)
        if (id !== 'saved' && !historyReady) return null
        return parseCodexTurns(adapter.records.get(id) ?? [], acc.id)
      }
    })
    const draft = service.create(f.project.id, 'New conversation', 'codex')
    service.send(draft.id, 'first prompt')
    await waitFor(() => service.snapshot(draft.id).messages.some(message => message.text === 'first prompt'))
    const lead = adapter.sessions[0]
    const live = await service.refreshForView(lead.sessionId)
    assert.equal(live.sessionId, lead.sessionId)
    assert.equal(live.active, true)
    assert.deepEqual(live.messages.map(message => message.text), ['first prompt'])
    assert.equal(service.latestMessagePreview(lead.sessionId), 'first prompt')
    assert.deepEqual(reads, [])

    historyReady = true
    lead.emit({ t: 'done', text: 'official answer' })
    await waitFor(() => !service.snapshot(lead.sessionId).active)
    assert.deepEqual((await service.refreshForView(lead.sessionId)).messages.map(message => message.text), ['first prompt', 'official answer'])
    assert.equal(service.latestMessagePreview(lead.sessionId), 'official answer')
    assert.deepEqual(reads, [lead.sessionId])

    const saved = (await service.list(f.project.id)).find(conversation => conversation.id === 'saved')!
    service.send(saved.id, 'continued prompt')
    await waitFor(() => service.snapshot(saved.id).messages.some(message => message.text === 'continued prompt'))
    await service.refreshForView(saved.id)
    assert.deepEqual(reads, [lead.sessionId, saved.id], 'an existing session reads history during a turn even with a cold cache')
    adapter.sessions[1].emit({ t: 'done', text: 'continued answer' })
    await waitFor(() => !service.snapshot(saved.id).active)
  } finally { await f.cleanup() }
})
test('single Claude lookup maps info and distinguishes absence from failure without listing', async () => {
  let raw: any = { sessionId: 'one', customTitle: 'custom', lastModified: 5, fileSize: 9, tag: 'hanul', createdAt: 2 }
  const service = new OfficialSessions(new CodexAdapter(), async (acc, request) => {
    assert.equal(acc, account)
    assert.deepEqual(request, { action: 'info', cwd: 'cwd', sessionId: 'one' })
    return raw
  })
  assert.deepEqual(await service.findSession(account, 'cwd', 'one'), {
    id: 'one', title: 'custom', lastModified: 5, fileSize: 9, tag: 'hanul', createdAt: 2
  })
  raw = undefined
  assert.equal(await service.findSession(account, 'cwd', 'one'), null)
  raw = { sessionId: 'one', archived: true }
  assert.equal(await service.findSession(account, 'cwd', 'one'), null)
  assert.equal((await service.findSession(account, 'cwd', 'one', true))?.archived, true)
  const failed = new OfficialSessions(new CodexAdapter(), async () => { throw new Error('unsupported info') })
  await assert.rejects(failed.findSession(account, 'cwd', 'one'), /unsupported info/)
})

test('advanced lists include official archives and reopening updates both list modes', async () => {
  let archived = true
  const calls: string[] = []
  const sessions = new OfficialSessions(new CodexAdapter(), async (_account, request) => {
    calls.push(request.action)
    if (request.action === 'unarchive') { assert.equal(request.sessionId, 'one'); archived = false; return [] }
    return [{ sessionId: 'one', customTitle: 'one', lastModified: 1, archived }]
  })
  assert.deepEqual(await sessions.listSessions(account, 'cwd'), [])
  assert.equal((await sessions.listSessions(account, 'cwd', { includeArchived: true }))?.[0].archived, true)
  assert.deepEqual(calls, ['list', 'list'])
  await sessions.unarchive(account, 'one', 'cwd')
  assert.equal((await sessions.listSessions(account, 'cwd'))?.[0].id, 'one')
  assert.equal((await sessions.listSessions(account, 'cwd', { includeArchived: true }))?.[0].archived, undefined)
  assert.deepEqual(calls, ['list', 'list', 'unarchive', 'list', 'list'])
})

test('Codex loads and restores archives with official thread requests only', async () => {
  const requests: { method: string; params?: Record<string, unknown> }[] = []
  let archived = true
  const spawn: SpawnCli = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null })
    Object.assign(child, {
      kill() { child.exitCode = 0; child.emit('exit', 0); return true },
      stdin: new Writable({ write(chunk, _encoding, done) {
        const message = JSON.parse(String(chunk)); requests.push(message)
        if (message.method === 'thread/unarchive') archived = false
        if (message.id) queueMicrotask(() => child.stdout.write(JSON.stringify({ id: message.id, result: message.method === 'thread/list'
          ? { data: !!message.params.archived === archived ? [{ id: 'one', source: 'vscode', name: 'one', updatedAt: 1 }] : [] } : {} }) + '\n'))
        done()
      } })
    })
    return child as unknown as ReturnType<SpawnCli>
  }
  const sessions = new OfficialSessions(new CodexAdapter(spawn))
  const codex = { ...account, provider: 'codex' as const }
  assert.deepEqual(await sessions.listSessions(codex, 'cwd'), [])
  assert.equal((await sessions.listSessions(codex, 'cwd', { includeArchived: true }))?.[0].archived, true)
  assert.equal((await sessions.findSession(codex, 'cwd', 'one', true))?.archived, true)
  await sessions.unarchive(codex, 'one', 'cwd')
  assert.deepEqual(requests.find(request => request.method === 'thread/unarchive')?.params, { threadId: 'one' })
  assert.equal((await sessions.listSessions(codex, 'cwd'))?.[0].id, 'one')
})
test('unloaded Codex history uses read without resume; unrelated failures propagate', async () => {
  const requests: any[] = []
  let failure = 'thread not loaded: one'
  const spawn: SpawnCli = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null })
    Object.assign(child, {
      kill() { child.exitCode = 0; child.emit('exit', 0); return true },
      stdin: new Writable({ write(chunk, _encoding, done) {
        const m = JSON.parse(String(chunk)); requests.push(m)
        if (m.id) queueMicrotask(() => child.stdout.write(JSON.stringify({ id: m.id, ...(m.method === 'thread/turns/list'
          ? { error: { message: failure } } : { result: m.method === 'thread/read' ? { thread: { turns: [{ id: 'persisted', items: [] }] } } : {} }) }) + '\n'))
        done()
      } })
    })
    return child as unknown as ReturnType<SpawnCli>
  }
  const adapter = new CodexAdapter(spawn), acc = { ...account, provider: 'codex' as const }
  assert.deepEqual(await adapter.readSession(acc, 'one', 'cwd'), [{ id: 'persisted', items: [] }])
  assert.deepEqual(requests.find(r => r.method === 'thread/read').params, { threadId: 'one', includeTurns: true })
  assert.equal(requests.some(r => r.method === 'thread/resume'), false)
  requests.length = 0; failure = 'permission denied'
  await assert.rejects(adapter.readSession(acc, 'one', 'cwd'), /permission denied/)
  assert.equal(requests.some(r => r.method === 'thread/read'), false)
})
test('concurrent official reads share one request and refresh again after completion', async () => {
  let release!: (value: unknown) => void
  let calls = 0
  const service = new OfficialSessions(new CodexAdapter(), () => {
    calls++
    return new Promise(resolve => { release = resolve })
  })
  const first = service.readMessages(account, 'one', 'cwd')
  assert.equal(service.readMessages(account, 'one', 'cwd'), first)
  assert.equal(calls, 1)
  release([])
  await first
  const next = service.readMessages(account, 'one', 'cwd')
  assert.notEqual(next, first)
  assert.equal(calls, 2)
  release([])
  await next
})
test('official Claude list titles and SDK messages map without file parsing', async () => {
  const calls: string[] = []
  const sessions = new OfficialSessions(new CodexAdapter(), async (acc, request) => {
    calls.push(`${acc.home}:${request.action}:${request.cwd}`)
    return request.action === 'list'
      ? [{ sessionId: 'one', customTitle: 'custom', summary: 'summary', firstPrompt: 'prompt', lastModified: 5, fileSize: 9 },
        { sessionId: 'two', summary: 'summary', firstPrompt: 'prompt', lastModified: 6 },
        { sessionId: 'three', firstPrompt: 'prompt', lastModified: 7 }]
      : [{ type: 'user', uuid: 'u', session_id: 'one', parent_tool_use_id: null, message: { content: 'hello' } }]
  })
  assert.deepEqual((await sessions.listSessions(account, 'cwd'))?.map(s => s.title), ['custom', 'summary', 'prompt'])
  assert.equal((await sessions.readMessages(account, 'one', 'cwd'))?.[0].text, 'hello')
  assert.deepEqual(calls, ['synthetic-home:list:cwd', 'synthetic-home:read:cwd'])
})

test('official failures return unavailable rather than an empty authoritative list', async () => {
  const sessions = new OfficialSessions(new CodexAdapter(), async () => { throw new Error('unavailable') })
  assert.equal(await sessions.listSessions(account, 'cwd'), null)
  assert.equal(await sessions.readMessages(account, 'one', 'cwd'), null)
})

test('Codex lists all requested sources through pagination, reads turns, and follows only root threads', async () => {
  const requests: any[] = []
  const children: any[] = []
  const spawn: SpawnCli = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null })
    const emit = (message: unknown) => child.stdout.write(JSON.stringify(message) + '\n')
    Object.assign(child, {
      kill() { child.exitCode = 0; child.emit('exit', 0); return true },
      stdin: new Writable({ write(chunk, _encoding, done) {
        const message = JSON.parse(String(chunk)); requests.push(message)
        if (message.id) queueMicrotask(() => emit({ id: message.id, result: message.method === 'thread/list'
          ? { data: [{ id: message.params.cursor ? 'two' : 'one' }], nextCursor: message.params.cursor ? null : 'next' }
          : message.method === 'thread/turns/list' ? (message.params.cursor ? { data: [{ id: 'turn-2', items: [] }], nextCursor: null } : { data: [{ id: 'turn', items: [] }], nextCursor: 'turns-next' })
          : message.method === 'thread/start' ? { thread: { id: 'root' } } : {} }))
        done()
      } }), emitMessage: emit
    })
    children.push(child)
    return child as unknown as ReturnType<SpawnCli>
  }
  const adapter = new CodexAdapter(spawn), acc = { ...account, provider: 'codex' as const }
  assert.deepEqual((await adapter.listSessions(acc, 'cwd')).map(s => s.id), ['one', 'two'])
  const lists = requests.filter(r => r.method === 'thread/list')
  assert.deepEqual(lists[0].params, { cwd: 'cwd', sourceKinds: ['cli', 'exec', 'appServer', 'vscode'] })
  assert.equal(lists[1].params.cursor, 'next')
  const beforeLookup = requests.length
  assert.equal((await adapter.findSession(acc, 'cwd', 'one'))?.id, 'one')
  assert.deepEqual(requests.slice(beforeLookup).filter(r => r.method === 'thread/list').map(r => r.params), [
    { cwd: 'cwd', sourceKinds: ['cli', 'exec', 'appServer', 'vscode'], includedThreadIds: ['one'] }
  ])
  assert.equal(await adapter.findSession(acc, 'cwd', 'missing'), null)
  assert.deepEqual(await adapter.readSession(acc, 'one', 'cwd'), [{ id: 'turn', items: [] }, { id: 'turn-2', items: [] }])
  const turns = requests.filter(r => r.method === 'thread/turns/list')
  assert.deepEqual(turns[0].params, { threadId: 'one', itemsView: 'full', sortDirection: 'asc' })
  assert.deepEqual(turns[1].params, { threadId: 'one', itemsView: 'full', sortDirection: 'asc', cursor: 'turns-next' })
  assert.equal(requests.some(r => r.method === 'thread/read'), false)
  const session = await adapter.open({ acc, cwd: 'cwd', role: 'lead', instructions: '' })
  children.at(-1).emitMessage({ method: 'thread/started', params: { thread: { id: 'child', cwd: 'cwd', source: { subAgent: {} } } } })
  await new Promise(r => setImmediate(r)); assert.equal(session.sessionId, 'root')
  children.at(-1).emitMessage({ method: 'thread/started', params: { thread: { id: 'new-root', cwd: 'cwd', source: 'appServer' } } })
  await new Promise(r => setImmediate(r)); assert.equal(session.sessionId, 'new-root')
  await session.close()
  assert.deepEqual(children.map(child => child.exitCode), [null, 0], 'only the lead connection closes')
})

test('official list is remembered per account, revalidated in the background, and failures are not remembered', async () => {
  let version = 1, fail = false
  const calls: string[] = []
  const sessions = new OfficialSessions(new CodexAdapter(), async (acc, request) => {
    calls.push(`${acc.id}:${request.action}`)
    if (fail) throw new Error('unavailable')
    return [{ sessionId: 'one', summary: 's', lastModified: version, fileSize: 1 }, { sessionId: 'unchanged', summary: 's', lastModified: 1, fileSize: 1 }]
  })
  sessions.revalidateMs = 0
  const changed: string[] = []
  sessions.onListChanged((acc, cwd, ids) => changed.push(`${acc.id}:${cwd}:${[...ids].join(',')}`))
  assert.equal((await sessions.listSessions(account, 'cwd'))?.[0].lastModified, 1)
  changed.length = 0
  const [a, b] = [sessions.listSessions(account, 'cwd', { fresh: true }), sessions.listSessions(account, 'cwd', { fresh: true })]
  assert.equal(a, b, '같은 요청은 하나로 합친다')
  await a
  assert.equal(calls.length, 2)
  version = 2
  await new Promise(r => setTimeout(r, 2))
  assert.equal((await sessions.listSessions(account, 'cwd'))?.[0].lastModified, 1, '기억한 목록을 바로 돌려준다')
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(changed, ['a:cwd:one'], '뒤에서 다시 읽어 실제로 바뀐 세션만 알린다')
  assert.equal((await sessions.listSessions(account, 'cwd'))?.[0].lastModified, 2)
  await new Promise(r => setTimeout(r, 5))
  assert.equal((await sessions.listSessions({ ...account, id: 'b', home: 'other' }, 'cwd'))?.[0].lastModified, 2)
  assert.ok(calls.includes('b:list'), '계정마다 따로 읽는다')
  fail = true
  assert.equal(await sessions.listSessions({ ...account, id: 'c', home: 'c' }, 'cwd'), null)
  const before = calls.length
  assert.equal(await sessions.listSessions({ ...account, id: 'c', home: 'c' }, 'cwd'), null)
  assert.equal(calls.length, before + 1, '실패는 기억하지 않는다')
})


test('single lookup completes while the full list is pending', async () => {
  let release!: (value: unknown) => void
  const raw = { sessionId: 'one', summary: 'title', lastModified: 1 }
  const service = new OfficialSessions(new CodexAdapter(), async (_acc, request) => request.action === 'list'
    ? new Promise(resolve => { release = resolve }) : raw)
  const listing = service.listSessions(account, 'cwd', { fresh: true })
  try { assert.equal((await service.findSession(account, 'cwd', 'one'))?.id, 'one') }
  finally { release([raw]); await listing }
})

test('a cold slow list releases the screen and publishes the eventual result', async () => {
  let release!: (value: unknown) => void
  const service = new OfficialSessions(new CodexAdapter(), () => new Promise(resolve => { release = resolve }))
  let changes = 0
  service.onListChanged(() => { changes++ })
  const started = Date.now()
  assert.equal(await service.listSessions(account, 'cwd'), null)
  assert.ok(Date.now() - started < 2000)
  release([{ sessionId: 'one', lastModified: 1, fileSize: 2 }])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(changes, 1)
  assert.equal((await service.listSessions(account, 'cwd'))?.[0].id, 'one')
})


test('picker fresh list waits beyond restore cap, and unavailable features differ from read failures', async () => {
  let release!: (value: unknown) => void
  const service = new OfficialSessions(new CodexAdapter(), () => new Promise(resolve => { release = resolve }))
  let completed = false
  const picker = service.listSessions(account, 'cwd', { fresh: true }).then(list => { completed = true; return list })
  assert.equal(await service.listSessions(account, 'cwd'), null)
  assert.equal(completed, false, 'restore timeout must not complete the picker request')
  release([{ sessionId: 'slow', lastModified: 1 }])
  assert.equal((await picker)?.[0].id, 'slow')
  const absent = new OfficialSessions(new CodexAdapter(), async () => { throw Object.assign(new Error('공식 세션 목록을 지원하지 않습니다.'), { code: 'UNSUPPORTED_METHOD' }) })
  await assert.rejects(absent.listSessions(account, 'cwd', { fresh: true }), /공식 세션 목록을 지원하지 않습니다/)
  assert.equal(await absent.listSessions(account, 'cwd'), null, 'restore preserves history when the feature disappears')
  const failed = new OfficialSessions(new CodexAdapter(), async () => { throw new Error('network failure') })
  assert.equal(await failed.listSessions(account, 'cwd', { fresh: true }), null)
  const codex = new CodexAdapter()
  codex.listSessions = async () => { throw Object.assign(new Error('Method not found'), { code: -32601 }) }
  const missingCodex = new OfficialSessions(codex)
  await assert.rejects(missingCodex.listSessions({ ...account, provider: 'codex' }, 'cwd', { fresh: true }), /공식 세션 목록을 지원하지 않습니다/)
})

test('conversation refresh renders before settings, coalesces requests, and does not retry stale snapshots', async () => {
  const { readFileSync } = await import('node:fs')
  const { stripTypeScriptTypes } = await import('node:module')
  const source = readFileSync('src/renderer/src/components/ChatPanel.tsx', 'utf8')
  const body = source.slice(source.indexOf('    let requested = 0'), source.indexOf('    refreshRef.current = refresh'))
  // refresh가 부르는 같은 파일의 도우미 함수도 함께 넣는다
  const helperStart = source.indexOf('function sameTranscriptMessages(')
  const helperEnd = source.indexOf(String.fromCharCode(10) + '}', helperStart) + 2
  const helper = source.slice(helperStart, helperEnd)
  const snapshots: ((value: any) => void)[] = []
  const settings: ((value: any) => void)[] = []
  let rendered: any = null
  let effort = ''
  let switching = false
  const api = { invoke: (channel: string) => new Promise(resolve => (channel === 'chat.snapshot' ? snapshots : settings).push(resolve)) }
  const js = stripTypeScriptTypes(`${helper}
  function create() {
    let alive = true, latestVersion = 0, adopted = false;
    const conversationId = 'c', card = { current: { id: null } }, dispatchCard = () => {}, setPendingSend = () => {}, awaitingDraftSnapshot = false, setDraftSubmission = () => {};
    ${body}
    return { refresh, version: (v: number) => { latestVersion = v }, stop: () => { alive = false } };
  }`)
  const runner = new Function('api', 'setSnapshot', 'setEffort', 'setLeadSwitching', 'errText', `${js}; return create()`)(
    api, (update: any) => { rendered = update(rendered) }, (value: string) => { effort = value }, (value: boolean) => { switching = value }, String
  )
  const first = runner.refresh()
  snapshots.shift()!({ version: 1, messages: [], leadSwitching: true })
  await first
  assert.equal(rendered.version, 1)
  assert.equal(effort, 'default', 'first paint uses the snapshot while the settings request remains pending')
  assert.equal(switching, true)
  const second = runner.refresh()
  assert.equal(runner.refresh(), second)
  assert.equal(runner.refresh(), second)
  assert.equal(snapshots.length, 1, 'only one snapshot is in flight')
  snapshots.shift()!({ version: 2, messages: [] })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(rendered.version, 1, 'superseded response is discarded')
  assert.equal(snapshots.length, 1, 'all pending refreshes collapse into one latest request')
  snapshots.shift()!({ version: 3, messages: [] })
  await second
  assert.equal(switching, false)
  settings.at(-1)!({ effort: 'new' })
  settings[0]({ effort: 'old' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(effort, 'new')
  runner.version(10)
  const stale = runner.refresh()
  snapshots.shift()!({ version: 4, messages: [] })
  await stale
  assert.equal(rendered.version, 3)
  assert.equal(snapshots.length, 0, 'stale response does not recursively refresh')
  runner.stop()
})


test('all session list surfaces use the same official list hook', async () => {
  const { readFileSync } = await import('node:fs')
  for (const name of ['SessionPicker', 'ConversationList']) {
    const source = readFileSync(`src/renderer/src/components/${name}.tsx`, 'utf8')
    assert.match(source, /useConversations/)
    assert.doesNotMatch(source, /sessions\.list|sessions\.open/)
  }
  const messenger = readFileSync('src/renderer/src/messenger/Messenger.tsx', 'utf8')
  assert.match(messenger, /useMessengerConversations/)
  assert.doesNotMatch(messenger, /sessions\.list|sessions\.open/)
})
