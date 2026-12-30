import './helpers/i18n'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import path from 'node:path'
import { mkdtempSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { after, test } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { PermissionRequest } from '../src/main/adapters/types'
import { PermissionQueue, protect, type PermissionPopup } from '../src/main/permission'
import { log } from '../src/main/log'
import { permissionRequester } from '../src/shared/ipc-types'

Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
after(() => Reflect.deleteProperty(globalThis, 'React'))
const { PermissionDetails } = require('../src/renderer/src/components/PermissionDetails')

const request = (id: string, extra: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id, provider: 'claude', accountId: 'account', sessionId: 'session', kind: 'command', tool: 'Bash', detail: 'npm test', raw: {}, ...extra
})

const renderDetails = (fields: Partial<PermissionPopup>) =>
  renderToStaticMarkup(React.createElement(PermissionDetails, { request: request('display', fields) }))

test('Claude permission displays official metadata and input together', () => {
  const markup = renderDetails({
    title: 'Shell permission', displayName: 'Shell', description: 'Run tests', decisionReason: 'Needs review', blockedPath: '/blocked',
    raw: { tool_name: 'Bash', input: { command: 'npm test', optional: null } }
  })
  for (const value of ['Shell permission', 'Bash', 'Run tests', 'Needs review', '/blocked', 'npm test', 'null']) assert.ok(markup.includes(value))
  assert.equal(permissionRequester(request('lead', { accountName: '업무' })), '리드(업무)')
  assert.equal(permissionRequester(request('worker', { accountName: '업무', taskTitle: '패치 확인' })), '팀원(업무) · 패치 확인')
})

test('Codex permission displays command, cwd, reason, and literal file diff', () => {
  const markup = renderDetails({ provider: 'codex', raw: {
    command: 'npm test', cwd: 'C:/work', reason: 'Needs review', changes: [{ path: 'note.txt', diff: '-old\n+new' }]
  } })
  for (const value of ['npm test', 'C:/work', 'Needs review', 'note.txt', '-old\n+new']) assert.ok(markup.includes(value))
})

test('permission queue shows only its head and resolves each answer once', async () => {
  const shown: (PermissionPopup | null)[] = []
  const queue = new PermissionQueue(r => shown.push(r))
  const first = queue.request(request('one'))
  const second = queue.request(request('two', { provider: 'codex' }))
  assert.deepEqual(shown.map(r => r?.id), ['one'])
  queue.answer('two', 'allow')
  assert.equal(queue.current()?.id, 'one')
  queue.answer('one', 'deny')
  assert.equal(await first, 'deny')
  assert.equal(queue.current()?.id, 'two')
  queue.answer('one', 'allow')
  queue.answer('two', 'allow')
  assert.equal(await second, 'allow')
  assert.equal(queue.current(), null)
  assert.deepEqual(shown.map(r => r?.id ?? null), ['one', 'two', null])
})

test('permission waits for the user past ten minutes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const shown: (PermissionPopup | null)[] = []
  const queue = new PermissionQueue(r => shown.push(r))
  const pending = queue.request(request('waiting'))
  t.mock.timers.tick(600001)
  assert.equal(queue.current()?.id, 'waiting')
  queue.answer('waiting', 'allow')
  assert.equal(await pending, 'allow')
  assert.equal(queue.current(), null)
  assert.equal(shown.at(-1), null)
})

test('permission log correlates requester and operation with decision and elapsed time', async t => {
  const info = t.mock.method(log, 'info', () => {})
  const queue = new PermissionQueue(() => undefined)
  const user = queue.request(request('log-allow', { accountName: '업무 계정', taskTitle: '시험', raw: { input: { command: 'npm test' } } }))
  const closed = queue.request(request('log-closed', {
    accountName: '리드 계정', provider: 'codex', kind: 'file', tool: 'applyPatchApproval',
    raw: { fileChanges: { 'note.txt': { type: 'add', content: 'hello' } } }
  }))
  queue.answer('log-allow', 'allow')
  queue.denyAll('app quit')
  assert.equal(queue.deny(request('log-blocked'), 'outside assigned files'), 'deny')
  assert.deepEqual(await Promise.all([user, closed]), ['allow', 'deny'])
  const lines = info.mock.calls.map(call => call.arguments[1]).join('\n')
  assert.match(lines, /received .*"tool":"Bash","commandLength":8/)
  assert.match(lines, /received .*"tool":"applyPatchApproval"/)
  assert.doesNotMatch(lines, /npm test|note.txt|hello|업무 계정/)
  assert.match(lines, /complete log-allow decision=allow reason=user duration=\d+ms/)
  assert.match(lines, /complete log-closed decision=deny reason=app quit duration=\d+ms/)
  assert.match(lines, /complete log-blocked decision=deny reason=outside assigned files duration=\d+ms/)
})

for (const reason of ['renderer reload', 'window closed', 'app quit', 'popup closed']) {
  test(`${reason} default denial clears every queued request`, async () => {
    const queue = new PermissionQueue(() => undefined)
    const first = queue.request(request('one'))
    const second = queue.request(request('two'))
    queue.denyAll(reason)
    assert.deepEqual(await Promise.all([first, second]), ['deny', 'deny'])
    assert.equal(queue.current(), null)
  })
}

test('session cancellation denies only requests belonging to that session', async () => {
  const queue = new PermissionQueue(() => undefined)
  const first = queue.request(request('one'))
  const second = queue.request(request('two', { sessionId: 'other-session' }))
  queue.denySession('session')
  assert.equal(await first, 'deny')
  assert.equal(queue.current()?.id, 'two')
  queue.answer('two', 'allow')
  assert.equal(await second, 'allow')
})

test('lead rekey carries the queued requests, and stopping one worker advances to the next actor once', async () => {
  const shown: [string, string | undefined, boolean][] = []
  const queue = new PermissionQueue(() => assert.fail('No window delivery'), (_r, id) => id,
    (id, r, attention) => shown.push([id, r?.id, attention]))
  const first = queue.request(request('worker1', { sessionId: 'worker' }), 'old')
  const second = queue.request(request('worker2', { sessionId: 'worker' }), 'old')
  const third = queue.request(request('lead', { sessionId: 'lead' }), 'old')
  queue.rekeyConversation('old', 'new')
  assert.deepEqual(queue.waitingConversations(), ['new'])
  assert.equal(queue.currentConversation('old'), null)
  assert.equal(queue.currentConversation('new')?.id, 'worker1')
  queue.denySession('worker')
  assert.deepEqual(await Promise.all([first, second]), ['deny', 'deny'])
  assert.deepEqual(shown, [['old', 'worker1', true], ['new', 'worker1', false], ['new', 'lead', true]])
  queue.answer('lead', 'allow')
  assert.equal(await third, 'allow')
  assert.deepEqual(queue.waitingConversations(), [])
})

test('self configuration paths in file input and shell commands carry a strong warning', () => {
  for (const provider of ['claude', 'codex']) {
    const target = path.join(homedir(), `.${provider}`, 'settings.json')
    assert.ok(protect(request('file', { kind: 'file', tool: 'Write', detail: target, raw: { input: { file_path: target } } })).warning)
    assert.ok(protect(request('command', { detail: `Set-Content "${target}" x` })).warning)
    assert.ok(protect(request('home', { detail: `cat ~/.${provider}/settings.json` })).warning)
    if (process.platform === 'win32') assert.ok(protect(request('case', { detail: target.toUpperCase() })).warning)
  }
  assert.equal(protect(request('ordinary', { detail: path.join(process.cwd(), 'src', 'file.ts') })).warning, undefined)
})

test('self configuration warning follows a junction to the real protected path', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(path.join(__dirname, '.permission-junction-'))
  const junction = path.join(dir, 'ordinary-name')
  try {
    symlinkSync(path.join(homedir(), '.codex'), junction, 'junction')
    assert.ok(protect(request('junction', { kind: 'file', tool: 'Write', detail: path.join(junction, 'settings.json') })).warning)
  } finally {
    unlinkSync(junction)
    rmdirSync(dir)
  }
})

test('self configuration warnings resolve relative Korean paths and shell arguments against request cwd', () => {
  assert.ok(protect(request('relative-file', {
    kind: 'file', tool: 'Write', detail: '.codex/한글.json', raw: { cwd: homedir(), input: { file_path: '.codex/한글.json' } }
  })).warning)
  assert.ok(protect(request('relative-command', {
    detail: 'Set-Content .codex/settings.json x', raw: { cwd: homedir() }
  })).warning)
  assert.ok(protect(request('object-key', {
    kind: 'file', tool: 'fileChange', detail: '파일 변경', raw: { cwd: homedir(), changes: { '.codex/한글.json': { content: 'x' } } }
  })).warning)
  assert.ok(protect(request('absolute-object-key', {
    kind: 'file', tool: 'fileChange', detail: '파일 변경', raw: { changes: { [path.join(homedir(), '.claude', '한글.json')]: { content: 'x' } } }
  })).warning)
  assert.equal(protect(request('ordinary-relative', { detail: 'Set-Content project/settings.json x', raw: { cwd: homedir() } })).warning, undefined)
})

test('orchestration-named MCP requests get the normal popup (no name-based blocking)', async () => {
  const shown: (PermissionPopup | null)[] = []
  const queue = new PermissionQueue(r => shown.push(r))
  const answer = queue.request(request('my-orchestra', { kind: 'mcp', tool: 'my-orchestra/dispatch' }))
  assert.equal(shown.at(-1)?.tool, 'my-orchestra/dispatch')
  queue.answer(queue.current()!.id, 'deny')
  assert.equal(await answer, 'deny')
})
