import './helpers/i18n'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import { extendSubagentFrames, watchSubagentTranscript } from '../src/main/transcript/subagent'
import { mergeTranscript, type Message } from '../src/shared/ipc-types'
import { parseCodexTurns } from '../src/main/transcript'

test('Codex history keeps child IDs and current states and filters extension control items', () => {
  const messages = parseCodexTurns([{ status: 'inProgress', items: [
    { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['child-a', 'child-b'], agentsStates: { 'child-a': { status: 'running' } } },
    { id: 'wait', type: 'collabAgentToolCall', tool: 'wait', agentsStates: { 'child-a': { status: 'completed' }, 'child-b': { status: 'running' } } },
    { id: 'sleep', type: 'sleep' },
    { id: 'review-start', type: 'enteredReviewMode' },
    { id: 'review-end', type: 'exitedReviewMode' },
    { id: 'internal', type: 'functionCallOutput', namespace: 'codex_app', name: 'other', output: 'hidden' },
    { id: 'automation', type: 'functionCallOutput', namespace: 'codex_app', name: 'automation_update', output: 'Automation: Example\nAutomation ID: example' },
    { id: 'compact', type: 'contextCompaction' },
    { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: 'Review the attachment' }, { type: 'localImage', path: '/tmp/image.png' }] }
  ] }], 'account')
  assert.deepEqual(messages.map(message => message.id), ['spawn', 'wait', 'automation', 'compact', 'prompt'])
  assert.deepEqual(messages[0].activity?.agentThreadIds, ['child-a', 'child-b'])
  assert.deepEqual(messages[0].activity?.agentStates, { 'child-a': 'completed', 'child-b': 'started' })
  assert.equal(messages[4].attachments?.[0]?.kind, 'image')
})

test('a saved tool row keeps the live official task ID and running status until its result is recorded', () => {
  const saved: Message = {
    id: 'toolu_agent', sessionId: 'session', accountId: 'account', provider: 'claude',
    kind: null, role: 'activity', createdAt: 0, text: '', activity: { name: 'Agent' }
  }
  const live: Message = { ...saved, activity: { name: 'Agent', taskId: 'agent', status: 'running' } }
  assert.deepEqual(mergeTranscript([saved], [live]), [live])
  const completed = { ...saved, activity: { name: 'Agent', taskId: 'agent', status: 'completed' } }
  assert.deepEqual(mergeTranscript([completed], [live]), [completed])
  assert.deepEqual(mergeTranscript([saved], [{ ...live, sessionId: 'other' }]), [saved])
})

test('SDK cursor verifies the last UUID and replaces the frames if the history changed', async () => {
  const frame = (uuid: string): SessionMessage => ({
    uuid, session_id: '', type: 'user', message: {}, parent_tool_use_id: null, parent_agent_id: null
  })
  const old = [frame('a'), frame('b')]
  assert.equal(await extendSubagentFrames(old, async offset => old.slice(offset)), old)
  const extended = [...old, frame('c')]
  assert.deepEqual(await extendSubagentFrames(old, async offset => extended.slice(offset)), extended)
  const replaced = [frame('d'), frame('e')]
  const offsets: number[] = []
  assert.deepEqual(await extendSubagentFrames(old, async offset => {
    offsets.push(offset)
    return replaced.slice(offset)
  }), replaced)
  assert.deepEqual(offsets, [1, 0])
})

test('the SDK returns tool calls and results as a running subagent transcript is created and appended', { timeout: 20_000 }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'hanul-agent-'))
  const cwd = await realpath(home)
  const sessionId = randomUUID()
  const agentId = 'a123456789'
  const project = path.join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  const subagents = path.join(project, sessionId, 'subagents')
  const file = path.join(subagents, `agent-${agentId}.jsonl`)
  const line = (record: unknown) => JSON.stringify(record) + '\n'
  const base = { sessionId, cwd, timestamp: new Date().toISOString() }
  await mkdir(project, { recursive: true })
  await writeFile(path.join(project, `${sessionId}.jsonl`), line({
    ...base, type: 'user', uuid: randomUUID(), parentUuid: null, message: { role: 'user', content: 'Work' }
  }))
  const account = { id: 'claude', provider: 'claude', name: 'Claude', home } as const
  assert.throws(() => watchSubagentTranscript(account, cwd, sessionId, '../other', false, () => {}), /ID/)
  type Update = Parameters<Parameters<typeof watchSubagentTranscript>[5]>[0]
  let resolveUpdate: (value: Update) => void
  const next = () => new Promise<Update>(resolve => { resolveUpdate = resolve })
  const initial = next()
  const close = watchSubagentTranscript(account, cwd, sessionId, agentId, true, update => resolveUpdate(update))
  t.after(async () => { close(); await rm(home, { recursive: true, force: true }) })
  assert.deepEqual(await initial, { messages: [] })

  const call = next()
  await mkdir(subagents, { recursive: true })
  const toolId = 'toolu_agent'
  const assistant = randomUUID()
  await writeFile(file, line({
    ...base, type: 'assistant', uuid: assistant, parentUuid: null, isSidechain: true, agentId,
    message: { role: 'assistant', id: 'msg_agent', content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command: 'echo ok' } }] }
  }))
  const called = await call
  assert.ok('messages' in called, JSON.stringify(called))
  assert.equal(called.messages[0]?.id, toolId)
  const result = next()
  await appendFile(file, line({
    ...base, type: 'user', uuid: randomUUID(), parentUuid: assistant, isSidechain: true, agentId, toolUseResult: { stdout: 'ok', stderr: '' },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: 'ok' }] }
  }))
  const completed = await result
  assert.ok('messages' in completed, JSON.stringify(completed))
  assert.deepEqual(completed.messages[0]?.activity, { name: 'Bash', input: { command: 'echo ok' }, output: 'ok', toolUseResult: { stdout: 'ok', stderr: '' }, status: 'completed' })

  close()
  const reopened = next()
  const closeHistory = watchSubagentTranscript(account, cwd, sessionId, agentId, false, update => resolveUpdate(update))
  t.after(closeHistory)
  assert.deepEqual(await reopened, completed)
})
