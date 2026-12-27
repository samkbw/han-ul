import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
const { createElement } = React

// Node에서 렌더러의 CSS 없이 정적 마크업을 검사한다.
require.extensions['.css'] = () => undefined
Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: {} } })
Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
const { ActiveChatProgress } = require('../src/renderer/src/components/ActiveChatProgress')

test('팀원 진행 중 줄에 가장 오래 걸린 팀원의 시간이 붙는다', () => {
  const now = Date.now()
  const workers = [
    { id: 'a', title: '작업A', status: 'running', startedAt: now - 125_000, waitingPermission: false },
    { id: 'b', title: '작업B', status: 'running', startedAt: now - 5_000, waitingPermission: false },
    { id: 'c', title: '작업C', status: 'done', startedAt: now - 999_000, endedAt: now, waitingPermission: false }
  ]
  const html = renderToStaticMarkup(createElement(ActiveChatProgress, { cards: [], leadActivity: {}, workers, onView: () => {}, subagents: [], onViewSubagent: () => {} }))
  assert.match(html, /팀원 진행 중 · 2분 5초/)
  const none = renderToStaticMarkup(createElement(ActiveChatProgress, { cards: [], leadActivity: {}, workers: [], subagents: [], onViewSubagent: () => {} }))
  assert.equal(none, '')
})

test('입력창 위에는 도는 서브에이전트만 나오고, 끝나면 아무것도 남지 않는다', () => {
  const render = (status: string) => renderToStaticMarkup(createElement(ActiveChatProgress, { cards: [], leadActivity: {}, workers: [], subagents: [{ id: 's', title: '조사', status, startedAt: Date.now() }], onViewSubagent: () => {} }))
  assert.match(render('running'), /<button[^>]*>서브에이전트 1개 작업 중<\/button>/)
  assert.equal(render('done'), '')
})

test('서브에이전트는 팀원과 같은 카드로 나오고, 걸린 시간은 공식 값이 있을 때만 보인다', () => {
  const { SubagentCard } = require('../src/renderer/src/components/ChatActivity')
  const { subagentTasks } = require('../src/renderer/src/components/SubagentTranscript')
  const render = (provider: string, activity: object) => subagentTasks([{ id: 'm', provider, createdAt: 1000, activity }])
    .map((task: object) => renderToStaticMarkup(createElement(SubagentCard, { task, onView: () => {} })).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|'))
  const agent = { name: 'Agent', input: { description: '점검' }, taskId: 'a' }
  assert.match(render('claude', { ...agent, status: 'running' })[0], /^\|점검\| · 서브에이전트\| · 진행 중 · .+\|대화 보기\|$/)
  assert.deepEqual(render('claude', { ...agent, status: 'completed', durationMs: 29201 }), ['|점검| · 서브에이전트| · 완료 · 29초|대화 보기|'])
  assert.deepEqual(render('claude', { ...agent, status: 'failed' }), ['|점검| · 서브에이전트| · 실패|대화 보기|'])
  assert.equal(render('codex', { name: 'spawnAgent', type: 'collabAgentToolCall', agentThreadIds: ['child-aaaaaaaa', 'child-bbbbbbbb'], agentStates: { 'child-aaaaaaaa': 'completed', 'child-bbbbbbbb': 'started' } }).length, 2)
})
