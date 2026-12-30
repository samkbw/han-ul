import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { CodexAdapter } from '../src/main/adapters/codex'
import { noCodexFeatures } from '../src/main/adapters/codexFeatures'
import { claudeCommands } from '../src/main/commands'
import { Commands } from '../src/main/commands/service'
import { codexClientCommands, codexSlash } from '../src/main/commands/codexSlash'
import { fixture, waitFor } from './fakes'
import { initI18n } from '../src/shared/i18n'
import type { ActiveInputSession } from '../src/shared/ipc-types'

class Child extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null; signalCode = null
  sent: any[] = []
  constructor(private respond: (m: any, c: Child) => void) { super() }
  stdin = new Writable({ write: (chunk, _encoding, done) => { const m = JSON.parse(String(chunk)); this.sent.push(m); queueMicrotask(() => this.respond(m, this)); done() } })
  message(m: unknown) { this.stdout.write(JSON.stringify(m) + '\n') }
  reply(m: any, result: any = {}) { this.message({ id: m.id, result }) }
  kill() { this.exitCode = 0; this.emit('exit', 0); this.stdout.end(); this.stderr.end(); return true }
}
const acc = { id: 'slash-test', provider: 'codex' as const, name: 'Codex', home: process.env.TEMP! }
const collect = async (stream: AsyncIterable<any>) => { const out = []; for await (const e of stream) out.push(e); return out }
function harness(override?: (m: any, c: Child) => boolean, features = noCodexFeatures()) {
  const children: Child[] = []
  const adapter = new CodexAdapter(() => {
    const c = new Child((m, c) => {
      if (m.id === undefined || !m.method || override?.(m, c)) return
      if (m.method === 'thread/start') c.reply(m, { thread: { id: 'original' }, approvalPolicy: 'never' })
      else if (m.method === 'skills/list') c.reply(m, { data: [{ skills: [{ name: 'skill', enabled: true }] }] })
      else if (m.method === 'config/read') c.reply(m, { config: { mcp_servers: { disabled: { enabled: false } } } })
      else if (m.method === 'thread/fork') {
        c.message({ method: 'thread/started', params: { thread: { id: 'forked', source: 'vscode' } } })
        c.reply(m, { thread: { id: 'forked' } })
      } else if (m.method === 'mcpServerStatus/list') c.reply(m, m.params.cursor ? { data: [{ name: 'second', tools: {}, authStatus: 'notLoggedIn', toolsError: 'discovery failed' }] } : { data: [{ name: 'server', tools: { search: {} }, authStatus: 'oAuth' }], nextCursor: 'next' })
      else if (['review/start', 'thread/compact/start', 'turn/start'].includes(m.method)) {
        c.reply(m, { reviewThreadId: 'original', turn: { id: 'turn' } })
        c.message({ method: 'item/agentMessage/delta', params: { threadId: 'original', itemId: 'reply', delta: 'result' } })
        if (m.method === 'thread/compact/start') c.message({ method: 'item/completed', params: { threadId: 'original', item: { id: 'compaction', type: 'contextCompaction' } } })
        c.message({ method: 'turn/completed', params: { threadId: 'original', turn: {} } })
      } else c.reply(m)
    })
    children.push(c)
    return c as unknown as ChildProcessWithoutNullStreams
  }, undefined, undefined, undefined, async () => features)
  return { adapter, children, open: (role: 'lead' | 'worker' = 'lead') => adapter.open({ acc, cwd: process.env.TEMP!, role, instructions: '' }) }
}

test('Codex 목록은 클라이언트 명령 네 개와 공식 스킬을 포함한다', async () => {
  const h = harness()
  assert.deepEqual((await h.adapter.listCommands(acc, process.env.TEMP!)).map(c => c.name), ['review', 'compact', 'mcp', 'fork', 'skill'])
})

test('review 기본과 여러 줄 지침을 공식 target으로 보내며 기존 스트림을 사용한다', async () => {
  const h = harness(), session = await h.open()
  try {
    for (const [prompt, target] of [['/review', { type: 'uncommittedChanges' }], ['/review security\nand regressions', { type: 'custom', instructions: 'security\nand regressions' }]] as const) {
      const events = await collect(session.send(prompt))
      assert.ok(events.some(e => e.t === 'text' && e.delta === 'result'))
      assert.equal(events.at(-1).t, 'done')
      assert.deepEqual(h.children[0].sent.filter(m => m.method === 'review/start').at(-1).params, { threadId: 'original', target })
    }
    assert.equal(h.children[0].sent.some(m => m.method === 'turn/start'), false)
  } finally { await session.close() }
})

test('compact는 공식 압축을 실행하고 압축 알림과 턴 종료를 전달한다', async () => {
  const h = harness(), session = await h.open(); let changed = 0
  session.onHistoryChanged!(() => changed++)
  try {
    const events = await collect(session.send('/compact'))
    assert.deepEqual(h.children[0].sent.find(m => m.method === 'thread/compact/start').params, { threadId: 'original' })
    assert.ok(events.some(e => e.t === 'notice' && e.kind === 'thread/compacted'))
    assert.equal(changed, 1); assert.equal(events.at(-1).t, 'done')
  } finally { await session.close() }
})

test('mcp는 패널을 열고 모델 턴이나 인라인 상태를 요청하지 않는다', async () => {
  const h = harness(), session = await h.open()
  try {
    const events = await collect(session.send('/mcp'))
    assert.equal(events[0].kind, 'mcp/open')
    assert.equal(h.children[0].sent.some(m => ['mcpServerStatus/list', 'turn/start'].includes(m.method)), false)
    assert.equal(events.at(-1).t, 'done')
  } finally { await session.close() }
})

test('fork는 새 스레드를 반환하고 원래 세션을 유지한다', async () => {
  const h = harness(), session = await h.open()
  try {
    const events = await collect(session.send('/fork'))
    assert.equal(JSON.parse(events.find(e => e.kind === 'thread/fork').detail).id, 'forked')
    h.children[0].message({ method: 'thread/started', params: { thread: { id: 'forked', source: 'vscode' } } })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(session.sessionId, 'original')
    assert.deepEqual(h.children[0].sent.find(m => m.method === 'thread/fork').params, { threadId: 'original' })
  } finally { await session.close() }
})

test('인수를 지원하지 않는 명령은 모델에 보내지 않고 일반 오류로 알린다', async () => {
  const h = harness(), session = await h.open()
  try {
    for (const name of ['compact', 'mcp', 'fork']) assert.equal((await collect(session.send(`/${name} extra`))).at(-1).t, 'error')
    assert.equal(h.children[0].sent.some(m => ['turn/start', 'thread/fork', 'thread/compact/start', 'mcpServerStatus/list'].includes(m.method)), false)
  } finally { await session.close() }
})

test('설치된 Codex의 공식 목록에 없는 명령은 요청하지 않고 쓸 수 없다고 알린다', async () => {
  const h = harness(undefined, { ...noCodexFeatures(), shapes: { methods: ['thread/fork'] } }), session = await h.open()
  try {
    assert.equal((await collect(session.send('/review'))).some(e => e.t === 'notice' && e.kind === 'command/unavailable'), true)
    assert.equal(h.children[0].sent.some(m => m.method === 'review/start'), false)
  } finally { await session.close() }
})

test('요청 오류를 표시하고 캐시된 명령을 유지한다', async () => {
  const h = harness((m, c) => {
    if (m.method !== 'review/start') return false
    c.message({ id: m.id, error: { code: -32601, message: 'Method not found' } }); return true
  })
  const session = await h.open()
  try {
    const list = await h.adapter.listCommands(acc, process.env.TEMP!)
    const commands = new Commands({ prepare: () => ({ get: () => acc }) } as any, { codex: h.adapter, claude: {} } as any)
    commands.cache.put(acc.id, process.env.TEMP!, list)
    assert.match((await collect(session.send('/review'))).find(e => e.t === 'error')?.message ?? '', /Method not found/)
    assert.equal((await commands.list('codex', process.env.TEMP!)).some(c => c.name === 'review'), true)
    await collect(session.send('/review'))
    assert.equal(h.children[0].sent.filter(m => m.method === 'review/start').length, 2)
  } finally { await session.close() }
})

test('일반 실패는 오류를 표시하고 명령을 숨기지 않는다', async () => {
  const h = harness((m, c) => { if (m.method !== 'thread/fork') return false; c.message({ id: m.id, error: { code: -32600, message: 'no rollout found' } }); return true })
  const session = await h.open()
  try {
    const stream = session.send('/fork')[Symbol.asyncIterator]()
    assert.equal((await stream.next()).value.t, 'error')
    await stream.return?.()
    assert.ok((await h.adapter.listCommands(acc, process.env.TEMP!)).some(c => c.name === 'fork'))
    assert.equal((await collect(session.send('/mcp'))).at(-1).t, 'done')
  }
  finally { await session.close() }
})

test('답변 중 슬래시 명령을 turn/steer의 일반 글로 보내지 않는다', async () => {
  const h = harness((m, c) => { if (m.method !== 'turn/start') return false; c.reply(m, { turn: { id: 'turn' } }); return true })
  const session = await h.open()
  try {
    const pending = collect(session.send('hello'))
    await session.waitForTurnStart!()
    for (const command of ['review', 'compact', 'mcp', 'fork']) await assert.rejects((session as typeof session & ActiveInputSession).enqueue(`/${command}`), /답변이 끝난 뒤/)
    assert.equal(h.children[0].sent.some(m => m.method === 'turn/steer'), false)
    h.children[0].message({ method: 'turn/completed', params: { threadId: 'original', turn: {} } })
    await pending
  } finally { await session.close() }
})

test('Claude 공식 명령 매핑은 그대로이며 일반 문장은 가로채지 않는다', async () => {
  assert.deepEqual(claudeCommands({ commands: [{ name: 'review', description: 'Claude review' }] }), [{ name: 'review', source: 'claude-command', description: 'Claude review', argumentHint: undefined, insert: '/review ' }])
  assert.equal(codexSlash('please /review'), undefined)
  assert.equal(codexSlash('/reviewing'), undefined)
  const h = harness(), session = await h.open()
  try { await collect(session.send('please /review')); assert.ok(h.children[0].sent.some(m => m.method === 'turn/start')) }
  finally { await session.close() }
})

test('분기 결과는 새 대화로 등록하고 원본을 보존하며 MCP 결과는 대화에 남는다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const original = service.create(f.project.id, '원본', 'codex')
    service.send(original.id, '/fork')
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const session = f.adapters.codex.sessions[0]
    session.emit({ t: 'notice', kind: 'thread/fork', label: '대화 분기', text: '', detail: JSON.stringify({ id: 'fork-thread', name: '분기' }) })
    session.emit({ t: 'done', text: '' })
    await waitFor(() => !service.snapshot(original.id).active)
    assert.equal(service.snapshot('fork-thread').account?.provider, 'codex')
    assert.equal(service.snapshot(original.id).account?.provider, 'codex')
    const opened = f.notifications.find(e => e.event.t === 'notice' && e.event.kind === 'thread/fork')!
    assert.equal(JSON.parse((opened.event as { detail: string }).detail).id, 'fork-thread')
    service.send(original.id, '/mcp')
    await waitFor(() => session.sent.length === 2)
    session.emit({ t: 'notice', kind: 'mcp/status', label: 'MCP', text: 'server: 활성 · 도구 1개' })
    session.emit({ t: 'done', text: '' })
    await waitFor(() => !service.snapshot(original.id).active)
    assert.ok(service.snapshot(original.id).messages.some(m => m.text === 'server: 활성 · 도구 1개'))
  } finally { await f.cleanup() }
})

test('한울이 붙인 Codex 명령 설명은 정해진 언어로 읽는다', async () => {
  const read = () => structuredClone(codexClientCommands).map(item => [item.name, item.title, item.description, item.argumentHint])
  assert.deepEqual(read(), [
    ['review', '코드 검토', '서브에이전트로 변경 사항 검토', '[검토 지침]'], ['compact', '압축', '이 대화의 컨텍스트 압축', undefined],
    ['mcp', 'MCP', 'MCP 서버 관리', undefined], ['fork', '대화 분기', '현재 작업 공간에서 이 대화 분기', undefined]
  ])
  await initI18n('en')
  try { assert.ok(read().flat().every(text => !text || !/[가-힣]/.test(text))) } finally { await initI18n('ko') }
})

test('Codex command list follows installed methods including MCP', async () => {
  const h = harness(undefined, { ...noCodexFeatures(), shapes: { methods: ['thread/fork'] } })
  const list = await h.adapter.listCommands(acc, process.env.TEMP!)
  assert.deepEqual(list.filter(c => c.source === 'codex-command').map(c => c.name), ['fork'])
})
