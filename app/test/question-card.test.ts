import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mapClaudeMessages } from '../src/main/transcript'

Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
const { ClaudeQuestionCard, QuestionHistory, questionKey, restoreQuestionFocus } = require('../src/renderer/src/components/QuestionCard')

function restoredFocus(owned: boolean, active: string, next?: 'question' | 'permission') {
  let focused = active
  const control = (name: string) => ({ focus: () => { focused = name } })
  const doc = {
    body: 'body', activeElement: active,
    querySelector: (selector: string) => {
      if (next === 'question' && selector.startsWith('.claude-question')) return {}
      if (next === 'permission' && selector === '.permission-modal') return { querySelector: () => control('permission') }
      return null
    }
  }
  const card = { ownerDocument: doc, contains: (target: string) => target === 'card' }
  restoreQuestionFocus(card, owned, control('composer'))
  return focused
}

test('접힌 카드와 답변·취소로 사라진 카드에서 입력창으로 초점을 돌린다', () => {
  assert.equal(restoredFocus(true, 'card'), 'composer')
  assert.equal(restoredFocus(true, 'body'), 'composer')
})

test('카드에 초점이 없었거나 전송 중 다른 곳으로 옮겼으면 유지한다', () => {
  assert.equal(restoredFocus(false, 'body'), 'body')
  for (const target of ['editor', 'terminal']) assert.equal(restoredFocus(true, target), target)
})

test('다음 요청과 전송 실패로 남은 질문 창이 입력창보다 우선한다', () => {
  assert.equal(restoredFocus(true, 'body', 'permission'), 'permission')
  assert.equal(restoredFocus(true, 'body', 'question'), 'body')
  assert.equal(restoredFocus(true, 'card', 'question'), 'card')
})

const questions = [
  { header: '색', question: '어떤 색?', options: [{ label: '파랑', preview: '바다' }, { label: '초록', preview: '숲' }] },
  { header: '크기', question: '어떤 크기?', options: [{ label: '작게' }] }
]

test('초기 화면에는 탭과 첫 질문, 첫 선택지의 미리보기만 보인다', () => {
  const html = renderToStaticMarkup(React.createElement(ClaudeQuestionCard, {
    questions, visible: true, error: '', onAnswer: async () => {}
  }))
  assert.match(html, /role="tab" aria-selected="true"/)
  assert.match(html, /role="tab" aria-selected="false"/)
  assert.match(html, /어떤 색\?/)
  assert.match(html, /바다/)
  assert.doesNotMatch(html, /어떤 크기\?|숲|답변 보내기/)
})

test('공식 요청의 기존 선택과 기타 답변을 되살린다', () => {
  const html = renderToStaticMarkup(React.createElement(ClaudeQuestionCard, {
    questions: [{ ...questions[0], multiSelect: true }], visible: true, error: '',
    initialAnswers: { '어떤 색?': '초록, 바다, 하늘' }, onAnswer: async () => {}
  }))
  assert.match(html, /aria-checked="true"[^>]*>.*초록/)
  assert.match(html, /value="바다, 하늘"/)
  assert.match(html, /숲/)
})

test('방향키는 초점과 탭을 옮기고 Space는 선택 상태를 바꾼다', () => {
  for (const key of ['ArrowUp', 'ArrowDown']) assert.equal(questionKey(key, true, true, false, false), 'focus')
  for (const key of ['ArrowLeft', 'ArrowRight']) assert.equal(questionKey(key, false, false, false, false), 'tab')
  for (const selected of [true, false]) assert.equal(questionKey(' ', selected, true, false, false), 'toggle')
})

test('Enter는 선택을 먼저 하고 모든 질문을 답한 뒤 선택한 항목에서 제출한다', () => {
  assert.equal(questionKey('Enter', false, true, false, false), 'select')
  assert.equal(questionKey('Enter', true, false, false, false), 'next')
  assert.equal(questionKey('Enter', true, true, false, false), 'submit')
  assert.equal(questionKey('1', false, false, false, false), undefined)
  assert.equal(questionKey('1', false, true, false, false), 'submit')
  assert.equal(questionKey('Escape', false, false, false, false), 'cancel')
})

test('기타 입력 중에는 숫자와 공백을 입력하고 한글 조합이 끝난 뒤 Enter로 이동한다', () => {
  for (const key of ['1', ' ', 'ArrowLeft', 'ArrowRight']) assert.equal(questionKey(key, true, true, true, false), undefined)
  assert.equal(questionKey('Enter', true, true, true, true), undefined)
  assert.equal(questionKey('Enter', true, true, true, false), 'next')
  assert.equal(questionKey('Escape', true, true, true, false), 'cancel')
})

function history(content: string, is_error = false, toolUseResult?: unknown) {
  const messages = mapClaudeMessages([
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tool', name: 'AskUserQuestion', input: { questions } }] } },
    { type: 'user', toolUseResult, message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content, is_error }] } }
  ], 'account')
  assert.equal(messages.length, 1)
  return renderToStaticMarkup(React.createElement(QuestionHistory, { question: messages[0].activity!.question!, pending: false }))
}

test('답이 없는 질문은 실행 중에만 대기 중으로 표시한다', () => {
  const question = { questions }
  const render = (pending: boolean) => renderToStaticMarkup(React.createElement(QuestionHistory, { question, pending }))
  assert.match(render(true), /답변 대기 중/)
  assert.match(render(false), /답변 없이 종료/)
  assert.doesNotMatch(render(false), /답변 대기 중/)
})

test('다시 읽은 기록에서 선택지와 쉼표가 포함된 기타 답변을 함께 표시한다', () => {
  const answers = { '어떤 색?': '파랑', '어떤 크기?': '가로 3, 세로 5' }
  const html = history('Your questions have been answered: "어떤 색?"="파랑", "어떤 크기?"="가로 3, 세로 5". You can now continue with these answers in mind.')
  assert.match(html, /어떤 색\?.*파랑.*어떤 크기\?.*가로 3, 세로 5/)
  assert.equal(history('결과', false, { answers }), html)
})

test('취소된 질문은 답변 대신 취소를 표시한다', () => {
  const html = history('User cancelled the question', true)
  assert.match(html, /어떤 색\?.*취소.*어떤 크기\?.*취소/)
  assert.doesNotMatch(html, /답변 대기 중/)
})

test('뒤 질문을 건너뛴 기록에서도 앞 답변을 표시한다', () => {
  const html = history('The user answered: "어떤 색?"="초록".')
  assert.match(html, /어떤 색\?.*초록/)
})
