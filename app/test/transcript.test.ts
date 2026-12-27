import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mapClaudeMessages, parseCodexTurns } from '../src/main/transcript'
import { withLocalCommands } from '../src/main/transcript/local-command'
import { groupCompletedActivities } from '../src/renderer/src/chatActivities'
import type { Message } from '../src/shared/ipc-types'

const rec = (o: object) => ({ session_id: 's1', parent_tool_use_id: null, ...o })
const T = (s: number) => `2026-01-01T00:00:0${s}.000Z`

test('completed activity groups preserve replies, failures and live activity in order', () => {
  const message = (id: string, role: Message['role'], status?: string): Message => ({
    id, role, text: '', kind: null, accountId: null, provider: 'codex', createdAt: 1,
    ...(role === 'activity' ? { activity: { name: 'commandExecution', status } } : {})
  })
  const messages = [
    message('a', 'activity', 'completed'), message('b', 'activity', 'completed'),
    message('reply', 'lead'), message('failed', 'activity', 'failed'), message('c', 'activity', 'completed'),
    message('next', 'user'), message('live', 'activity', 'completed')
  ]
  assert.deepEqual(groupCompletedActivities(messages, 5), [
    messages.slice(0, 2), messages[2], messages[3], [messages[4]], messages[5], messages[6]
  ])
  assert.deepEqual(groupCompletedActivities(messages, messages.length).at(-1), [messages[6]])
})

test('claude: user, thinking, assistant text and tools in order, tool_result not user, child messages skipped', () => {
  const lines = [
    rec({ type: 'user', uuid: 'u1', timestamp: T(1), message: { role: 'user', content: 'hello' } }),
    rec({ type: 'assistant', uuid: 'a1', timestamp: T(2), message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'x', signature: '' }] } }),
    rec({ type: 'assistant', uuid: 'a2', timestamp: T(3), message: { role: 'assistant', content: [{ type: 'text', text: 'first' }] } }),
    rec({ type: 'assistant', uuid: 'a3', timestamp: T(4), message: { role: 'assistant', content: [
      { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'sample.txt' } },
      { type: 'mcp_tool_use', id: 't2', name: 'lookup', server_name: 'catalog', input: { query: 'manual' } },
    ] } }),
    rec({ type: 'user', uuid: 'r1', timestamp: T(5), message: { role: 'user', content: [
      { tool_use_id: 't1', type: 'tool_result', content: 'read result body', is_error: false },
      { tool_use_id: 't2', type: 'mcp_tool_result', content: 'lookup error body', is_error: true },
    ] } }),
    rec({ type: 'assistant', uuid: 's1', parent_agent_id: 'child', timestamp: T(5), message: { content: [{ type: 'text', text: 'side' }] } }),
    rec({ type: 'assistant', uuid: 'a4', timestamp: T(6), message: { role: 'assistant', content: [{ type: 'text', text: 'second' }] } }),
    rec({ type: 'user', uuid: 'u2', timestamp: T(7), message: { role: 'user', content: [{ type: 'text', text: 'pic' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }] } }),
  ]
  const records = withLocalCommands(lines, [{ ...lines[1], thinkingDurationMs: 8137 }])
  const m = mapClaudeMessages(records, 'acc')
  // VS Code renders the official thinking block before the text reply and restores its recorded duration by UUID.
  assert.deepEqual(m.map(x => [x.id, x.role, x.text]), [['u1', 'user', 'hello'], ['a1:thinking:0', 'activity', ''], ['a2', 'lead', 'first'], ['t1', 'activity', ''], ['t2', 'activity', ''], ['a4', 'lead', 'second'], ['u2', 'user', 'pic']])
  assert.deepEqual(m[1].activity, { name: 'thinking', type: 'thinking', thinking: 'x', status: 'completed', durationMs: 8137 })
  assert.equal(m[0].createdAt, Date.parse(T(1)))
  assert.equal(m[1].provider, 'claude'); assert.equal(m[1].accountId, 'acc')
  assert.deepEqual(m[3].activity, { name: 'Read', status: 'completed', input: { file_path: 'sample.txt' } })
  assert.deepEqual(m[4].activity, { name: 'lookup', server: 'catalog', status: 'failed', input: { query: 'manual' } })
  assert.doesNotMatch(JSON.stringify(m), /read result body|lookup error body/)
  assert.equal(m[6].attachments, undefined)
})

test('claude: hidden Han-ul inputs', () => {
  const handoff = '[HANDOFF - this is not a message from the user] You are now the LEAD ... Reply briefly that you are ready.\n\n<summary>\nS1\n</summary>'
  const worker = '[작업 결과] taskId=t1 제목=Parser 상태=done\nresult body\n\n[워커 질문] taskId=t2 제목=UI fix 상태=running\nwhich color?'
  const lines = [
    rec({ type: 'user', uuid: 'p', timestamp: T(1), message: { content: 'Another AI will take over as the lead of this conversation. Summarize the conversation so far for it: ...' } }),
    rec({ type: 'assistant', uuid: 'pa', timestamp: T(2), message: { content: [{ type: 'text', text: 'summary reply' }] } }),
    rec({ type: 'user', uuid: 'h', timestamp: T(3), message: { content: handoff } }),
    rec({ type: 'assistant', uuid: 'ha', timestamp: T(4), message: { content: [{ type: 'text', text: 'ready' }] } }),
    rec({ type: 'user', uuid: 'w', timestamp: T(5), message: { content: worker } }),
    rec({ type: 'assistant', uuid: 'wa', timestamp: T(6), message: { content: [{ type: 'text', text: 'noted' }] } }),
    rec({ type: 'user', uuid: 'n', timestamp: T(7), message: { content: 'Claude 사용량 90%, Codex 10% — 맡길 일은 Codex로\n\nreal question\n\n첨부:\n- C:\\p\\a.png\n- D:\\x\\dir\\ (폴더) (프로젝트 밖)' } }),
  ]
  const m = mapClaudeMessages(lines, 'acc')
  assert.deepEqual(m.map(x => [x.role, x.kind, x.text, x.taskTitle]), [
    ['system', 'lead_change', 'S1', undefined],
    ['worker', 'task_result', 'result body', 'Parser'],
    ['worker', 'task_question', 'which color?', 'UI fix'],
    ['lead', null, 'noted', undefined],
    ['user', null, 'real question', undefined],
  ])
  assert.deepEqual(m[4].attachments?.map(a => [a.name, a.kind, !!a.outside]), [['a.png', 'image', false], ['dir', 'folder', true]])
  assert.equal(new Set(m.map(x => x.id)).size, m.length)
})

test('codex: turns with user/agent items, localImage, hidden handoff', () => {
  const turns = [
    { id: 'T1', startedAt: 100, completedAt: 105, items: [
      { type: 'userMessage', id: 'i1', clientId: null, content: [{ type: 'text', text: 'hi', text_elements: [] }, { type: 'localImage', path: 'C:\\img\\s.png' }] },
      { type: 'reasoning', id: 'i2' },
      { type: 'agentMessage', id: 'i4', text: 'part1' },
      { type: 'commandExecution', id: 'i3', command: 'secret', aggregatedOutput: 'secret', status: 'completed' },
      { type: 'agentMessage', id: 'i5', text: 'part2' },
    ] },
    { id: 'T2', startedAt: 200, completedAt: 201, items: [
      { type: 'userMessage', id: 'j1', content: [{ type: 'text', text: '[HANDOFF - this is not a message from the user] x\n\n<summary>\nS\n</summary>', text_elements: [] }] },
      { type: 'agentMessage', id: 'j2', text: 'ready' },
    ] },
    null,
  ]
  const m = parseCodexTurns(turns, 'cx')
  assert.deepEqual(m.map(x => [x.id, x.role, x.kind, x.text, x.createdAt]), [
    ['i1', 'user', null, 'hi', 100000], ['i4', 'lead', null, 'part1', 105000], ['i3', 'activity', null, '', 105000], ['i5', 'lead', null, 'part2', 105000], ['j1', 'system', 'lead_change', 'S', 200000]])
  assert.deepEqual(m[2].activity, { name: 'commandExecution', type: 'commandExecution', status: 'completed' })
  assert.equal(m[3].elapsedMs, 5000)
  assert.deepEqual(m[0].attachments?.map(a => [a.path, a.kind]), [['C:\\img\\s.png', 'image']])
})

test('Claude official local command export restores stdout and stderr with stable reply IDs', async () => {
  const { withLocalCommands } = await import('../src/main/transcript/local-command')
  const user = rec({ type: 'user', uuid: 'u', message: { content: '/official' } })
  const output = { type: 'system', subtype: 'local_command', uuid: 'o', parentUuid: 'u', content: '<local-command-stdout> first <b>text</b>\n</local-command-stdout><local-command-stderr>error </local-command-stderr>' }
  const records = withLocalCommands([user], [output, { ...output, uuid: 'child', isSidechain: true }, { ...output, uuid: 'orphan', parentUuid: 'unknown' }])
  const messages = mapClaudeMessages(records, 'acc')
  assert.deepEqual(messages.map(m => [m.id, m.role, m.text]), [['u', 'user', '/official'], ['o', 'lead', ' first <b>text</b>\nerror ']])
  assert.ok(messages[1].sourceIds?.includes('o'))
  assert.ok(messages[1].sourceIds?.includes('u:local-command'))
  assert.equal(withLocalCommands(records, [output]).length, 2)
})

test('compact summary is not shown as user message', () => {
  const m = mapClaudeMessages([
    { type: 'user', uuid: 'u1', timestamp: '2026-12-08T00:00:00Z', message: { role: 'user', content: '진행해' } },
    { type: 'user', uuid: 's1', timestamp: '2026-12-08T00:01:00Z', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued... npm run build' } }
  ] as never, 'acc')
  assert.deepEqual(m.filter(x => x.role === 'user').map(x => x.text), ['진행해'])
})
