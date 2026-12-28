import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claudeActivity, claudeActivityResult } from '../src/main/adapters/types'
import { applyTranscriptEvent, type Message } from '../src/shared/ipc-types'
import { contentText, displayDiff, groupClaudeActivities, groupTitle, groupState, outputImages, shellBody, type ClaudeEntry } from '../src/renderer/src/claudeActivities'
import { initI18n } from '../src/shared/i18n'

test('Claude activity updates retain original input and mark official error results', () => {
  const id = 'read'
  const input = { file_path: 'notes.md', offset: 2, extra: { flag: true } }
  const activity = claudeActivity({ type: 'tool_use', id, name: 'Read', input })!
  const live = applyTranscriptEvent([], { t: 'activity', id, activity: { ...activity, status: 'inProgress' } }, null, 'claude', 1)
  const status = claudeActivityResult({ type: 'tool_result', tool_use_id: id, is_error: true })
  const failed = applyTranscriptEvent(live, { t: 'activity', id, activity: { name: 'Read', status } }, null, 'claude', 2)
  assert.deepEqual(failed[0].activity, { name: 'Read', input, status: 'failed' })
  assert.equal(claudeActivityResult({ type: 'tool_result', tool_use_id: id }), 'completed')
  assert.equal(claudeActivityResult({
    type: 'web_search_tool_result', tool_use_id: 'search', content: { type: 'web_search_tool_result_error' }
  }), 'failed')
})

import { claudeExpanded, toggleClaude } from '../src/renderer/src/chatActivities'
const entry = (id: string, name = 'Bash', status = 'completed', file_path?: string): ClaudeEntry =>
  ({ id, active: true, thinking: [], activity: { name, status, input: { file_path } } })

test('Claude groups consecutive kinds, merges only adjacent same-file rows and respects cards and text', () => {
  const tool = (id: string, name: string, file?: string) => ({ ...entry(id, name, 'completed', file), role: 'activity', provider: 'claude', text: '' } as unknown as Message)
  const reply = { role: 'lead', provider: 'claude', text: 'reply' } as Message
  const thought = { ...tool('t', 'thinking'), activity: { name: 'thinking', type: 'thinking' } }
  const rows = groupClaudeActivities([tool('1', 'Read', 'a'), tool('2', 'Read', 'a'), thought, tool('3', 'Bash'),
    tool('4', 'Read', 'a'), reply, tool('5', 'MultiEdit', 'a'), tool('6', 'Edit', 'a'), tool('7', 'ExitPlanMode'), tool('8', 'Agent')], 0)
  assert.deepEqual(rows.map(r => 'claudeRows' in r ? r.claudeRows.map(row => row.map(e => e.id)) : r.id), [[['1','2'],['3'],['4']], undefined, [['5','6']], '7', [['8']]])
  assert.ok('claudeRows' in rows[0] && rows[0].claudeRows[1][0].thinking[0] === thought)
})

test('Claude counts paths, calls, omitted actions, errors and pending approvals in both languages', async () => {
  const entries = ['a','b','a','c'].map((p,i) => entry(String(i), 'Read', 'completed', p))
    .concat(entry('4'), entry('5'), entry('6','Glob'), entry('7','Grep'), entry('8','WebSearch'), entry('9','WebSearch'))
  const errors = [entry('a','Bash','failed'), entry('b','Bash','blocked'), entry('c','Bash','interrupted'), entry('d','Bash','rejected')]
  assert.equal(groupTitle(entries), '읽음 파일 3개, 실행됨 명령 2개, 검색함 파일, 그 외 작업 3개')
  assert.match(groupTitle(errors), /1개 실패, 1개 차단됨, 2개 중지됨/)
  assert.equal(groupState(errors.slice(0,1)), 'failure')
  assert.equal(groupTitle([...errors, entry('e','Read','awaiting_approval'), entry('f','Bash','inProgress')]), '입력이 필요합니다')
  await initI18n('en')
  try {
    assert.equal(groupTitle(entries), 'Read 3 files, ran 2 commands, searched for files, and 3 more actions')
    assert.match(groupTitle(errors), /1 failed, 1 blocked, 2 stopped/)
  } finally { await initI18n('ko') }
})

test('shell output is preserved, only positive first-line error codes are parsed', () => {
  const output = 'x'.repeat(40000)
  const body = (command: string, text = 'Exit code 2\n'+output, status = 'failed') => shellBody({ name:'Bash', input:{command}, output:text, status })
  assert.equal(body('x'.repeat(300)).scroll, false)
  assert.equal(body('x'.repeat(301)).scroll, true)
  assert.equal(body('\n'.repeat(10)).scroll, true)
  assert.equal(body('').output, output)
  assert.equal(body('').code, 2)
  assert.equal(body('', 'Exit code 137\nx', 'interrupted').code, undefined)
  assert.equal(body('', 'Exit code 0').code, undefined)
  assert.equal(body('', 'x\nExit code 3').code, undefined)
  assert.equal(shellBody({ name:'Bash', status:'failed', shellFacts:{exitCode:7}, output:'Exit code 2\nerr' }).code, 7)
  assert.equal(shellBody({ name:'Bash', status:'failed', toolUseResult:{stdout:'',stderr:'err'}, output:'Exit code 2\nerr' }).code, undefined)
})

test('Claude expansion only retains 50 conversations', () => {
  for (let i=0; i<=50; i++) toggleClaude(String(i), 'row:x')
  assert.equal(claudeExpanded('0','row:x'), false)
  assert.equal(claudeExpanded('1','row:x'), true)
  assert.equal(claudeExpanded('1','group:x'), false)
})

test('input diff falls back to two complete sides beyond 1000 edits, never overrides a supplied patch', () => {
  const edit = (old_string: string, new_string: string) => ({ name:'Edit', input:{ file_path:'a', old_string, new_string } })
  assert.equal(displayDiff(edit('a\nb\nc','a\nx\nc')).diffs[0].text,' a\n-b\n+x\n c')
  const removed = 'a\n'.repeat(500)
  const added = 'b\n'.repeat(500)
  assert.equal(displayDiff(edit(removed,added)).diffs[0].format,'patch')
  assert.deepEqual(displayDiff(edit(removed,added+'c')).split,{before:removed, after:added+'c'})
  assert.equal(displayDiff({ ...edit(removed,added+'c'), diffs:[{path:'a',text:'+x',format:'patch'}] }).split,undefined)
})

test('collapsed tools defer long output and expanded commands, web and unknown results stay plain text', () => {
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  require.extensions['.css'] = () => undefined
  Object.assign(globalThis, { React, window: { api: {} } })
  const { ClaudeActivity } = require('../src/renderer/src/components/ClaudeActivity')
  const scope = 'render'
  const body = '<script>alert("x")</script>' + 'x'.repeat(40000)
  const command = 'echo ' + 'a'.repeat(301)
  const item = entry('cmd','Bash','failed')
  item.activity.input = { command }
  item.activity.output = 'Exit code 9\n' + body
  const render = (rows: ClaudeEntry[][]) => renderToStaticMarkup(React.createElement(ClaudeActivity, { scope, group:{claudeRows:rows} }))
  assert.doesNotMatch(render([[item]]), /claude-long|alert/)
  toggleClaude(scope,'row:cmd')
  const html = render([[item]])
  assert.ok(html.includes('claude-long') && html.includes(command))
  assert.ok(html.indexOf(command) < html.indexOf('종료 코드 9') && html.indexOf('종료 코드 9') < html.indexOf('&lt;script&gt;'))
  assert.ok(html.includes('x'.repeat(40000)))
  for (const name of ['WebFetch','mcp__custom__lookup','Unknown']) {
    const tool = entry(name,name)
    tool.activity.output = body
    toggleClaude(scope,'row:'+name)
    assert.match(render([[tool]]), /&lt;script&gt;/)
    assert.doesNotMatch(render([[tool]]), /<script>/)
  }
  const first = entry('edit','Edit','completed','a')
  const second = entry('edit2','Edit','completed','a')
  first.activity.diffs = [{ path:'a', format:'patch', text:'-before\n+middle' }]
  second.activity.diffs = [{ path:'a', format:'patch', text:'-middle\n+after' }]
  assert.match(render([[first,second]]), /\+2.*−2/)
  toggleClaude(scope,'row:edit')
  assert.match(render([[first,second]]), /before[\s\S]*middle[\s\S]*after/)
})

test('tool result images are shown as pictures, not as base64 text', () => {
  const image = (media_type: string) => ({ type: 'image', source: { type: 'base64', media_type, data: 'AAAA' } })
  const output = [{ type: 'text', text: 'screen' }, image('image/png'), image('image/tiff')]
  assert.deepEqual(outputImages(output), ['data:image/png;base64,AAAA'])
  assert.match(contentText(output), /^screen\n[^]*image\/tiff/)
  assert.equal(contentText([image('image/webp')]), '')
  assert.deepEqual(outputImages('text'), [])
})
