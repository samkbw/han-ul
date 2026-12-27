import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseHandoff } from '../src/main/conversation/handoff'
import { pendingHandoffInstructions, readHandoffInstructions } from '../src/main/conversation/instructions'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import type { ChatEvent } from '../src/shared/ipc-types'
import { events } from '../src/main/events'
import { sessionService, setSessionService } from '../src/main/transcript/sessions'
import { MessengerRooms } from '../src/main/messenger/rooms'
import { lastConversation, saveLastConversation } from '../src/main/store/workspace'
import { fixture, postMcp, waitFor } from './fakes'

test('switching Claude → Codex → Claude starts a new Claude session and hands off the Codex location', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { claude, codex } = f.adapters
    claude.readUsage = async () => ({ checkedAt: Date.now(), windows: [{ label: 'primary', percent: 10 }] })
    codex.readUsage = async () => ({ checkedAt: Date.now(), windows: [{ label: 'primary', percent: 90 }] })
    const chat = service.create(f.project.id, 'lead', 'claude')
    service.send(chat.id, 'first Claude turn')
    await waitFor(() => !!claude.sessions[0]?.sent.length)
    const original = claude.sessions[0]
    original.emit({ t: 'done', text: 'first answer' })
    await waitFor(() => !service.snapshot(chat.id).active)

    await service.switchLead(original.sessionId, 'codex', 'default', undefined, true)
    const middle = codex.sessions[0]
    assert.match(codex.opens[0].instructions!, /Your role is LEAD/)
    assert.equal(await service.orchestra.leadNote(middle.sessionId), undefined)
    await service.switchLead(middle.sessionId, 'claude', 'default', undefined, true)

    const next = claude.sessions[1]
    assert.match(claude.opens[1].instructions!, /Waiting for the user to choose how to use the team.*Do not assign new tasks.*continue_task/)
    assert.equal(service.orchestra.phase(next.sessionId), 'waiting')
    assert.equal(await service.orchestra.leadNote(next.sessionId), undefined)
    assert.notEqual(next.sessionId, original.sessionId)
    assert.equal(claude.opens[1].resumeId, undefined)
    assert.equal(service.currentId(chat.id), next.sessionId)
    const handoff = claude.opens[1].instructions!.split('\n').find(line => line.startsWith('[HANUL:handoff]'))
    assert.ok(handoff)
    assert.deepEqual(parseHandoff(handoff)?.previous.map(session => session.sessionId), [middle.sessionId])
  } finally { await f.cleanup() }
})

test('selecting a years-old former lead opens and resumes that official session', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { claude, codex } = f.adapters
    const chat = service.create(f.project.id, 'lead', 'claude')
    service.send(chat.id, 'old input')
    await waitFor(() => !!claude.sessions[0]?.sent.length)
    const original = claude.sessions[0]
    original.emit({ t: 'done', text: 'old answer' })
    await waitFor(() => !service.snapshot(chat.id).active)
    await service.switchLead(original.sessionId, 'codex', 'default', undefined, true)
    const current = codex.sessions[0]

    const official = sessionService(f.db)
    const oldDate = Date.UTC(2020, 0, 1)
    setSessionService(f.db, {
      ...official,
      async listSessions(...args) {
        return (await official.listSessions(...args))?.map(session =>
          session.id === original.sessionId ? { ...session, lastModified: oldDate } : session) ?? null
      }
    })
    const selected = (await service.list(f.project.id)).find(entry => entry.id === original.sessionId)
    assert.ok(selected)
    assert.equal(selected.updatedAt, oldDate)
    const snapshot = await service.refreshForView(selected.id)
    assert.equal(snapshot.sessionId, original.sessionId)
    assert.ok(snapshot.messages.some(message => message.text === 'old answer'))

    service.send(selected.id, 'continue here')
    await waitFor(() => !!claude.sessions[1]?.sent.length)
    assert.equal(claude.opens[1].resumeId, original.sessionId)
    claude.sessions[1].emit({ t: 'done', text: 'continued' })
    await waitFor(() => !service.snapshot(selected.id).active)
    assert.equal(service.snapshot(current.sessionId).sessionId, current.sessionId)
  } finally { await f.cleanup() }
})

test('opening the previous Codex session after a Claude handoff sends only to Codex', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { codex, claude } = f.adapters
    const chat = service.create(f.project.id, 'lead', 'codex')
    service.send(chat.id, 'before handoff')
    await waitFor(() => !!codex.sessions[0]?.sent.length)
    const old = codex.sessions[0]
    old.emit({ t: 'done', text: 'old answer' })
    await waitFor(() => !service.snapshot(chat.id).active)
    const rooms = new MessengerRooms(f.db)
    const room = rooms.createChat(f.project.id, old.sessionId)
    saveLastConversation(f.db, f.project.id, { id: old.sessionId, provider: 'codex', accountId: chat.leadAccountId! })

    const open = claude.open.bind(claude)
    claude.open = async options => {
      const session = await open(options)
      await service.list(f.project.id)
      service.infoMessage(session.sessionId, options.acc.id, 'destination already has screen state')
      return session
    }
    await service.switchLead(old.sessionId, 'claude', 'default', undefined, true)
    const next = claude.sessions[0]
    const selected = (await service.list(f.project.id)).find(entry => entry.id === old.sessionId)!
    assert.equal(lastConversation(f.db, f.project.id)?.id, next.sessionId)
    await service.refreshForView(selected.id)
    service.send(selected.id, 'after handoff')
    await waitFor(() => !!codex.sessions[1]?.sent.length || !!next.sent.length)
    try {
      assert.deepEqual(next.sent, [])
      assert.equal(codex.opens[1].resumeId, old.sessionId)
    } finally {
      const receiving = next.sent.length ? next : codex.sessions[1]
      receiving.emit({ t: 'done', text: 'reply' })
      await waitFor(() => !service.snapshot(selected.id).active)
    }
    assert.equal(service.snapshot(selected.id).sessionId, old.sessionId)
    assert.equal(service.snapshot(next.sessionId).account?.provider, 'claude')
    assert.equal(rooms.room(room.id).conversationId, next.sessionId)
    assert.equal(rooms.roomOfConversation(selected.id), undefined)
  } finally { await f.cleanup() }
})

test('handoff checks one official session and keeps its history cutoff after restart', async () => {
  const f = fixture()
  try {
    let service = f.createService()
    const { codex, claude } = f.adapters
    const chat = service.create(f.project.id, 'lead', 'codex')
    service.send(chat.id, 'before handoff')
    await waitFor(() => !!codex.sessions[0]?.sent.length)
    const old = codex.sessions[0]
    old.emit({ t: 'done', text: 'old answer' })
    await waitFor(() => !service.snapshot(chat.id).active)

    const official = sessionService(f.db)
    const lookups: string[] = []
    let lists = 0
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    setSessionService(f.db, {
      ...official,
      async listSessions(...args) { lists++; return official.listSessions(...args) },
      async findSession(account, _cwd, id) {
        lookups.push(id)
        const adapter = f.adapters[account.provider]
        return adapter.records.has(id) ? { id, title: id, lastModified: adapter.revision } : null
      },
      async readMessages(account, ...args) {
        if (account.provider === 'claude') await ready
        return official.readMessages(account, ...args)
      }
    })
    const open = claude.open.bind(claude)
    claude.open = async options => {
      assert.deepEqual(lookups, [old.sessionId])
      assert.equal(lists, 0)
      codex.records.get(old.sessionId)!.push({
        id: 'late', startedAt: (Date.now() + 1000) / 1000,
        items: [{ type: 'userMessage', id: 'late', content: [{ type: 'text', text: 'written during handoff' }] }]
      })
      codex.revision++
      await service.refreshHistory(old.sessionId, old.sessionId)
      assert.ok(service.snapshot(old.sessionId).messages.some(message => message.id === 'late'))
      return open(options)
    }
    const switched = service.switchLead(old.sessionId, 'claude', 'default', undefined, true)!
    assert.equal(service.snapshot(old.sessionId).leadSwitching, true)
    const [[sourceId, transition]] = service.leadTransitions()
    assert.equal(sourceId, old.sessionId)
    assert.deepEqual(transition, { from: 'codex', to: 'claude', startedAt: transition.startedAt })
    assert.ok(transition.startedAt <= Date.now())
    assert.deepEqual(f.notifications.at(-1), { id: sourceId, event: { t: 'leadTransition', phase: 'started', transition } })
    assert.throws(() => service.switchLead(sourceId, 'claude', 'default'), /리드를 바꾸는 중/)
    try {
      await waitFor(() => f.notifications.some(({ event }) => event.t === 'rekeyed' && event.from === old.sessionId))
      assert.equal(service.snapshot(claude.sessions[0].sessionId).leadSwitching, true)
      assert.equal(service.snapshot(old.sessionId).leadSwitching, false)
      assert.deepEqual(service.leadTransitions(), [[claude.sessions[0].sessionId, transition]])
      assert.ok(!service.snapshot(claude.sessions[0].sessionId).messages.some(message => message.id === 'late'))
    } finally { release() }
    const next = await switched
    assert.equal(service.snapshot(next).leadSwitching, false)
    assert.deepEqual(service.leadTransitions(), [])
    assert.deepEqual(f.notifications.filter(({ event }) => event.t === 'leadTransition').at(-1),
      { id: next, event: { t: 'leadTransition', phase: 'completed' } })
    assert.ok(service.snapshot(next).messages.some(message => message.text === 'old answer'))
    assert.ok(!service.snapshot(next).messages.some(message => message.id === 'late'))
    assert.equal(lists, 0)

    await service.close()
    service = f.createService()
    await service.list(f.project.id)
    await service.refreshHistory(next)
    await service.refreshHistory(old.sessionId)
    assert.ok(!service.snapshot(next).messages.some(message => message.id === 'late'))
    assert.ok(service.snapshot(old.sessionId).messages.some(message => message.id === 'late'))
  } finally { await f.cleanup() }
})

test('failed lead transition reports the cause and unlocks the original conversation', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { id } = service.create(f.project.id, 'lead', 'claude')
    f.adapters.codex.open = async () => { throw new Error('target unavailable') }
    const switching = service.switchLead(id, 'codex', 'default', undefined, true)!
    assert.equal(service.leadTransitions()[0]?.[0], id)
    await assert.rejects(switching, /지금 리드\(Claude\)를 그대로 씁니다: target unavailable/)
    assert.deepEqual(service.leadTransitions(), [])
    assert.equal(service.snapshot(id).leadSwitching, false)
    assert.equal(service.snapshot(id).account?.provider, 'claude')
    assert.deepEqual(f.notifications.flatMap(({ event }) => event.t === 'leadTransition' ? [event.phase] : []),
      ['started', 'failed'])
    assert.ok(service.snapshot(id).messages.some(({ text }) => text.includes('target unavailable')))
    service.send(id, 'still here')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: 'answer' })
    await waitFor(() => !service.snapshot(id).active)
  } finally { await f.cleanup() }
})

test('renderer moves a hydrated lead transition to the new ID until a terminal event', () => {
  const source = readFileSync(new URL('../src/renderer/src/leadTransitions.ts', import.meta.url), 'utf8')
  const apply = source.slice(source.indexOf('function apply('), source.indexOf('function subscribe('))
  const transition = { from: 'claude', to: 'codex', startedAt: 1000 } as const
  const update: (event: ChatEvent['event'], id: string) => Map<string, typeof transition> =
    new Function('initial', `let transitions = new Map(initial); ${stripTypeScriptTypes(apply)}
      return (event, conversationId) => { apply({ event, conversationId }); return transitions }`)([['old', transition]])
  assert.deepEqual([...update({ t: 'idle' }, 'old')], [['old', transition]])
  assert.deepEqual([...update({ t: 'leadTransition', phase: 'moved', to: 'new' }, 'old')], [['new', transition]])
  assert.deepEqual([...update({ t: 'idle' }, 'new')], [['new', transition]])
  assert.deepEqual([...update({ t: 'leadTransition', phase: 'completed' }, 'new')], [])
})

test('a late first message in B leaves the A → B → C handoff chain intact', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { id } = service.create(f.project.id, 'lead', 'claude')
    service.send(id, 'message in A')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: 'answer in A' })
    await waitFor(() => !service.snapshot(id).active)
    const middle = (await service.switchLead(id, 'codex', 'default', undefined, true))!
    const open = f.adapters.claude.open.bind(f.adapters.claude)
    f.adapters.claude.open = async options => {
      f.adapters.codex.records.get(middle)!.push({
        id: 'late-b', startedAt: (Date.now() + 1000) / 1000,
        items: [{ type: 'userMessage', id: 'late-b', content: [{ type: 'text', text: 'late in B' }] }]
      })
      f.adapters.codex.revision++
      return open(options)
    }
    const next = (await service.switchLead(middle, 'claude', 'default', undefined, true))!
    const messages = service.snapshot(next).messages
    assert.ok(messages.some(message => message.text === 'answer in A'))
    assert.equal(messages.filter(message => message.kind === 'lead_change').length, 2)
    assert.ok(!messages.some(message => message.id === 'late-b'))
  } finally { await f.cleanup() }
})

test('Claude handoff reuses previous official metadata during the history read', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { id } = service.create(f.project.id, 'lead', 'claude')
    service.send(id, 'before')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    f.adapters.claude.sessions[0].emit({ t: 'done', text: 'answer' })
    await waitFor(() => !service.snapshot(id).active)
    const previous = service.currentId(id)
    const official = sessionService(f.db)
    let calls = 0
    setSessionService(f.db, {
      ...official,
      async findSession(account, cwd, sessionId) {
        if (sessionId === previous) calls++
        return (await official.listSessions(account, cwd))!.find(session => session.id === sessionId) ?? null
      }
    })
    const next = (await service.switchLead(previous, 'codex', 'default', undefined, true))!
    assert.ok(service.snapshot(next).messages.some(message => message.text === 'answer'))
    assert.equal(calls, 1)
  } finally { await f.cleanup() }
})

test('CLI preserves the pending handoff instructions when the new lead has no official record yet', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { id } = service.create(f.project.id, 'lead', 'codex')
    service.send(id, 'before')
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: 'previous answer' })
    await waitFor(() => !service.snapshot(id).active)
    const pending = (await service.switchLead(id, 'claude', 'default', undefined, true))!
    const account = service.leadAccount(pending)!
    const note = readHandoffInstructions(f.dir, account, pending)
    f.adapters.claude.records.delete(pending)
    const route = service.sessionRoute(pending)
    const opened = await service.enterCli(route)
    assert.equal(opened.resumeId, undefined)
    await service.cliSession(route, 'first-official-cli-id')
    assert.ok(readFileSync(opened.instructionsFile, 'utf8').includes(note))
    assert.equal(readHandoffInstructions(f.dir, account, 'first-official-cli-id'), note)
    assert.equal(pendingHandoffInstructions(f.dir, account, pending), false)
    assert.equal(pendingHandoffInstructions(f.dir, account, 'first-official-cli-id'), true)
    assert.equal(service.currentId(route), 'first-official-cli-id')
  } finally { await f.cleanup() }
})

for (const questioned of [false, true]) test(`worker ${questioned ? 'question' : 'completion'} follows the new lead session`, async () => {
  const f = fixture()
  const toolIds: string[] = []
  const finished: { conversationId: string; taskId: string; status: string }[] = []
  const offTool = events.on('tool.used', event => { if (event.name === 'worker after handoff') toolIds.push(event.conversationId) })
  const offFinish = events.on('task.finished', event => finished.push(event))
  try {
    const service = f.createService()
    const { claude, codex } = f.adapters
    for (const adapter of [claude, codex]) adapter.readUsage = async () => ({ checkedAt: Date.now(), windows: [{ label: 'primary', percent: 1 }] })
    const chat = service.create(f.project.id, 'lead', 'claude')
    service.send(chat.id, 'before')
    await waitFor(() => !!claude.sessions[0]?.sent.length)
    claude.sessions[0].emit({ t: 'done', text: 'answer' })
    await waitFor(() => !service.snapshot(chat.id).active)
    const old = service.currentId(chat.id)
    const rooms = new MessengerRooms(f.db)
    const room = rooms.createChat(f.project.id, old)
    const [taskId] = service.orchestra.dispatch(old, [{ title: 'worker', files: [], readOnly: true, prompt: 'read-only', worker: 'codex' }]).taskIds
    await waitFor(() => !!codex.sessions[0]?.sent.length)
    const next = (await service.switchLead(old, 'codex', 'default', undefined, true))!
    const worker = codex.sessions[0]
    if (questioned) {
      const response = await postMcp(codex.opens[0].mcpServers![0], {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_lead', arguments: { question: 'Which file?' } }
      })
      assert.equal(response.status, 200)
      assert.match(await response.text(), /End this turn/)
    }
    worker.emit({ t: 'tool', name: 'worker after handoff', phase: 'start' })
    worker.emit({ t: 'done', text: 'worker done' })
    await waitFor(() => finished.some(event => event.taskId === taskId))
    assert.deepEqual(toolIds, [next])
    const event = finished.find(event => event.taskId === taskId)!
    assert.equal(event.conversationId, next)
    assert.equal(event.status, questioned ? 'question' : 'done')
    assert.equal(rooms.roomOfConversation(event.conversationId), room.id)
  } finally { offTool(); offFinish(); await f.cleanup() }
})

test('one official Claude session never gets two live Han-ul processes across switch, list selection and reopen', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { claude } = f.adapters
    const chat = service.create(f.project.id, 'lead', 'claude')
    service.send(chat.id, 'in A')
    await waitFor(() => !!claude.sessions[0]?.sent.length)
    const original = claude.sessions[0]
    original.emit({ t: 'done', text: 'answer A' })
    await waitFor(() => !service.snapshot(chat.id).active)
    const live = () => claude.sessions.filter(session => session.sessionId === original.sessionId && session.closeCount === 0).length
    assert.equal(live(), 1)
    await service.switchLead(original.sessionId, 'codex', 'default', undefined, true)
    assert.equal(live(), 0)
    for (let round = 0; round < 2; round++) {
      const selected = (await service.list(f.project.id)).find(entry => entry.id === original.sessionId)!
      await service.refreshForView(selected.id)
      service.warm(selected.id)
      await waitFor(() => live() === 1)
    }
    service.send(original.sessionId, 'back in A')
    await waitFor(() => claude.sessions.some(session => session.sessionId === original.sessionId && session.sent.includes('back in A')))
    assert.equal(live(), 1)
  } finally { await f.cleanup() }
})

test('a lead run closes only when official Claude says another connection took over its session', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { claude } = f.adapters
    let notice: ((event: { t: 'notice'; kind: string; label: string; text: string }) => void) | undefined
    const open = claude.open.bind(claude)
    claude.open = async options => Object.assign(await open(options), { onNotice: (handler: typeof notice) => { notice = handler } })
    const chat = service.create(f.project.id, 'lead', 'claude')
    service.send(chat.id, 'hello')
    await waitFor(() => !!claude.sessions[0]?.sent.length)
    claude.sessions[0].emit({ t: 'done', text: 'hi' })
    await waitFor(() => !service.snapshot(chat.id).active)
    const id = service.currentId(chat.id)
    notice!({ t: 'notice', kind: 'remote-control', label: 'Remote Control failed', text: '' })
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(claude.sessions[0].closeCount, 0)
    notice!({ t: 'notice', kind: 'remote-control/ended_elsewhere', label: 'another connection took over this session', text: '' })
    await waitFor(() => claude.sessions[0].closeCount === 1)
    service.send(id, 'again')
    await waitFor(() => !!claude.sessions[1]?.sent.length)
    assert.equal(claude.opens[1].resumeId, claude.sessions[0].sessionId)
  } finally { await f.cleanup() }
})

test('a finished turn and an official rename tell the session list to drop its remembered list', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const { codex } = f.adapters
    const official = sessionService(f.db)
    const reasons: string[] = []
    let metadataReads = 0
    setSessionService(f.db, {
      ...official,
      findSession: async (_account, _cwd, id) => {
        metadataReads++
        return { id, title: '첫 대화 제목', lastModified: 1 }
      },
      invalidate: (_account, _cwd, sessionId, reason) => reasons.push(`${sessionId}:${reason}`)
    })
    let rename: ((title: string | null) => void) | undefined
    const open = codex.open.bind(codex)
    codex.open = async options => Object.assign(await open(options), { onTitle: (handler: typeof rename) => { rename = handler } })
    const chat = service.create(f.project.id, 'lead', 'codex')
    service.send(chat.id, 'first')
    await waitFor(() => !!codex.sessions[0]?.sent.length)
    codex.sessions[0].emit({ t: 'done', text: 'answer' })
    await waitFor(() => !service.snapshot(chat.id).active)
    const id = service.currentId(chat.id)
    assert.equal(metadataReads, 1)
    assert.ok(f.notifications.some(({ event }) => event.t === 'titleChanged' && event.title === '첫 대화 제목'))
    assert.deepEqual(reasons, [`${id}:turn done`])
    const before = f.notifications.length
    rename!('공식 이름')
    assert.deepEqual(reasons, [`${id}:turn done`, `${id}:official name updated`])
    assert.ok(f.notifications.slice(before).some(({ event }) => event.t === 'titleChanged' && event.title === '공식 이름'))
  } finally { await f.cleanup() }
})
