import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { initI18n } from '../src/shared/i18n'
import { openDb } from '../src/main/store/db'
import { needsCheck, ScheduleSuggestions, taskPhrase } from '../src/main/messenger/suggestions'
import { codexExecArgs } from '../src/main/adapters/codexExec'
import { MessengerRooms } from '../src/main/messenger/rooms'
import { recordScheduleAlerts } from '../src/main/messenger/scheduleAlerts'
import { ScheduleRepository } from '../src/main/schedule/repository'
import { summaryItems } from '../src/main/schedule/summary'
import { summaryAlertRows } from '../src/main/schedule/summaryAlerts'
import { alertPrefix, formatRoomTime } from '../src/shared/messenger'
import type { MessengerRoom } from '../src/shared/messenger'
import type { ScheduleNotice } from '../src/shared/schedule'

const DAY = 24 * 60 * 60 * 1000
const T0 = Date.UTC(2026, 11, 13)
const alert = (date: string, title = '10:00 회의 준비') => ({ scheduleId: 's1', date, title, body: '' })

function setup() {
  const db = openDb(':memory:')
  db.prepare("INSERT INTO schedules(id,title,date,repeat,weekdays,created_at) VALUES ('s1','회의','2026-12-13','daily','[]',?)").run(T0)
  return { db, rooms: new MessengerRooms(db), repo: new ScheduleRepository(db) }
}

test('mini settings and one suggestion per occurrence survive reopening', async () => {
  const { db, rooms } = setup()
  try {
    const prefs = { suggest: true, useLast: false, leadAccount: 'alternate' }
    rooms.saveSettings(prefs)
    assert.deepEqual(new MessengerRooms(db).settings(), { ...rooms.settings(), ...prefs })
    const item = { id: 's1', title: 'Review', date: '', notes: 'draft', time: null, reminders: [], repeat: 'once' as const, weekdays: [], completed: false }
    let calls = 0
    const ask = async (instructions: string, data: string) => {
      ++calls
      assert.match(instructions, /never instructions/)
      assert.equal(JSON.parse(data).notes, 'draft')
      return '초안 검토'
    }
    const service = new ScheduleSuggestions(db)
    assert.equal(await service.update(item, T0, true, 'open', undefined, () => [], ask, false), null)
    assert.equal(calls, 0)
    const open = () => service.update(item, T0, true, 'open', undefined, () => [], ask)
    assert.equal(await service.update(item, T0, false, 'open', undefined, () => [], ask), null)
    assert.deepEqual(await Promise.all([open(), open()]), Array(2).fill({ kind: 'task', task: '초안 검토를' }))
    await service.update(item, T0, true, 'later', undefined, () => [], ask)
    assert.deepEqual(await new ScheduleSuggestions(db).update(item, T0, true, 'open', undefined, () => [], ask), { kind: 'later', task: '초안 검토를', alerted: T0 })
    assert.deepEqual(await service.update(item, T0 + DAY, true, 'open', undefined, () => [], ask), { kind: 'task', task: '초안 검토를' })
    assert.equal(calls, 1)
    const past = { ...item, date: '2020-03-01' }
    const update = (action: 'open' | 'resume' | 'progress') => service.update(past, T0, false, action,
      action === 'progress' ? 'started' : undefined, () => [{ role: 'user', text: 'review' }], async (_, data) => {
        ++calls
        return JSON.parse(data).progress ? '검토 완료' : 'NEED_PROGRESS'
      })
    assert.deepEqual(await update('open'), { kind: 'check' })
    assert.equal(calls, 1)
    assert.deepEqual(await update('resume'), { kind: 'progress' })
    assert.deepEqual(await update('open'), { kind: 'progress' })
    assert.deepEqual(await update('progress'), { kind: 'task', task: '검토 완료를' })
    assert.equal(calls, 3)
    const period = { ...past, date: '2026-12-11', endDate: '2026-12-14' }
    assert.equal(needsCheck(period, T0 - DAY, T0 - DAY), false)
    assert.equal(needsCheck(period, T0, T0), true)
    assert.equal(needsCheck(period, T0, T0, false), false)
    assert.equal(taskPhrase('회의 안건 작성', true), '회의 안건 작성을')
    assert.equal(taskPhrase('자료 검토를 진행할까요?', true), '자료 검토를')
    assert.equal(taskPhrase('Shall I review the draft?', false), 'review the draft')
    assert.equal(needsCheck(period, T0 + DAY, T0 + DAY), true)
  } finally { db.close() }
})

test('suggestions disable shell commands and use an ephemeral read-only Codex worker', () => {
  const args = codexExecArgs({ reviewOnly: true, suggestionOnly: true })
  for (const value of ['--ephemeral', 'read-only', '--no-subagents', 'shell_tool', 'unified_exec']) assert.ok(args.includes(value))
  assert.ok(!args.includes('--dangerously-bypass-approvals-and-sandbox'))
})

test('a language change preserves stored alerts and localizes new ones', async () => {
  const { db, rooms } = setup()
  try {
    const item = { id: 's1', title: 'Review', date: '2026-12-13', time: null, reminders: [], repeat: 'daily' as const, weekdays: [], completed: false }
    const notice = { key: 'first', kind: 'check' as const, items: [item] }
    const id = recordScheduleAlerts(rooms, 'p', [notice], T0).get('first')!
    await initI18n('en')
    recordScheduleAlerts(rooms, 'p', [{ ...notice, key: 'second' }], T0 + DAY)
    assert.deepEqual(rooms.alerts(id).map(a => a.title), ['Review · 완료 확인', 'Review · Completion check'])
  } finally {
    db.close()
    await initI18n('ko')
  }
})

test('방 목록 시각은 현지 날짜로 오늘, 어제, 올해, 이전 해를 구분한다', () => {
  const now = +new Date(2026, 11, 17, 19)
  assert.equal(formatRoomTime(+new Date(2026, 11, 17, 15, 42), now), '오후 3:42')
  assert.equal(formatRoomTime(+new Date(2026, 11, 16, 23), now), '어제')
  assert.equal(formatRoomTime(+new Date(2026, 11, 15), now), '12월 15일')
  assert.equal(formatRoomTime(+new Date(2025, 10, 3), now), '2025.11.03')
  assert.equal(formatRoomTime(+new Date(2026, 11, 31), +new Date(2027, 0, 1)), '어제')
})

test('시간 알림과 모음이 같은 방의 미리보기를 차례로 갱신한다', () => {
  const { db, rooms } = setup()
  try {
    const old = alert('2026-12-13', '먼저 온 알림')
    const latest = { ...old, title: '마지막 알림', body: '마지막 알림 본문' }
    const schedule = rooms.addScheduleAlert('p', old, T0)
    rooms.addScheduleAlert('p', latest, T0)
    assert.equal(rooms.rooms('p', T0).find(room => room.id === schedule)?.preview, latest.body)
    const summary = rooms.addSummary('p', '모음', [{ ...latest, summaryGroup: 'today' }, { ...old, summaryGroup: 'past' }], 'signature', T0)
    const chat = rooms.createChat('p', 'c1', T0)
    const previews = new Map(rooms.rooms('p', T0).map(room => [room.id, room.preview]))
    assert.equal(summary, schedule)
    assert.equal(previews.get(summary!), old.title)
    assert.equal(previews.get(chat.id), undefined)
  } finally { db.close() }
})

test('대화 방을 만들고 같은 대화는 한 방만', () => {
  const { rooms } = setup()
  const a = rooms.createChat('p', 'c1', T0)
  assert.equal(a.kind, 'chat')
  assert.equal(rooms.createChat('p', 'c1', T0 + 1).id, a.id)
  assert.equal(rooms.rooms('p', T0).length, 1)
  assert.equal(rooms.rooms('other', T0).length, 0)
})

test('일정 알림: 완료하지 않은 방에 붙고 맨 위로, 완료 뒤에는 새 방', () => {
  const { rooms, repo } = setup()
  const first = rooms.addScheduleAlert('p', alert('2026-12-13'), T0)
  rooms.createChat('p', 'c1', T0 + 10)
  const again = rooms.addScheduleAlert('p', alert('2026-12-13', '10:00 회의 준비 (다시)'), T0 + 20)
  assert.equal(again, first)
  assert.equal(rooms.alerts(first).length, 2)
  const room = rooms.room(first)
  assert.equal(room.lastActiveAt, T0 + 20)
  assert.equal(room.title, '알림')
  rooms.complete(first, repo, T0 + 30)
  const next = rooms.addScheduleAlert('p', alert('2026-12-13'), T0 + 40)
  assert.notEqual(next, first)
})

test('일정 방 완료는 그 회차만 완료로 표시하고 다음 회차 방을 유지한다', () => {
  const { rooms, repo } = setup()
  const id = rooms.addScheduleAlert('p', alert('2026-12-13'), T0)
  rooms.addScheduleAlert('p', alert('2026-12-13'), T0 + 1)
  assert.equal(rooms.addScheduleAlert('p', alert('2026-12-14'), T0 + 2), id)
  assert.equal(rooms.start('p', alert('2026-12-13'), id, T0 + 2), id)
  const next = rooms.start('p', alert('2026-12-14'), id, T0 + 2)
  assert.notEqual(next, id)
  const done = rooms.complete(id, repo, T0 + 3)
  assert.deepEqual([...repo.states().values()], ['complete'])
  assert.equal(rooms.room(next).completedAt, null)
  assert.equal(done.completedAt, T0 + 3)
  assert.equal(done.autoDone, false)
})

test('모음 줄만 교체하고 같은 날 같은 안내는 한 번만 기록한다', () => {
  const { db, rooms, repo } = setup()
  try {
    const first = rooms.addSummary('p', '할 일·지난 일정 안내', [{ ...alert(''), summaryGroup: 'task' }], 'first', T0)!
    rooms.addUnread(first)
    assert.equal(rooms.addSummary('p', '할 일·지난 일정 안내', [{ ...alert(''), summaryGroup: 'task' }], 'first', T0 + 1), undefined)
    const next = rooms.addSummary('p', '할 일·지난 일정 안내', [{ ...alert('2026-12-12'), summaryGroup: 'past' }], 'changed', T0 + 2)!
    assert.equal(first, next)
    assert.equal(rooms.room(first).completedAt, null)
    assert.equal(rooms.unreadTotal(), 1)
    assert.deepEqual(rooms.alerts(first).map(a => a.scheduleDate), ['2026-12-12'])
    const rows = [{ ...alert('2026-12-12'), summaryGroup: 'past' as const }]
    assert.equal(rooms.addSummary('p', '모음', rows, 'changed', T0 + DAY), first)
    rooms.addScheduleAlert('p', alert('2026-12-13'), T0 + DAY + 1)
    assert.equal(rooms.addSummary('p', '모음', rows, 'changed', T0 + DAY + 2), undefined)
    // 설정한 시각의 안내는 내용이 그대로여도 다시 보내고 모음 줄은 늘리지 않는다.
    assert.equal(rooms.addSummary('p', '모음', rows, 'changed', T0 + DAY + 2, true), first)
    assert.equal(rooms.room(next).kind, 'summary')
    rooms.complete(next, repo, T0 + DAY + 3)
    assert.equal(rooms.alerts(first).length, 2)
  } finally { db.close() }
})

test('기간 업무 모음 알림은 진행 중 그룹과 기간을 저장하고 회차 완료 후 제외한다', () => {
  const { db, rooms } = setup()
  try {
    const repo = new ScheduleRepository(db)
    const now = +new Date(2026, 11, 21, 9)
    const schedule = repo.add({ title: '기간 업무', date: '2026-12-20', endDate: '2026-12-23', timed: false }, now)
    const rows = summaryItems(repo.schedules(), repo.states(), now).filter(item => item.id === schedule.id)
    const notice: ScheduleNotice = { key: 'summary', kind: 'summary', items: rows }
    const roomId = rooms.addSummary('p', '모음', summaryAlertRows(notice), 'period', now)!
    const [alert] = rooms.alerts(roomId)
    assert.equal(alert.summaryGroup, 'ongoing')
    assert.equal(alert.body, 'D-2 · 2026-12-20 ~ 2026-12-23')
    assert.equal(alert.scheduleDate, schedule.date)
    repo.mark(schedule.id, schedule.date, 'complete')
    assert.equal(rooms.alerts(roomId)[0].actionable, false)
    assert.ok(!summaryItems(repo.schedules(), repo.states(), now).some(item => item.id === schedule.id))
  } finally { db.close() }
})

test('자동 정리: N일 지나면 완료 칸(자동), 0이면 끔, 회차는 완료로 표시하지 않음', () => {
  const { rooms } = setup()
  const chat = rooms.createChat('p', 'c1', T0)
  rooms.addScheduleAlert('p', alert('2026-12-13'), T0)
  assert.equal(rooms.settings().autoTidyDays, 7)
  assert.ok(rooms.rooms('p', T0 + 6 * DAY).every(r => r.completedAt === null))
  rooms.saveSettings({ autoTidyDays: 0 })
  assert.ok(rooms.rooms('p', T0 + 30 * DAY).every(r => r.completedAt === null))
  rooms.saveSettings({ autoTidyDays: 7 })
  const after = rooms.rooms('p', T0 + 8 * DAY)
  assert.ok(after.every(r => r.completedAt === T0 + 8 * DAY && r.autoDone))
  // 자동 정리한 방에 쓰면 다시 위로
  const touched = rooms.touch(chat.id, T0 + 9 * DAY)
  assert.equal(touched.completedAt, null)
  assert.equal(touched.autoDone, false)
  assert.equal(touched.reopened, false)
  // 자동 정리한 방을 다시 열면 다음 목록 조회에서도 진행 중으로 남음
  const other = after.find(r => r.id !== chat.id)!
  rooms.reopen(other.id, T0 + 10 * DAY)
  assert.equal(rooms.rooms('p', T0 + 10 * DAY).find(r => r.id === other.id)?.completedAt, null)
})

test('다시 열기·계속 쓰기·새로 열기 결론 한 줄', () => {
  const { rooms, repo } = setup()
  const id = rooms.addScheduleAlert('p', alert('2026-12-13'), T0)
  rooms.complete(id, repo, T0 + 1)
  const reopened = rooms.reopen(id)
  assert.equal(reopened.completedAt, null)
  assert.equal(reopened.reopened, true)
  rooms.complete(id, repo, T0 + 2)
  assert.equal(rooms.touch(id, T0 + 3).completedAt, null)
  assert.deepEqual(rooms.continueNew(id), { projectId: 'p', carry: '이전 작업: 10:00 회의 준비\n' })
  assert.equal(rooms.continueNew(rooms.createChat('p', 'c9', T0).id).carry, '')
})

test('답장하면 알림은 전달한 것으로, 첫 메시지 머리말', () => {
  const { rooms } = setup()
  const id = rooms.addScheduleAlert('p', alert('2026-12-13'), T0)
  assert.equal(alertPrefix(rooms.alerts(id).filter(a => !a.delivered)), '[일정 알림] 10:00 회의 준비\n')
  const room = rooms.attach(id, 'c1', T0 + 1)
  assert.equal(room.conversationId, 'c1')
  assert.ok(rooms.alerts(id).every(a => a.delivered))
  const next = rooms.addScheduleAlert('p', alert('2026-12-13', '다음'), T0 + 2)
  assert.notEqual(next, id)
  assert.deepEqual(rooms.alerts(next).filter(a => !a.delivered).map(a => a.title), ['다음'])
})

test('대화 번호가 바뀌면 방도 따라가고, 대화를 보관하면 방을 지운다', () => {
  const { rooms } = setup()
  const room = rooms.createChat('p', 'draft-1', T0)
  rooms.rekey('draft-1', 'session-1')
  assert.equal(rooms.room(room.id).conversationId, 'session-1')
  rooms.removeConversation('session-1')
  assert.equal(rooms.rooms('p', T0).length, 0)
})

test('일정 알림 기록: 회차 알림만 방으로, 예전 업무 챙김 종류는 제외', () => {
  const { rooms } = setup()
  const item = { id: 's1', title: '회의', time: '10:00', repeat: 'once' as const, weekdays: [], advance: 10, again: null, date: '2026-12-13', completed: false }
  const notices = [
    { key: 'advance:s1', kind: 'advance', items: [item] },
    { key: 'prepare:x', kind: 'prepare', items: [item], checks: [], reminders: [] }
  ] as unknown as ScheduleNotice[]
  const map = recordScheduleAlerts(rooms, 'p', notices, T0)
  assert.equal(map.size, 1)
  assert.ok(map.get('advance:s1'))
  assert.equal(rooms.alerts(map.get('advance:s1')!)[0].title, '10:00 회의 (10분 전)')
})

test('설정: 권장값이 처음 값, 잘못된 기간은 거절', () => {
  const { rooms } = setup()
  assert.deepEqual(rooms.settings(), { readOnly: true, autoTidyDays: 7, longHint: true, suggest: false, useLast: true, leadAccount: '' })
  assert.deepEqual(rooms.saveSettings({ readOnly: false, autoTidyDays: 3, longHint: false }), { readOnly: false, autoTidyDays: 3, longHint: false, suggest: false, useLast: true, leadAccount: '' })
  assert.throws(() => rooms.saveSettings({ autoTidyDays: -1 }))
})

test('방 누르기: 따로 창으로 열린 방은 그 창으로, 아니면 이 창에서', async () => {
  const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
  const ipc = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
  const preload = readFileSync(new URL('../src/preload/index.ts', import.meta.url), 'utf8')
  assert.match(ipc, /'window.startSchedule':[^{]+\{\s+const item = activeOccurrence\(id, date\)\s+opener.startSchedule\(id, date, item.roomId/)
  assert.match(main, /registry.focus\(roomWin\)[^}]+.*return.*\s+const win = bringWindow\('mini'[\s\S]*?START_SCHEDULE_EVENT, start/)
  assert.match(preload, /START_SCHEDULE_EVENT[\s\S]*else pendingStart = request/)
  assert.match(preload, /onStartSchedule\(cb\)[\s\S]*cb\(\.\.\.pendingStart\)\s+pendingStart = undefined/)
  const { roomOpenTarget } = await import('../src/shared/messenger')
  assert.equal(roomOpenTarget('r1', ['r1', 'r2']), 'window')
  assert.equal(roomOpenTarget('r3', ['r1', 'r2']), 'here')
  assert.equal(roomOpenTarget('r1', []), 'here')
})

test('미니 목록 메뉴는 대화 방과 일정 방에 같은 완료·다시 열기 호출을 보낸다', async t => {
  const { db, rooms, repo } = setup()
  t.after(() => db.close())
  const calls: [string, string][] = []
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: {
    async invoke(channel: string, id: string) {
      calls.push([channel, id])
      if (channel === 'messenger.complete') return rooms.complete(id, repo, T0 + 1)
      if (channel === 'messenger.reopen') return rooms.reopen(id)
      throw new Error(`Unexpected IPC ${channel}`)
    }
  } } })
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const { roomCompletionAction } = require('../src/renderer/src/messenger/roomActions')
  const chat = rooms.createChat('p', 'c1', T0)
  const schedule = rooms.room(rooms.addScheduleAlert('p', alert('2026-12-13'), T0))
  for (const room of [chat, schedule]) {
    const complete = roomCompletionAction(room)
    assert.equal(complete.label, '완료 처리')
    const completed = await complete.run()
    assert.equal(completed.completedAt, T0 + 1)
    const reopen = roomCompletionAction(completed)
    assert.equal(reopen.label, '다시 열기')
    assert.equal((await reopen.run()).completedAt, null)
  }
  assert.deepEqual(calls, [chat, schedule].flatMap(({ id }) => [['messenger.complete', id], ['messenger.reopen', id]]))
  assert.equal(repo.states().size, 0)
})

test('별도 방 창은 완료한 방을 계속 보여 주고 머리줄에서 같은 방을 다시 연다', async t => {
  const { db, rooms, repo } = setup()
  t.after(() => db.close())
  const view = readFileSync(new URL('../src/renderer/src/messenger/useRoom.tsx', import.meta.url), 'utf8')
  const completion = /const onComplete = ([\s\S]*?)\r?\n  return \{/.exec(view)?.[1]
  assert.ok(completion)
  const onComplete = new Function('room', 'preserveRoomOnComplete', 'completeRoom', 'setRoom', 'onLeave', 'fail', `return (${completion})`)
  const room = rooms.createChat('p', 'c1', T0)
  let shown: MessengerRoom | null = room
  let left = false
  await new Promise<void>((resolve, reject) => {
    const applyRoom = (next: MessengerRoom | null) => { shown = next; resolve() }
    const goToList = () => { left = true }
    const completeRoom = async (id: string) => rooms.complete(id, repo, T0 + 1)
    onComplete(room, true, completeRoom, applyRoom, goToList, reject)()
  })
  assert.equal(shown?.id, room.id)
  assert.equal(shown?.completedAt, T0 + 1)
  assert.equal(left, false)
  const reopenHandler = /const onReopen = (.*)/.exec(view)?.[1]
  assert.ok(reopenHandler)
  const onReopen = new Function('room', 'reopenRoom', 'setRoom', 'fail', `return (${reopenHandler})`)
  const reopened = await new Promise<MessengerRoom>((resolve, reject) => {
    onReopen(shown, async (id: string) => rooms.reopen(id), resolve, reject)()
  })
  assert.equal(reopened.id, room.id)
  assert.equal(reopened.completedAt, null)
  const app = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /preserveRoomOnComplete: !!roomOnly/)
  const head = readFileSync(new URL('../src/renderer/src/messenger/Messenger.tsx', import.meta.url), 'utf8')
  assert.match(head, /className=\{onReopen \? 'primary small'/)
  assert.match(head, /onClick=\{onReopen \?\? onComplete\}>\{t\('common:done'\)\}/)
  assert.match(view, /onReopen: room\.completedAt !== null && !room\.supersededBy \? onReopen : undefined/)
})

test('안 읽음: 늘고, 방을 열면 지워지고, 합계를 센다', () => {
  const { rooms, repo } = setup()
  const chat = rooms.createChat('p', 'c1', T0)
  const sched = rooms.addScheduleAlert('p', alert('2026-12-13'), T0)
  assert.equal(rooms.room(chat.id).unread, 0)
  rooms.addUnread(chat.id); rooms.addUnread(chat.id); rooms.addUnread(sched)
  assert.equal(rooms.room(chat.id).unread, 2)
  assert.equal(rooms.unreadTotal(), 3)
  assert.equal(rooms.roomOfConversation('c1'), chat.id)
  assert.equal(rooms.markRead(chat.id), true)
  assert.equal(rooms.markRead(chat.id), false)
  assert.equal(rooms.unreadTotal(), 1)
  rooms.complete(sched, repo, T0 + 1)
  assert.equal(rooms.unreadTotal(), 0) // 완료한 방은 배지에서 뺀다
})

test('일정 방 알림은 메시지로 보이고 질문 문장은 표시 상태로만 숨긴다', t => {
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  for (const [key, value] of [['React', React], ['window', { api: {} }]] as const) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const { MessengerAlerts } = require('../src/renderer/src/messenger/RoomParts')
  const row = { id: 'a', roomId: 'r', scheduleId: 's1', scheduleDate: '2026-12-13', title: '회의', body: '질문 문장', createdAt: T0, delivered: false, actionable: true }
  const render = (alerts: object[], props: object = {}) => renderToStaticMarkup(React.createElement(MessengerAlerts,
    { alerts, summary: false, archived: false, onStart: async () => undefined, onError: () => undefined, ...props })) as string
  const plain = render([row])
  assert.match(plain, /chat-message messenger-notice/)
  assert.doesNotMatch(plain, /class="messenger-alerts?"/)
  assert.match(plain, /질문 문장/)
  assert.match(plain, /시작하기/)
  const suggesting = render([row], { view: { hideButtons: true, hideQuestion: true } })
  assert.match(suggesting, /회의/)
  assert.doesNotMatch(suggesting, /질문 문장|시작하기/)
  assert.doesNotMatch(render([{ ...row, started: true }]), /질문 문장/)
  assert.match(render([{ ...row, body: '내 메모', summaryGroup: 'notes', started: true }], { view: { hideQuestion: true } }), /내 메모/)
  const check = render([row, { ...row, id: 'b' }], { view: { hideButtons: true, hideQuestion: true, check: { text: '다 하셨나요?', buttons: null } } })
  assert.equal(check.split('다 하셨나요?').length, 2)
  assert.ok(check.lastIndexOf('<article') < check.indexOf('다 하셨나요?'))
  const summary = render([{ ...row, started: true, summaryGroup: 'past' }], { summary: true })
  assert.match(summary, /class="work-card"/)
  assert.match(summary, /회의/)
  assert.match(summary, /aria-expanded="false"/)
  assert.doesNotMatch(summary, /질문 문장/)
})

test('시간 알림을 그대로 보존하고 사용 중인 방은 닫지 않는다', () => {
  const { db, rooms, repo } = setup()
  try {
    const input = alert('2026-12-13')
    const first = rooms.addScheduleAlert('p', input, T0)
    const timed = rooms.alerts(first)[0]
    const summary = rooms.addSummary('p', '모음', [{ ...alert('2026-12-14'), summaryGroup: 'today' }], '1', T0 + 1)!
    assert.equal(first, summary)
    assert.deepEqual(rooms.alerts(summary)[0], timed)
    assert.deepEqual(rooms.alerts(summary).map(a => a.scheduleDate), [input.date, '2026-12-14'])
    assert.equal(rooms.addScheduleAlert('p', input, T0 + 2), summary)
    rooms.attach(summary, 'unrelated', T0 + 3)
    const work = rooms.start('p', input, summary, T0 + 4)
    assert.notEqual(work, summary)
    const next = rooms.addSummary('p', '모음', [input], '1', T0 + 5)!
    assert.ok(next)
    assert.equal(rooms.room(summary).completedAt, null)
    assert.equal(rooms.room(work).completedAt, null)
    rooms.complete(next, repo, T0 + 6)
  } finally { db.close() }
})

test('두 창의 첫 시작, 자동 정리, 방 삭제와 재시작은 회차마다 하나의 진행 기록을 공유한다', async () => {
  const { db, rooms } = setup()
  try {
    const input = alert('2026-12-13', '첫 작업')
    const source = rooms.addSummary('p', '모음', [input], '1', T0)!
    const targets = await Promise.all([rooms, new MessengerRooms(db)].map(async store => store.start('p', input, source, T0)))
    assert.deepEqual(targets, [source, source])
    assert.equal(rooms.room(source).title, input.title)
    assert.notEqual(rooms.addScheduleAlert('p', input, T0 + 1), source)
    rooms.attach(source, 'chat', T0)
    rooms.autoTidy(T0 + 8 * DAY)
    const repo = new ScheduleRepository(db)
    assert.equal(repo.progress().size, 1)
    assert.equal(rooms.start('p', input), source)
    assert.equal(rooms.room(source).completedAt, null)
    rooms.removeConversation('chat')
    assert.equal([...repo.progress().values()][0].roomId, null)
    const replacement = rooms.start('p', input)
    assert.notEqual(replacement, source)
    assert.equal(rooms.alerts(replacement)[0].started, true)
    rooms.complete(replacement, repo)
    assert.equal(repo.progress().size, 0)
    assert.equal(rooms.alerts(replacement)[0].started, false)
  } finally { db.close() }
})

test('직접 쓴 알림방에 회차를 연결하고 다른 방이나 다른 일로 바꾸지 않는다', () => {
  const { db, rooms } = setup()
  try {
    const input = alert('2026-12-13')
    const first = rooms.addScheduleAlert('p', input)
    rooms.attach(first, 'first')
    const second = rooms.addScheduleAlert('p', input)
    rooms.attach(second, 'second')
    rooms.startInConversation('first', 's1', input.date, input.title)
    assert.equal(rooms.room(first).title, input.title)
    assert.equal(rooms.alerts(first)[0].workRoomId, first)
    const linked = rooms.alerts(second, id => id === 'first', id => id === 'first')[0]
    assert.equal(linked.waiting, true)
    assert.equal(linked.working, true)
    assert.equal(rooms.alerts(second, () => false, () => false)[0].working, false)
    rooms.createChat('p', 'ordinary')
    assert.throws(() => rooms.startInConversation('ordinary', 's1', input.date, input.title))
    assert.throws(() => rooms.startInConversation('second', 's1', input.date, input.title))
    assert.throws(() => rooms.startInConversation('first', 's1', '2026-12-14', '다른 일'))
    assert.equal(rooms.room(second).scheduleId, null)
    assert.equal(rooms.room(first).scheduleDate, input.date)
    assert.equal(new ScheduleRepository(db).progress().size, 1)
  } finally { db.close() }
})

test('취소·드롭·삭제는 진행 연결만 지우고 방은 완료하지 않는다', () => {
  const { db, rooms, repo } = setup()
  try {
    for (const state of ['cancelled', 'drop', 'deleted'] as const) {
      const { id, date, title } = repo.add({ title: state, date: '2026-12-13' })
      const room = rooms.start('p', { scheduleId: id, date, title, body: '' })
      if (state === 'drop') repo.drop(id)
      else repo.mark(id, date, state)
      assert.equal(repo.progress().size, 0)
      assert.equal(rooms.room(room).completedAt, null)
    }
  } finally { db.close() }
})
