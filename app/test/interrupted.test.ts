import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapClaudeMessages } from '../src/main/transcript'

test('Claude 중단 표시는 사용자 말이 아니라 안내로 보인다', () => {
  const user = (uuid: string, content: unknown) => ({ type: 'user', uuid, message: { role: 'user', content } })
  const text = (value: string) => [{ type: 'text', text: value }]
  const result = mapClaudeMessages([
    user('a', '시작'), user('b', text('[Request interrupted by user]')),
    user('c', text('[Request interrupted by user for tool use]')), user('d', '이 글 [Request interrupted by user] 뭐야')
  ] as never, 'acc')
  assert.deepEqual(result.map(m => [m.role, m.text]), [['user', '시작'], ['system', '중단됨'], ['system', '도구 중단됨'], ['user', '이 글 [Request interrupted by user] 뭐야']])
})
