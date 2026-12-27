import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { miniSendTarget } from '../src/renderer/src/miniConversation'

test('펼쳐진 기존 대화에서만 같은 대화로 보낸다', () => {
  assert.equal(miniSendTarget('idle', null), 'new')
  assert.equal(miniSendTarget('open', null), 'new')
  assert.equal(miniSendTarget('open', 'official-session'), 'current')
  assert.equal(miniSendTarget('folded', 'official-session'), 'new')
})
