import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { distinctAlerts, overdue, workLabel } from '../src/renderer/src/schedule/work'
import { miniSendTarget } from '../src/renderer/src/miniConversation'

test('펼쳐진 기존 대화에서만 같은 대화로 보낸다', () => {
  assert.equal(miniSendTarget('idle', null), 'new')
  assert.equal(miniSendTarget('open', null), 'new')
  assert.equal(miniSendTarget('open', 'official-session'), 'current')
  assert.equal(miniSendTarget('folded', 'official-session'), 'new')
})

test('일정 버튼은 답하기, 대화 보기, 이어서 하기, 시작하기 순으로 고른다', () => {
  const item = { id: '1', title: '회의', date: '', started: false, waiting: false, working: false, overdueCount: 0 }
  assert.equal(workLabel(item), '시작하기')
  assert.equal(workLabel({ ...item, started: true }), '이어서 하기')
  assert.equal(workLabel({ ...item, started: true, working: true }), '대화 보기')
  assert.equal(workLabel({ ...item, started: true, working: true, waiting: true }), '답하기')
  assert.equal(overdue({ ...item, overdueCount: 7 }), '7번 밀림')
})

test('같은 일정의 같은 회차는 마지막 알림만 표시한다', () => {
  const item = { id: 'a', scheduleId: '1', scheduleDate: '', title: '회의', roomId: 'r', body: '', createdAt: 0, delivered: false }
  const rows = distinctAlerts([item, { ...item, id: 'b' }, { ...item, id: 'c', scheduleDate: '2026-12-30' }])
  assert.deepEqual(rows.map(row => row.id), ['b', 'c'])
})
