import './helpers/i18n'
import { t } from '../src/shared/i18n'
import { initI18n } from '../src/shared/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { scheduleReply, splitScheduleReply } from '../src/shared/messenger'

test('공식 기록의 알림 인용과 사용자 본문을 각각 복원한다', () => {
  const text = '테스트\n[일정 알림] 사용자가 쓴 줄'
  const items = [{ title: '1차 배포' }, { title: '사내패키지\n개발' }]
  assert.deepEqual(splitScheduleReply(scheduleReply(items, text)), { alerts: items.map(a => a.title), text })
  assert.deepEqual(splitScheduleReply(scheduleReply(items.slice(0, 1), text)), { alerts: ['1차 배포'], text })
  assert.equal(scheduleReply([], text), text)
})

test('English replies and Korean history use stable markers', async () => {
  await initI18n('en')
  try {
    const reply = scheduleReply([{ title: 'Review' }], 'Start')
    assert.equal(reply, '[Han-ul schedule alerts] ["Review"]\nStart')
    assert.deepEqual(splitScheduleReply('[한울 일정 알림] ["회의"]\n시작'), { alerts: ['회의'], text: '시작' })
    await initI18n('ko')
    assert.deepEqual(splitScheduleReply(reply), { alerts: ['Review'], text: 'Start' })
  } finally {
    await initI18n('ko')
  }
})

test('기존 공식 기록과 일반 메시지 표시', () => {
  assert.deepEqual(splitScheduleReply('[일정 알림] 첫째\n[일정 알림] 둘째\n테스트'), { alerts: ['첫째', '둘째'], text: '테스트' })
  assert.deepEqual(splitScheduleReply('일반 대화'), { alerts: [], text: '일반 대화' })
  assert.deepEqual(splitScheduleReply('[한울 일정 알림] 잘못된 형식\n테스트'), { alerts: [], text: '[한울 일정 알림] 잘못된 형식\n테스트' })
})


test('목록과 방 머리줄의 새 창 열기는 같은 IPC를 사용한다', () => {
  const list = readFileSync(new URL('../src/renderer/src/messenger/Messenger.tsx', import.meta.url), 'utf8')
  const row = readFileSync(new URL('../src/renderer/src/components/ConversationRow.tsx', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
  const actions = readFileSync(new URL('../src/renderer/src/messenger/roomActions.ts', import.meta.url), 'utf8')
  assert.match(actions, /export function openRoomWindow[\s\S]*?api\.invoke\('window\.openRoom', id\)/)
  assert.match(app, /onNewWindow:[\s\S]*?openRoomWindow\(id\)/)
  assert.match(list, /const onNewWindow = \(\) => \{[\s\S]*?openRoomWindow\(room\.id\)/)
  assert.match(list, /<ConversationRow[^>]*onNewWindow=\{onNewWindow\}/)
  assert.match(list, /<RoomMenuRow[^>]*onNewWindow=\{onNewWindow\}/)
  assert.match(list, /roomAction\.run\(\)[\s\S]*?onNewWindow\(\) \}\}>\{t\('messenger:openWindow'\)\}/)
  assert.match(row, /roomAction\.run\(\)[\s\S]*?onNewWindow\(\) \}\}>\{t\('chat:openInWindow'\)\}[\s\S]*?t\('chat:remove'\)/)
  assert.deepEqual([t('chat:openInWindow'), t('chat:remove')], ['새 창으로 열기', '지우기'])
  assert.doesNotMatch(list, /api\.invoke\('window\.openRoom'/)
})
