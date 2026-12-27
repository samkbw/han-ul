import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Message } from '../src/shared/ipc-types'
import { recallPrompt } from '../src/renderer/src/promptHistory'
// The Node typecheck has no JSX support. tsx loads the renderer module for this test.
const { claudeCommandHighlight, composerCommandKey } = require('../src/renderer/src/components/Composer.tsx')

const key = (name: string, modifiers = {}) => ({
  key: name, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
  isComposing: false, repeat: false, ...modifiers
})

test('Claude slash menu completes on Tab and chooses on Enter', () => {
  assert.equal(composerCommandKey(key('Tab'), 'claude', true, 'rev', true, true), 'insert')
  assert.equal(composerCommandKey(key('Enter'), 'claude', true, 'rev', true, true), 'select')
  assert.equal(composerCommandKey(key('Enter'), 'claude', true, 'search', false, true), undefined)
  assert.equal(composerCommandKey(key('Tab'), 'claude', true, 'search', false, true), 'insert')
  assert.equal(composerCommandKey(key('Enter'), 'claude', true, '', false, true), 'consume')
  assert.equal(composerCommandKey(key('Tab'), 'claude', true, '', false, true), 'consume')
  assert.equal(claudeCommandHighlight('outputsty', 'output-style'), true)
  assert.equal(claudeCommandHighlight('style', 'output-style'), true)
  assert.equal(claudeCommandHighlight('utput', 'output-style'), false)
})

test('Codex slash menu routes Tab and Enter to the same selection', () => {
  for (const name of ['Tab', 'Enter']) {
    assert.equal(composerCommandKey(key(name), 'codex', true, '', true, true), 'select')
    assert.equal(composerCommandKey(key(name), 'codex', true, 'missing', false, false), undefined)
  }
})

test('palette leaves modifier shortcuts and IME alone and consumes a held selection key', () => {
  for (const modifiers of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) {
    for (const name of ['Tab', 'Enter']) {
      assert.equal(composerCommandKey(key(name, modifiers), 'claude', true, 'rev', true, true), undefined)
    }
  }
  assert.equal(composerCommandKey(key('Enter', { repeat: true }), 'codex', true, 'rev', true, true), 'consume')
  assert.equal(composerCommandKey(key('Tab'), 'claude', false, 'agent', true, true), 'select')
})

test('the empty composer recalls official user prompts and restores the blank draft', () => {
  const item = (id: string, role: Message['role'], text: string): Message =>
    ({ id, role, text, kind: null, accountId: null, provider: null, createdAt: 0 })
  const messages = [
    item('a', 'user', '이전 Claude 질문'),
    item('b', 'worker', '작업 결과'),
    item('c', 'user', '최근 Codex 질문'),
    item('d', 'user', '12/08 11:48 리드가 Codex로 전환되었습니다. 전환이 끝났다고 한 줄로 알려 주세요.'),
    item('e', 'lead', '답변')
  ]
  const latest = { id: 'c', text: '최근 Codex 질문' }
  const earlier = { id: 'a', text: '이전 Claude 질문' }
  assert.deepEqual(recallPrompt(key('ArrowUp'), '', null, messages), latest)
  assert.deepEqual(recallPrompt(key('ArrowUp'), latest.text, latest, messages), earlier)
  assert.deepEqual(recallPrompt(key('ArrowDown'), earlier.text, earlier, messages), latest)
  assert.equal(recallPrompt(key('ArrowDown'), latest.text, latest, messages), null)
  assert.equal(recallPrompt(key('ArrowUp'), '수정한 초안', latest, messages), undefined)
  assert.equal(recallPrompt(key('ArrowUp', { shiftKey: true }), '', null, messages), undefined)
  assert.equal(recallPrompt(key('ArrowUp', { isComposing: true }), '', null, messages), undefined)
})
