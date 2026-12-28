import { withLocalCommands } from '../src/main/transcript/local-command'
import './helpers/i18n'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import { noCodexFeatures } from '../src/main/adapters/codexFeatures'
import { handle } from '../src/main/sessions/claude-reader'
import { mapClaudeMessages, parseCodexTurns } from '../src/main/transcript'
import { applyTranscriptEvent, type AiEvent, type Message, type Provider } from '../src/shared/ipc-types'

class Child extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode = null
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    const message = JSON.parse(String(chunk))
    queueMicrotask(() => this.respond(message))
    done()
  } })
  constructor(private respond: (message: any) => void) { super() }
  send(message: unknown) { this.stdout.write(JSON.stringify(message) + '\n') }
  kill() { this.exitCode = 0; this.emit('exit', 0); this.stdout.end(); this.stderr.end(); return true }
  spawn = () => this as unknown as ChildProcessWithoutNullStreams
}

const cwd = process.cwd()
const options = (provider: Provider) => ({ acc: { id: 'test', name: 'test', provider, home: cwd }, cwd, role: 'lead' as const, instructions: '' })
const patch = [{ oldStart: 4, oldLines: 1, newStart: 4, newLines: 1, lines: ['-actual before', '+actual after'] }]
const expectedPatch = '@@ -4,1 +4,1 @@\n-actual before\n+actual after'
const tool = (id: string, name: string) => ({
  type: 'assistant', uuid: `call-${id}`,
  message: { content: [{ type: 'tool_use', id, name, input: { file_path: 'proposed.txt', old_string: 'proposal' } }] }
})
const result = (id: string, is_error = false) => ({
  type: 'user', uuid: `result-${id}`,
  message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content: 'result' }] }
})
const diffOf = (messages: Message[], id: string) => messages.find(message => message.id === id)?.activity?.diffs
const collect = async (events: AsyncIterable<AiEvent>, provider: Provider) => {
  let messages: Message[] = []
  const updates = []
  for await (const event of events) if (event.t === 'activity') {
    updates.push(event)
    messages = applyTranscriptEvent(messages, event, 'test', provider)
  }
  return { messages, updates }
}

test('Claude live result uses the successful top-level tool result instead of the edit proposal', async () => {
  const output = { filePath: 'actual.txt', structuredPatch: patch }
  const child = new Child(message => {
    if (message.type === 'control_request')
      child.send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } })
    if (message.type !== 'user') return
    for (const id of ['edit', 'failed', 'staged', 'child']) child.send(tool(id, 'Edit'))
    child.send({ ...result('edit'), tool_use_result: output })
    child.send({ ...result('failed', true), tool_use_result: output })
    child.send({ ...result('staged'), tool_use_result: { ...output, staged: true } })
    child.send({ ...result('child'), parent_tool_use_id: 'agent', tool_use_result: output })
    child.send({ type: 'result', result: 'ok' })
  })
  const session = await new ClaudeAdapter(child.spawn).open(options('claude'))
  try {
    const { messages, updates } = await collect(session.send('hi'), 'claude')
    for (const id of ['edit', 'failed']) {
      const record = result(id, id === 'failed')
      const history = mapClaudeMessages(withLocalCommands([tool(id, 'Edit'), record], [{ ...record, toolUseResult: output }]), 'test', cwd)
      assert.deepEqual(messages.find(m => m.id === id)?.activity, history[0].activity)
      assert.equal(history[0].activity?.output, 'result')
    }
    assert.equal(updates.find(event => event.id === 'edit')?.activity.status, 'inProgress')
    assert.equal(updates.find(event => event.id === 'edit')?.activity.diffs, undefined)
    assert.deepEqual(diffOf(messages, 'edit'), [{ path: 'actual.txt', text: expectedPatch, format: 'patch' }])
    for (const id of ['failed', 'staged', 'child']) assert.equal(diffOf(messages, id), undefined)
  } finally { await session.close() }
})

test('Claude official session export restores diff payloads by message UUID and tool ID', async () => {
  const fixtures = [
    ['edit', 'Edit', { filePath: 'edited.ts', structuredPatch: patch }],
    ['multi', 'MultiEdit', { filePath: 'multi.ts', structuredPatch: patch }],
    ['write', 'Write', { filePath: 'new.ts', type: 'create', structuredPatch: [], content: 'new file' }],
    ['notebook', 'NotebookEdit', { notebook_path: 'data.ipynb', edit_mode: 'replace', old_source: 'old cell', new_source: 'new cell' }],
    ['bash', 'Bash', { filePath: 'ignored.sh', structuredPatch: patch }],
    ['failed', 'Edit', { filePath: 'failed.ts', structuredPatch: patch }],
    ['side', 'Edit', { filePath: 'side.ts', structuredPatch: patch }],
    ['missing', 'Write', undefined]
  ] as const
  const messages = fixtures.flatMap(([id, name]) => [tool(id, name), result(id, id === 'failed')])
  const records = fixtures.map(([id, , payload]) => ({ ...result(id), toolUseResult: payload, ...(id === 'side' ? { isSidechain: true } : {}) })).reverse()
  const calls: string[] = []
  const sdk = {
    getSessionMessages: async () => { calls.push('messages'); return messages },
    importSessionToStore: async (_id: string, store: { append: (key: object, batch: unknown[]) => Promise<void> }) => {
      calls.push('export')
      await store.append({}, records)
    }
  }
  const read = await new Promise<{ data?: unknown; error?: string }>(resolve => {
    void handle({ action: 'read', sessionId: 's', cwd }, resolve, async () => sdk as any)
  })
  assert.equal(read.error, undefined)
  assert.deepEqual(calls, ['messages', 'export'])
  const reopened = mapClaudeMessages(read.data as unknown[], 'test', cwd)
  assert.deepEqual(diffOf(reopened, 'edit'), [{ path: 'edited.ts', text: expectedPatch, format: 'patch' }])
  assert.deepEqual(diffOf(reopened, 'multi'), [{ path: 'multi.ts', text: expectedPatch, format: 'patch' }])
  assert.deepEqual(diffOf(reopened, 'write'), [{ path: 'new.ts', text: 'new file', format: 'added' }])
  assert.deepEqual(diffOf(reopened, 'notebook'), [{ path: 'data.ipynb', text: '-old cell\n+new cell', format: 'patch' }])
  for (const id of ['bash', 'failed', 'side', 'missing']) assert.equal(diffOf(reopened, id), undefined)
})

test('Codex live fileChange updates use the item ID and match reopened app-server history', async () => {
  const changes = [
    { path: 'src/한 글.ts', kind: { type: 'update' }, diff: expectedPatch },
    { path: 'created.ts', kind: { type: 'add' }, diff: 'new\n' },
    { path: 'deleted.ts', kind: { type: 'delete' }, diff: 'old\n' }
  ]
  const started = { id: 'edit', type: 'fileChange', status: 'inProgress', changes: [changes[0]] }
  const completed = { ...started, status: 'completed', changes }
  const failed = { ...started, id: 'failed', status: 'failed' }
  const shell = { ...completed, id: 'shell', type: 'commandExecution' }
  const child = new Child(message => {
    if (message.id === undefined) return
    const end = message.method === 'turn/start'
    child.send({ id: message.id, result: end ? { turn: { id: 'turn' } } : message.method === 'thread/start' ? { thread: { id: 'thread' } } : {} })
    if (!end) return
    const send = (method: string, params: Record<string, unknown>) =>
      child.send({ method, params: { threadId: 'thread', turnId: 'turn', ...params } })
    send('turn/started', { turn: { id: 'turn' } })
    send('item/started', { item: started })
    send('item/fileChange/patchUpdated', { itemId: 'edit', changes })
    send('item/completed', { item: completed })
    send('item/started', { item: { ...started, id: 'failed' } })
    send('item/completed', { item: failed })
    send('item/completed', { item: shell })
    send('turn/completed', { turn: { id: 'turn', status: 'completed' } })
  })
  const session = await new CodexAdapter(child.spawn, undefined, undefined, undefined, async () => noCodexFeatures()).open(options('codex'))
  try {
    const { messages, updates } = await collect(session.send('hi'), 'codex')
    assert.deepEqual(updates.filter(event => event.id === 'edit').map(event => event.activity.diffs?.length), [1, 3, 3])
    assert.deepEqual(diffOf(messages, 'edit'), changes.map(({ path, diff }, i) => ({ path, text: diff, format: ['patch', 'added', 'deleted'][i] })))
    const reopened = parseCodexTurns([{ id: 'turn', items: [completed, failed, shell] }], 'test', cwd)
    assert.deepEqual(reopened.map(item => item.activity), messages.map(item => item.activity))
    assert.deepEqual(diffOf(reopened, 'failed'), [])
    assert.equal(diffOf(reopened, 'shell'), undefined)
  } finally { await session.close() }
})
