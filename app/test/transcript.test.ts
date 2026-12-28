import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mapClaudeMessages, parseCodexTurns } from '../src/main/transcript'
import { withLocalCommands } from '../src/main/transcript/local-command'
import {
  codexEntries, codexRows, codexTurns, commandLabel, commandParts, commandResult, commandTitle, entryTitle, groupSummary, groupTitle, thinkingDelay,
  repeatedCommands, singleEntry, turnTitle, webSearchDetail
} from '../src/renderer/src/codexActivities'
import { appendCommandOutput, applyTranscriptEvent, type Message, type TranscriptEvent } from '../src/shared/ipc-types'
import { codexActivityWithDiffs } from '../src/main/progress/activityDiffs'

const rec = (o: object) => ({ session_id: 's1', parent_tool_use_id: null, ...o })
const T = (s: number) => `2026-01-01T00:00:0${s}.000Z`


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
  assert.deepEqual(m[3].activity, { name: 'Read', status: 'completed', output: 'read result body', input: { file_path: 'sample.txt' } })
  assert.deepEqual(m[4].activity, { name: 'lookup', server: 'catalog', status: 'failed', output: 'lookup error body', input: { query: 'manual' } })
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
      { type: 'commandExecution', id: 'i3', command: 'npm test', aggregatedOutput: 'passed', status: 'completed' },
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
  assert.deepEqual(m[2].activity, { name: 'commandExecution', type: 'commandExecution', status: 'completed', command: 'npm test', output: 'passed' })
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

// Codex 작업 표시: 공식 데스크톱 앱 규칙(docs/specs/codex-display.md)
const user = (id: string) => ({ type: 'userMessage', id, content: [{ type: 'text', text: id }] })
const say = (id: string, phase?: string) => ({ type: 'agentMessage', id, text: `글 ${id}`, ...(phase ? { phase } : {}) })
const run = (id: string, over: object = {}) => ({ type: 'commandExecution', id, command: `cmd ${id}`, cwd: 'C:/work', status: 'completed', exitCode: 0,
  commandActions: [{ type: 'unknown', command: `cmd ${id}` }], ...over })
const edit = (id: string, paths: string[], over: object = {}) => ({ type: 'fileChange', id, status: 'completed',
  changes: paths.map(path => ({ path, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-a\n+b' })), ...over })
const codexTurn = (items: object[], status = 'completed') => ({ id: 'turn', status, startedAt: 1, ...(status === 'inProgress' ? {} : { completedAt: 62, durationMs: 61_000 }), items })
const history = (...turns: object[]) => parseCodexTurns(turns, 'account')
const layout = (messages: Message[], { active = false, open = false } = {}) => codexRows(messages, codexTurns(messages, active), () => open)
  .map(row => 'claudeRows' in row ? 'claudeRows' : row.kind === 'message' ? row.message.id : row.kind === 'group' ? row.entries.map(entry => entry.id) : row.kind)
const entriesOf = (items: object[], status?: string) => {
  const messages = history(codexTurn(items, status))
  const turns = codexTurns(messages, false)
  return messages.flatMap(message => codexEntries(message, turns.get(message.id)))
}

test('Codex groups consecutive tools and keeps failed commands inside', () => {
  const items = [user('u'), run('a'), run('b', { status: 'failed', exitCode: 1 }), edit('c', ['x.ts']), say('mid', 'commentary'), run('d'),
    { type: 'webSearch', id: 'empty', query: '' }, { type: 'webSearch', id: 'web', query: 'docs' },
    { type: 'mcpToolCall', id: 'app', server: 's', tool: 't', status: 'completed', mcpAppResourceUri: 'ui://x' }, run('e'),
    { type: 'imageView', id: 'img1', path: 'C:/1.png' }, run('f'), { type: 'imageView', id: 'img2', path: 'C:/2.png' }, { type: 'futureTool', id: 'new', note: 'raw' }, run('g'), say('end', 'final_answer')]
  assert.deepEqual(layout(history(codexTurn(items)), { open: true }),
    ['u', 'turn', ['a', 'b', 'c'], 'mid', ['d', 'web'], 'app', ['e', 'f'], 'images', 'new', ['g'], 'end'])
  assert.deepEqual(history(codexTurn(items)).find(message => message.id === 'new')?.activity, { type: 'futureTool', name: 'futureTool', input: { note: 'raw' } })
})

test('Codex folds finished turns and leaves the last reply outside', () => {
  const items = [user('u'), say('A', 'commentary'), run('a'), say('B', 'commentary'), run('b', { status: 'failed', exitCode: 2 }), say('end', 'final_answer')]
  assert.deepEqual(layout(history(codexTurn(items))), ['u', 'turn', 'end'])
  assert.deepEqual(layout(history(codexTurn(items, 'failed'))), ['u', 'turn', 'end'])
  assert.deepEqual(layout(history(codexTurn(items, 'interrupted'))), ['u', 'A', ['a'], 'B', ['b'], 'elapsed', 'end'])
  assert.deepEqual(layout(history(codexTurn([user('u'), run('a'), run('b', { status: 'inProgress' })], 'interrupted'))), ['u', 'elapsed', ['a', 'b']])
  // 최종 답변이 없으면 첫 중간 답변이 남는다
  assert.deepEqual(layout(history(codexTurn(items.slice(0, 5)))), ['u', 'turn', 'A'])
  // 접을 작업이 없으면 제목 대신 걸린 시간만
  assert.deepEqual(layout(history(codexTurn([user('u'), say('end', 'final_answer')]))), ['u', 'elapsed', 'end'])
  // 진행 중에는 접지 않고, 마지막 답변을 쓰기 시작하면 접는다
  const live = history(codexTurn(items.slice(0, 5), 'inProgress'))
  assert.deepEqual(layout(live, { active: true }), ['u', 'A', ['a'], 'B', ['b']])
  assert.deepEqual(layout(history(codexTurn(items, 'inProgress')), { active: true }), ['u', 'turn', 'end'])
  // 앞 턴은 뒤 턴이 진행 중이어도 접힌 채로 있다
  assert.deepEqual(layout(history(codexTurn(items), { ...codexTurn([user('u2'), run('z', { status: 'inProgress' })], 'inProgress'), id: 'turn-2' }), { active: true }),
    ['u', 'turn', 'end', 'u2', ['z']])
  const messages = history(codexTurn(items))
  const turn = codexTurns(messages, false).get('end')!
  assert.equal(turnTitle(turn, 0), '1분 1초 작업함')
  assert.equal(turnTitle({ ...turn, elapsedMs: undefined }, 0), '완료됨')
  assert.equal(turnTitle({ ...turn, state: 'answering', startedAt: 0 }, 60_000), '1분 작업 중')
  // 앞부분을 아직 불러오지 않았어도 보이는 첫 줄에 제목이 붙는다
  assert.deepEqual(codexRows(messages.slice(3), codexTurns(messages, false), () => false).map(row => 'kind' in row && row.kind), ['turn', 'message'])
})

test('Codex group summaries count by type in the official order', () => {
  const read = (path: string) => ({ type: 'read', command: `cat ${path}`, name: path, path })
  const entries = entriesOf([user('u'), run('a'), run('b', { status: 'failed', exitCode: 1 }), edit('c', ['x.ts', 'y.ts']), edit('d', ['x.ts'], { status: 'failed' }),
    run('r', { commandActions: [read('a.ts')] }), run('r2', { commandActions: [read('./a.ts')] }), run('r3', { commandActions: [read('.codex/skills/pdf/SKILL.md')] }),
    run('s', { commandActions: [{ type: 'search', command: 'rg x', query: 'x', path: 'src' }] }), run('s2', { commandActions: [{ type: 'search', command: 'rg', query: null, path: null }] }),
    run('l', { commandActions: [{ type: 'listFiles', command: 'ls', path: null }] }),
    run('curl', { command: 'curl https://example.com', commandActions: [{ type: 'unknown', command: 'curl https://example.com' }] }),
    { type: 'webSearch', id: 'w', query: 'q' }, { type: 'mcpToolCall', id: 'm', server: 'desk', tool: 'open', status: 'completed', result: { content: [] } },
    { type: 'dynamicToolCall', id: 'dyn', tool: 'custom', status: 'completed' }])
  const parts = ['desk 연동 기능을 이용했습니다', '도구를 불러왔습니다', '파일 2개를 편집했습니다', '파일을 읽었습니다', '파일을 2회 검색했습니다', '파일을 나열했습니다',
    '명령 2개를 실행했습니다', '웹을 2회 검색했습니다', '도구를 호출했습니다']
  assert.equal(groupSummary(entries), new Intl.ListFormat('ko', { type: 'unit' }).format(parts))
  const title = (id: string) => entryTitle(entries.find(entry => entry.id === id)!)
  assert.deepEqual(['r', 'r3', 's', 's2', 'l', 'm', 'w'].map(title),
    ['a.ts 읽음', 'pdf 스킬 읽음', 'src에서 x 검색함', '파일 검색함', '파일 목록 작성함', 'Open', '웹 검색 완료 q'])
  assert.deepEqual([singleEntry([entries[0]])?.id, singleEntry(entries.filter(entry => entry.id === 'r'))], ['a', undefined])
  const [stopped] = entriesOf([user('u'), { ...edit('n', []), status: 'inProgress', changes: [{ path: 'new.ts', kind: { type: 'add' }, diff: '' }] }], 'interrupted')
  assert.equal(groupSummary([stopped]), '파일 생성을 중지했습니다')
  assert.equal(entryTitle(entriesOf([user('u'), edit('f', ['src/x.ts'], { status: 'failed' })])[0]), 'x.ts 거부됨')
  assert.equal(webSearchDetail({ name: 'webSearch', action: { type: 'search', queries: ['one', 'two'] } }), 'one ...')
  assert.equal(webSearchDetail({ name: 'webSearch', action: { type: 'findInPage', url: 'https://a', pattern: 'p' } }), "'p' in https://a")
})

test('Codex command titles, results and repeats follow status', () => {
  const [ok, failed, declined] = entriesOf([user('u'), run('a', { durationMs: 65_000 }), run('b', { status: 'failed', exitCode: 3, durationMs: 200 }), run('c', { status: 'declined', exitCode: undefined })])
  assert.deepEqual([ok, failed, declined].map(entry => commandTitle(entry, { grouped: true })), ['1분 5초 만에 cmd a 실행됨', 'cmd b 명령 실행 실패함', 'cmd c 실행 거부됨'])
  assert.deepEqual([ok, failed].map(entry => commandTitle(entry, { grouped: false, expanded: true })), ['1분 5초 만에 명령 실행됨', '명령 실행됨'])
  assert.deepEqual([ok, failed, declined].map(entry => commandResult(entry)?.text), ['성공', '종료 코드 3', '알 수 없음'])
  const [stopped] = entriesOf([user('u'), run('s', { status: 'inProgress', exitCode: null })], 'interrupted')
  assert.deepEqual([commandTitle(stopped, { grouped: true }), commandResult(stopped)?.text], ['cmd s 중지됨', '중지됨'])
  const [background] = entriesOf([user('u'), run('bg', { status: 'inProgress', exitCode: null })])
  assert.equal(commandTitle(background, { grouped: true }), '백그라운드 터미널이 cmd bg 명령으로 시작됨')
  const live = { ...stopped, state: 'running' as const, activity: { ...stopped.activity, startedAtMs: 1000 } }
  assert.equal(commandTitle(live, { grouped: true, now: 4500 }), 'cmd s 실행 중(3초 경과)')
  assert.equal(commandTitle(live, { grouped: true, now: 1500 }), 'cmd s 실행 중')
  assert.equal(groupTitle([ok, failed, live]), '명령 3개 실행 중')
  assert.equal(commandLabel(' ' + 'x'.repeat(501)).length, 500)
  const same = (id: string, over = {}) => run(id, { command: 'npm test', commandActions: [{ type: 'unknown', command: 'npm test' }], ...over })
  const repeats = entriesOf([user('u'), same('1'), same('2'), same('3', { exitCode: 1, status: 'failed' }), same('4'), same('5'), same('6', { cwd: 'D:/other' })])
  assert.deepEqual(repeatedCommands(repeats, () => false).map(entries => entries.map(entry => entry.id)), [['1', '2'], ['3'], ['4', '5'], ['6']])
  assert.deepEqual(repeatedCommands(repeats, entry => entry.id === '2').map(entries => entries.map(entry => entry.id)), [['1'], ['2'], ['3'], ['4', '5'], ['6']])
})

test('Codex keeps the last title between tools and only a finished compaction ends the group', () => {
  const read = run('r', { commandActions: [{ type: 'read', command: 'cat a.ts', name: 'a.ts', path: 'a.ts' }] })
  const live = (...items: object[]) => {
    const messages = history(codexTurn([user('u'), ...items], 'inProgress'))
    const row = codexRows(messages, codexTurns(messages, true), () => false).findLast(row => 'kind' in row && row.kind === 'group')
    assert.ok(row && 'entries' in row)
    return row
  }
  const check = (row: ReturnType<typeof live>) => [groupTitle(row.entries, row.live), thinkingDelay(row.entries, row.live)]
  assert.deepEqual(check(live(run('a'), run('b', { durationMs: 2000 }))), ['2초 만에 cmd b 실행됨', 1000])
  assert.deepEqual(check(live(run('a'), edit('c', ['x.ts', 'y.ts']))), ['파일 수정 중', 5000])
  assert.deepEqual(check(live(run('a'), read)), ['읽는 중인 a.ts', undefined])
  assert.deepEqual(check(live(run('a'), run('b', { status: 'inProgress', exitCode: null }))), ['명령 2개 실행 중', undefined])
  // 뒤에 글이 나오면 구간이 닫혀 완료 집계로 바뀐다
  assert.deepEqual(check(live(run('a'), run('b'), say('mid', 'commentary'))), ['명령 2개를 실행했습니다', undefined])
  const messages = history(codexTurn([user('u'), run('a'), { type: 'contextCompaction', id: 'zip' }, run('b')], 'inProgress'))
  const zip = messages.find(message => message.id === 'zip')!
  const groups = (status: string) => layout(messages.map(message => message === zip ? { ...zip, activity: { ...zip.activity!, status } } : message), { active: true })
  assert.deepEqual(groups('inProgress'), ['u', ['a', 'b'], 'zip'])
  assert.deepEqual(groups('completed'), ['u', ['a'], 'zip', ['b']])
})

test('Codex splits a command only when every part surely ran', () => {
  const read = { type: 'read', command: 'cat a', name: 'a', path: 'a' }
  const list = { type: 'listFiles', command: 'ls', path: null }
  const parts = (command: string, over: object = {}, interrupted = false) =>
    commandParts({ name: 'commandExecution', command, commandActions: [read, list], ...over }, interrupted).map(action => action.type)
  assert.deepEqual(parts('bash -lc "cat a && ls"'), ['read', 'listFiles'])
  assert.deepEqual(parts('"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "cat a && ls"'), ['read', 'listFiles'])
  assert.deepEqual(parts('bash -lc "cat a && ls"', { status: 'failed' }), ['unknown'])
  assert.deepEqual(parts('bash -lc "cat a && ls"', {}, true), ['unknown'])
  assert.deepEqual(parts('bash -lc "cat a || ls"'), ['unknown'])
  assert.deepEqual(parts('bash -lc "cat a && ls; pwd"'), ['unknown'])
  assert.deepEqual(parts("bash -lc \"cat 'a||b' && ls\""), ['read', 'listFiles'])
  assert.deepEqual(parts('cat a', { status: 'declined' }), ['unknown'])
  assert.deepEqual(parts('bash -lc "cat a && ls'), ['unknown'])
  assert.deepEqual(parts('cat a', { commandActions: undefined }), ['unknown'])
  const entries = codexEntries({ ...history(codexTurn([user('u'), run('x', { command: 'cat a; ls', commandActions: [read, list] })]))[1] })
  assert.deepEqual(entries.map(entry => entry.id), ['x:0', 'x:1'])
})

test('Codex live output keeps the last 20,000 characters and live rows equal reopened rows', () => {
  assert.equal(appendCommandOutput('a', 'b'), 'ab')
  const cut = appendCommandOutput('a'.repeat(19_999), 'bc')
  assert.equal(cut, '[output truncated]\n' + 'a'.repeat(19_998) + 'bc')
  assert.equal(appendCommandOutput(cut, 'd'), '[output truncated]\n' + 'a'.repeat(19_997) + 'bcd')
  assert.equal(appendCommandOutput('old', 'z'.repeat(30_000)), '[output truncated]\n' + 'z'.repeat(20_000))

  const items = [run('a', { aggregatedOutput: 'x'.repeat(30_000), durationMs: 5 }), edit('e', ['x.ts']),
    { type: 'mcpToolCall', id: 'm', server: 's', tool: 't', status: 'failed', arguments: { q: 1 }, error: { message: 'no' } },
    { type: 'dynamicToolCall', id: 'd', tool: 'custom', namespace: 'n', status: 'completed', arguments: {}, contentItems: [{ type: 'inputText', text: 'ok' }] },
    { type: 'webSearch', id: 'w', query: 'q', action: { type: 'search', query: 'q' } }]
  let live: Message[] = []
  const send = (event: TranscriptEvent) => { live = applyTranscriptEvent(live, event, 'account', 'codex') }
  for (const item of items) {
    const { aggregatedOutput: _output, durationMs: _duration, error: _error, contentItems: _items, action: _action, exitCode: _code, ...started } = item as Record<string, unknown>
    send({ t: 'activity', id: String(item.id), activity: { ...codexActivityWithDiffs({ ...started, status: 'inProgress' })!, ...(item.type === 'commandExecution' ? { startedAtMs: 5 } : {}) } })
    if (item.type === 'commandExecution') {
      send({ t: 'toolOutput', id: String(item.id), text: 'partial', append: true })
      assert.equal(live[0].activity?.output, 'partial')
      assert.equal(live[0].activity?.startedAtMs, 5)
    }
    if (item.type !== 'webSearch') send({ t: 'activity', id: String(item.id), activity: codexActivityWithDiffs(item)! })
    else live = live.with(-1, { ...live.at(-1)!, activity: codexActivityWithDiffs(item)! })
  }
  send({ t: 'toolOutput', id: 'missing', text: 'x', append: true })
  assert.deepEqual(live.map(row => row.activity), history(codexTurn(items)).map(row => row.activity))
  assert.equal((live[0].activity?.output as string).length, 30_000)
})
