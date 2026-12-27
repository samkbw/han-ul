import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Message } from '../src/shared/ipc-types'
import { favoriteAnswerIds } from '../src/renderer/src/favorites/answerActions'

function row(id: string, role: Message['role'], patch: Partial<Message> = {}): Message {
  return { id, role, kind: null, text: role === 'activity' ? '' : id, accountId: null, provider: 'claude', createdAt: 0, ...patch }
}

test('도구를 쓴 턴의 마지막 답만 ☆을 표시한다', () => {
  const messages = [row('질문', 'user'), row('중간 답', 'lead'), row('도구', 'activity', { activity: { name: 'Read' } }),
    row('진행 답', 'lead'), row('마지막 답', 'lead'), row('인사', 'user'), row('인사 답', 'lead')]
  assert.deepEqual([...favoriteAnswerIds(messages)], ['마지막 답'])
  assert.deepEqual([...favoriteAnswerIds(messages, 0)], [])
  assert.deepEqual([...favoriteAnswerIds(messages, 5)], ['마지막 답'])
})

test('생각·자동 압축·실패한 도구·도구 전 답변에는 ☆을 숨긴다', () => {
  const messages = [row('질문', 'user'), row('생각', 'activity', { activity: { type: 'thinking', name: 'thinking' } }),
    row('압축', 'activity', { provider: 'codex', activity: { name: 'contextCompaction', type: 'contextCompaction' } }),
    row('실패', 'activity', { activity: { name: 'Bash', status: 'failed' } }), row('실패 답', 'lead'),
    row('새 질문', 'user'), row('도구 전 답', 'lead'),
    row('명령', 'activity', { provider: 'codex', activity: { name: 'commandExecution', type: 'commandExecution', status: 'completed' } })]
  assert.deepEqual([...favoriteAnswerIds(messages)], [])
  assert.deepEqual([...favoriteAnswerIds([...messages, row('명령 답', 'lead', { provider: 'codex' })])], ['명령 답'])
})
