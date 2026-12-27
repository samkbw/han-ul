import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claudeActivity, claudeActivityResult } from '../src/main/adapters/types'
import { groupCompletedActivities } from '../src/renderer/src/chatActivities'
import { claudeExplorationCount, claudeToolLabel } from '../src/renderer/src/claudeToolDisplay'
import { applyTranscriptEvent, type Message } from '../src/shared/ipc-types'

test('Claude tool headers use the displayed fields from the extension', () => {
  const cases: [string, unknown, string][] = [
    ['Read', { file_path: 'src/main.ts' }, 'Read src/main.ts'],
    ['Edit', { file_path: 'main.ts', new_string: 'hidden' }, 'Edit main.ts'],
    ['Write', { file_path: 'notes.md', content: 'hidden' }, 'Write notes.md'],
    ['Grep', { pattern: 'TODO', path: 'src', glob: '*.ts', type: 'ts' }, 'Grep "TODO" (in src, glob: *.ts, type: ts)'],
    ['Glob', { pattern: '**/*.md' }, 'Glob pattern: "**/*.md"'],
    ['Search', { pattern: 'Claude' }, 'Search pattern: "Claude"'],
    ['Bash', { description: 'Check status', command: 'git status' }, 'Bash Check status'],
    ['Bash', { command: 'pwd && git status && rg TODO src | head -n 5 && npm test' }, 'Bash Check for changes, search for TODO in src, and 1 more'],
    ['Bash', { command: 'cat .env' }, 'Bash'],
    ['Agent', { description: 'Review changes', prompt: 'hidden' }, 'Agent: Review changes'],
    ['WebFetch', { url: 'https://example.com' }, 'Web Fetch https://example.com'],
    ['WebSearch', { query: 'Release notes' }, 'Web Search Release notes'],
    ['Skill', { skill: '/review' }, 'review skill'],
    ['ReadCoalesced', { fileReads: [{ file_path: 'a.ts' }, { file_path: 'b.ts' }] }, 'Read a.ts, b.ts'],
    ['mcp__notes__get', { query: 'hidden' }, 'mcp__notes__get'],
    ['Other', { file_path: 'hidden', description: 'hidden' }, 'Other'],
    ['Read', null, 'Read']
  ]
  for (const [name, input, expected] of cases) assert.equal(claudeToolLabel({ name, input }), expected)
})

function tool(id: string, name: string, status = 'completed'): Message {
  return { id, role: 'activity', kind: null, text: '', accountId: null, provider: 'claude', createdAt: 0, activity: { name, status } }
}

test('Claude folds runs of two or more lookups across live and completed rows', () => {
  const first = tool('1', 'Read')
  const second = tool('2', 'mcp__files__GET', 'inProgress')
  const error = tool('3', 'Grep', 'failed')
  const single = tool('4', 'Search')
  const edit = tool('5', 'Edit')
  const glob = tool('6', 'Glob')
  const reply: Message = { ...tool('7', 'Unknown'), role: 'lead', activity: undefined, text: 'Reply' }
  const last = tool('8', 'mcp__browser__fetch')
  const rows = [first, second, error, single, edit, glob, reply, last]
  assert.deepEqual(groupCompletedActivities(rows, 0), [
    { messages: [first, second], explored: 2, running: true }, error, single, edit, glob, reply, last
  ])
  assert.deepEqual(groupCompletedActivities(rows, rows.length)[0], {
    messages: [first, second], explored: 2, running: false
  })
  assert.equal(claudeExplorationCount({ name: 'mcp__desk__delete' }), 0)
  assert.equal(claudeExplorationCount({ name: 'SomeReadTool' }), 0)
  assert.equal(claudeExplorationCount({ name: 'TodoWrite' }), 0)
  assert.equal(claudeExplorationCount({ name: 'ReadCoalesced', input: { fileReads: [{}, {}] } }), 2)
})

test('Claude activity updates retain original input and mark official error results', () => {
  const id = 'read'
  const input = { file_path: 'notes.md', offset: 2, extra: { flag: true } }
  const activity = claudeActivity({ type: 'tool_use', id, name: 'Read', input })!
  const live = applyTranscriptEvent([], { t: 'activity', id, activity: { ...activity, status: 'inProgress' } }, null, 'claude', 1)
  const status = claudeActivityResult({ type: 'tool_result', tool_use_id: id, is_error: true })
  const failed = applyTranscriptEvent(live, { t: 'activity', id, activity: { name: 'Read', status } }, null, 'claude', 2)
  assert.deepEqual(failed[0].activity, { name: 'Read', input, status: 'failed' })
  assert.equal(claudeExplorationCount(failed[0].activity!), 0)
  assert.equal(claudeActivityResult({ type: 'tool_result', tool_use_id: id }), 'completed')
  assert.equal(claudeActivityResult({
    type: 'web_search_tool_result', tool_use_id: 'search', content: { type: 'web_search_tool_result_error' }
  }), 'failed')
})
