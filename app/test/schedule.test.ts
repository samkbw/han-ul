import './helpers/i18n'
import { MessengerRooms } from '../src/main/messenger/rooms'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { leadTools, workerTools } from '../src/main/bridge'
import { migrate, openDb } from '../src/main/store/db'
import { migrations } from '../src/main/store/migrations'
import { checkTarget, localTime, occurrence, occurrenceDays, occursOn, splitPast, validDay } from '../src/main/schedule/occurrences'
import { reminderPlan } from '../src/main/schedule/reminders'
import { ScheduleHolidays } from '../src/main/schedule/holidays'
import { ScheduleRepository } from '../src/main/schedule/repository'
import { ScheduleScheduler } from '../src/main/schedule/scheduler'
import { checkScheduleOverlaps } from '../src/main/schedule/overlaps'
import { summaryItems, summaryTime } from '../src/main/schedule/summary'
import { readSchedulePanel, searchScheduleRecords } from '../src/main/schedule/panelView'
import { buildScheduleView } from '../src/main/schedule/view'
import { DEFAULT_SCHEDULE_SETTINGS, noticeText, noticeTitle, pendingScheduleNoticeCount, type Schedule, type ScheduleNotice, type ScheduleReminder } from '../src/shared/schedule'

const date = '2026-12-08'
const at = (time: string, day = date) => localTime(day, time)
const before = (...minutes: number[]): ScheduleReminder[] => minutes.map(minutes => ({ kind: 'before', minutes }))

test('일정 상세 창은 공통 창 틀과 테마 제목줄을 사용한다', () => {
  const main = readFileSync('src/main/index.ts', 'utf8')
  const options = main.match(/function openScheduleDetail\b[\s\S]*?new BrowserWindow\(\{[^}]*\}\)/)?.[0] ?? ''
  assert.match(options, /\.\.\.FRAME_OPTIONS/)
  const detail = readFileSync('src/renderer/src/schedule/ScheduleDetailWindow.tsx', 'utf8')
  assert.match(detail, /useTheme\(\)/)
  assert.match(detail, /const title = item\?\.title/)
  assert.match(detail, /<FrameHeader title=\{title\}/)
  assert.doesNotMatch(detail, />일정 상세<\//)
})

test('일정 상세 창은 내용을 측정하고 공통 수정 폼과 삭제 확인을 사용한다', () => {
  const main = readFileSync('src/main/index.ts', 'utf8')
  const detail = readFileSync('src/renderer/src/schedule/ScheduleDetailWindow.tsx', 'utf8')
  const panel = readFileSync('src/renderer/src/schedule/SchedulePanel.tsx', 'utf8')
  const record = readFileSync('src/renderer/src/schedule/ScheduleRecord.tsx', 'utf8')
  assert.match(main, /win\.webContents\.ipc\.handle\('schedule\.fitDetail'/)
  assert.match(main, /win\.setContentSize\(width, nextHeight\)/)
  assert.match(detail, /new ResizeObserver/)
  assert.match(detail, /<h1[\s\S]*?schedule-detail-summary[\s\S]*?item\.reminders\.map\(reminderLabel\)[\s\S]*?schedule-detail-memo[\s\S]*?schedule-detail-actions/)
  for (const view of [detail, panel]) {
    assert.match(view, /<ScheduleEditor\b/)
    assert.match(view, /<ScheduleRemoval\b/)
  }
  assert.match(record, />\{t\('common:edit'\)\}<\/button>/)
})

function schedule(patch: Partial<Schedule> = {}): Schedule {
  return { id: 's', title: '회의', date, time: '14:00', repeat: 'once', weekdays: [], reminders: before(60, 10, 0), createdAt: at('08:00'), ...patch }
}

test('시간 지정 일정에 종료 시각 기본값을 두고 일정이 맞닿으면 겹침으로 세지 않는다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    repo.add({ title: '회의', date, time: '14:00', endTime: '15:00' })
    repo.add({ title: '날짜만 지정', date })
    assert.deepEqual(checkScheduleOverlaps(repo, date, '14:30', ''), ['회의 (14:00–15:00)'])
    assert.deepEqual(checkScheduleOverlaps(repo, date, '15:00', '16:00'), [])
    const call = repo.add({ title: '통화', date, time: '14:30' })
    assert.equal(call.endTime, '15:30')
    const point = repo.add({ title: 'Point', date, time: '16:00', endTime: null })
    assert.equal(point.endTime, null)
    assert.equal(repo.schedules().find(item => item.id === point.id)?.endTime, null)
    const changed = repo.change(point.id, date, { title: point.title, date, time: '' })
    assert.equal(changed.time, null)
    assert.equal(changed.endTime, null)
    assert.deepEqual(changed.reminders, [{ basis: 'start', daysBefore: 0, time: '09:00' }])
    const panel = readSchedulePanel(repo, date, '2026-12-01', false, at('13:00'))
    assert.deepEqual(panel.overlapDays, [date])
    assert.deepEqual(panel.selected.find(item => item.title === '회의')?.overlaps, ['통화 (14:30–15:30)'])
  } finally { db.close() }
})

test('자정을 넘는 시간 지정 일정도 겹침을 표시하고 종료 날짜와 시각을 함께 비교한다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const overnight = repo.add({ title: '야간 업무', date, time: '23:30' }, at('08:00'))
    const nextDate = '2026-12-09'
    assert.equal(overnight.endDate, nextDate)
    assert.equal(overnight.endTime, '00:30')
    assert.equal(checkScheduleOverlaps(repo, nextDate, '00:10', '01:00').length, 1)
    assert.deepEqual(checkScheduleOverlaps(repo, nextDate, '00:30', '01:00'), [])
    assert.deepEqual(checkScheduleOverlaps(repo, nextDate, '', '01:00'), [])
    repo.add({ title: '날짜 지정 업무', date, endDate: nextDate }, at('08:00'))
    repo.add({ title: '야간 통화', date: nextDate, time: '00:15', endTime: '01:00' }, at('08:00'))
    const panel = readSchedulePanel(repo, nextDate, '2026-12-01', false, at('00:05', nextDate))
    assert.ok(panel.overlapDays.includes(nextDate))
    assert.equal(panel.selected.find(item => item.id === overnight.id)?.overlaps?.length, 1)
    assert.equal(panel.selected.find(item => item.title === '날짜 지정 업무')?.overlaps?.length ?? 0, 0)
  } finally { db.close() }
})

test('일정 안내는 기본 세 시각에 맞추고 날짜 없는 할 일과 지난 미완료를 고른다', () => {
  assert.deepEqual(summaryTime(undefined, at('08:59'), at('09:00')), { dueAt: at('09:00'), next: at('13:00') })
  assert.deepEqual(summaryTime([], at('08:59'), at('09:00')), { dueAt: undefined, next: at('00:00', '2026-12-09') })
  const items = [schedule({ id: 'task', date: '', time: null }), schedule({ id: 'long', endTime: '15:00' }),
    schedule({ id: 'past', date: '2026-12-07', repeat: 'daily' }), schedule({ id: 'mute', date: '', time: null, notifications: false })]
  assert.deepEqual(summaryItems(items, new Map(), at('14:30')).map(item => [item.id, item.date]),
    [['past', '2026-12-07'], ['long', date], ['past', date], ['task', '']])
})

test('일정 배지는 남아 있는 알림마다 한 건을 센다', () => {
  const item = occurrence(schedule(), date)
  const notices: ScheduleNotice[] = [
    { key: 'advance', kind: 'advance', items: [item] },
    { key: 'again', kind: 'again', items: [item] },
    { key: 'check', kind: 'check', items: [item] }
  ]
  assert.equal(pendingScheduleNoticeCount(notices), 3)
  assert.equal(pendingScheduleNoticeCount([]), 0)
})

test('일정 알림 기본값은 신규 일정에만 적용되고 개별 스위치는 반복 회차 알림을 함께 제어한다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const input = { title: '회의', date, time: '14:00', repeat: 'daily', reminders: before(60, 10, 0) }
    const original = repo.add(input, at('08:00'))
    repo.settings({ defaultNotifications: false })
    const silent = repo.add(input, at('08:00'))
    assert.equal(silent.notifications, false)
    assert.equal(repo.schedules().find(item => item.id === original.id)?.notifications, true)
    repo.enqueue({ key: 'advance', kind: 'advance', items: [occurrence(original, date)] }, date)
    repo.setNotifications(original.id, false)
    assert.deepEqual(repo.notices(), [])
    const range = [at('08:00', '2026-12-09'), at('14:00', '2026-12-09')] as const
    const muted = reminderPlan(repo.schedules(), ...range, () => undefined)
    assert.deepEqual(muted.due, [])
    assert.deepEqual(muted.checks, [])
    repo.setNotifications(original.id, true)
    const resumed = reminderPlan(repo.schedules(), ...range, () => undefined)
    assert.deepEqual(resumed.due.map(notice => notice.kind), ['reminder', 'reminder', 'reminder'])
    assert.ok(resumed.checks.some(notice => notice.items[0].id === original.id))
  } finally { db.close() }
})

test('예전 업무 준비·마무리 알림·설정·마무리 때 알림 값은 남아 있어도 무시한다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const item = occurrence(repo.add({ title: '회의', date, time: '14:00' }, at('08:00')), date)
    const insert = db.prepare('INSERT INTO schedule_notices(key,date,payload,presented) VALUES(?,?,?,?)')
    insert.run(`prepare:${date}`, date, JSON.stringify({ key: `prepare:${date}`, kind: 'prepare', items: [item], checks: [], reminders: [] }), 0)
    insert.run(`wrap-up:${date}`, date, JSON.stringify({ key: `wrap-up:${date}`, kind: 'wrap-up', items: [], checks: [item], reminders: [] }), 1)
    repo.enqueue({ key: 'advance', kind: 'advance', items: [item] }, date)
    db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run('schedule.settings',
      JSON.stringify({ prepareEnabled: true, prepareTime: '08:30', wrapUpEnabled: true, wrapUpTime: '16:00', advance: 15, hidden: 'open' }))
    db.prepare("INSERT INTO schedules(id,title,date,repeat,weekdays,created_at,advance_at_wrap_up) VALUES ('w','야간',?,'once','[]',0,1)").run(date)
    assert.deepEqual(repo.notices().map(notice => notice.key), ['advance'])
    assert.deepEqual(repo.notices(true).map(notice => notice.key), ['advance'])
    // 예전 '창이 숨어 있을 때' 값은 읽지 않는다
    assert.deepEqual(repo.settings(), { advance: 15 })
    assert.deepEqual(repo.settings({ advance: 30 }), { advance: 30 })
    assert.deepEqual(repo.schedules().find(row => row.id === 'w')?.reminders, [])
  } finally { db.close() }
})

test('한 번·매일·요일·매월 회차와 실제 달력 날짜를 계산한다', () => {
  assert.equal(validDay('2026-02-29'), false)
  assert.equal(validDay('2028-02-29'), true)
  assert.equal(occursOn(schedule(), '2026-12-09'), false)
  assert.deepEqual([...occurrenceDays(schedule({ repeat: 'daily' }), '2026-12-07', '2026-12-10')],
    ['2026-12-08', '2026-12-09', '2026-12-10'])
  assert.deepEqual([...occurrenceDays(schedule({ repeat: 'weekly', weekdays: [1, 3] }), date, '2026-12-15')],
    ['2026-12-09', '2026-12-14'])
  assert.deepEqual([...occurrenceDays(schedule({ date: '2027-01-31', repeat: 'monthly' }), '2027-01-01', '2027-04-30', true)],
    ['2027-04-30', '2027-03-31', '2027-02-28', '2027-01-31'])
})

test('매월 반복일이 없는 달은 말일에 한 번만 열린다', () => {
  const cases = [
    ['2027-01-29', '2027-02-28'], ['2027-01-30', '2027-02-28'], ['2027-01-31', '2027-02-28'],
    ['2028-01-30', '2028-02-29'], ['2028-01-31', '2028-02-29'], ['2027-01-31', '2027-04-30']
  ]
  for (const [start, expected] of cases) {
    const item = schedule({ date: start, repeat: 'monthly' })
    assert.deepEqual([...occurrenceDays(item, `${expected.slice(0, 7)}-01`, expected)], [expected])
  }
})

test('매월 반복의 말일 회차는 실제 날짜를 키로 완료 기록을 저장하고 조회한다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const start = '2027-01-31'
    const item = repo.add({ title: '월말 회의', date: start, time: '14:00', repeat: 'monthly' }, at('08:00', start))
    assert.throws(() => repo.mark(item.id, '2027-02-27', 'complete'), /회차를 찾을 수 없습니다/)
    repo.mark(item.id, '2027-02-28', 'complete')
    assert.deepEqual([...repo.states()], [[`${item.id}:2027-02-28`, 'complete']])
    const view = buildScheduleView(repo, 0, 20, at('15:00', '2027-02-28'))
    assert.deepEqual(view.recent.map(row => [row.date, row.completed]), [['2027-02-28', true]])
    assert.deepEqual(view.upcoming.map(row => [row.date, row.completed]), [['2027-03-31', false]])
  } finally { db.close() }
})

test('미리 알림·다시 알림·회차 종료에 맞추고 시작 시 놓친 알림을 찾는다', () => {
  const item = schedule()
  assert.equal(reminderPlan([item], at('12:00'), at('12:00'), () => undefined).next, at('13:00'))
  const first = reminderPlan([item], at('12:00'), at('13:00'), () => undefined)
  assert.equal(first.next, at('13:50'))
  assert.deepEqual(first.due.map(row => row.kind), ['reminder'])
  const reopened = reminderPlan([item], at('12:00'), at('15:00'), () => undefined)
  assert.deepEqual(reopened.due.map(row => row.kind), ['reminder', 'reminder', 'reminder'])
  assert.equal(reopened.checks[0].items[0].date, date)
  assert.deepEqual(reminderPlan([item], at('12:00'), at('15:00'), () => 'complete').due, [])
  assert.equal(reminderPlan([schedule({ reminders: before(0) })], at('12:00'), at('13:00'), () => undefined).next, at('14:00'))
})

test('다시 알림은 시작 후 간격마다 완료 전까지 울리고 정각은 삭제할 수 있다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const item = repo.add({ title: '회의', date, time: '14:00', reminders: [{ kind: 'repeat', minutes: 10 }] }, at('08:00'))
    assert.deepEqual(repo.schedules()[0].reminders, item.reminders)
    const first = reminderPlan([item], at('13:00'), at('14:00'), () => undefined)
    assert.deepEqual(first.due, [])
    assert.equal(first.next, at('14:10'))
    const second = reminderPlan([item], at('14:00'), at('14:10'), () => undefined)
    assert.equal(second.due.length, 1)
    assert.equal(second.next, at('14:20'))
    const later = reminderPlan([item], at('14:10'), at('16:00'), () => undefined)
    assert.equal(later.due.length, 1)
    assert.notEqual(later.due[0].key, second.due[0].key)
    const started = repo.add({ title: '이미 시작한 회의', date, time: '14:00', reminders: [{ kind: 'repeat', minutes: 10 }] }, at('14:05'))
    assert.equal(reminderPlan([started], at('14:05'), at('14:10'), () => undefined).due.length, 1)
    repo.mark(item.id, date, 'complete')
    assert.deepEqual(reminderPlan([item], at('16:00'), at('16:10'), () => 'complete').due, [])
  } finally { db.close() }
})

test('시간 없는 일정은 9시 기준으로 알리고 날짜가 지나야 완료를 묻는다', () => {
  const item = schedule({ time: null, reminders: [{ basis: 'start', daysBefore: 0, time: '08:00' }], createdAt: at('07:00') })
  assert.equal(reminderPlan([item], at('07:00'), at('07:00'), () => undefined).next, at('08:00'))
  assert.equal(checkTarget(item, at('23:59'), () => undefined), undefined)
  assert.equal(checkTarget(item, at('00:00', '2026-12-09'), () => undefined)?.date, date)
  const added = schedule({ time: null, reminders: [{ basis: 'start', daysBefore: 0, time: '08:00' }, { basis: 'start', daysBefore: 0, time: '08:50' }], createdAt: at('10:00') })
  assert.deepEqual(reminderPlan([added], at('10:00'), at('10:00'), () => undefined).due.map(row => row.kind), ['reminder', 'reminder'])
})

test('완료 확인은 가장 최근 미완료 회차 하나만 고르고 아직은 지난 일정에 남긴다', () => {
  const item = schedule({ repeat: 'daily', date: '2026-12-01' })
  assert.equal(checkTarget(item, at('13:00'), () => undefined)?.date, '2026-12-07')
  assert.equal(checkTarget(item, at('15:00'), day => day === date ? 'complete' : undefined)?.date, '2026-12-07')
  assert.equal(checkTarget(item, at('15:00'), day => day === date ? 'later' : undefined), undefined)
  assert.equal(checkTarget(item, at('15:00'), day => day === date ? 'deleted' : undefined)?.date, '2026-12-07')
})

test('지난 일정은 7일 경계로 나누고 이전 회차는 페이지로 읽는다', () => {
  const item = schedule()
  const onBoundary = occurrence(item, '2026-12-01')
  const olderItem = occurrence(item, '2026-11-30')
  assert.deepEqual(splitPast([onBoundary, olderItem], at('15:00')), { recent: [onBoundary], older: [olderItem] })
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const repeating = repo.add({ title: '반복', date: '2026-10-01', repeat: 'daily' }, at('08:00'))
    repo.mark(repeating.id, '2026-12-07', 'complete')
    repo.mark(repeating.id, '2026-12-06', 'later')
    repo.mark(repeating.id, '2026-12-05', 'deleted')
    const first = buildScheduleView(repo, 0, 1, at('15:00'))
    const second = buildScheduleView(repo, 1, 1, at('15:00'))
    assert.deepEqual(first.recent.slice(0, 3).map(row => [row.date, row.completed]),
      [['2026-12-07', true], ['2026-12-06', false], ['2026-12-04', false]])
    assert.equal(first.today[0].date, date)
    assert.equal(first.upcoming[0].date, '2026-12-09')
    assert.equal(first.older[0].date, '2026-11-30')
    assert.equal(second.older[0].date, '2026-11-29')
    assert.equal(first.more, true)
  } finally { db.close() }
})

test('예약기는 재시작 때 놓친 알림을 한 번만 보내고 가장 최근 회차만 묻는다', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at('15:00') })
  const db = openDb(':memory:')
  const repo = new ScheduleRepository(db)
  const sent: ScheduleNotice[] = []
  const service = new ScheduleScheduler(repo, notices => sent.push(...notices), () => {})
  try {
    assert.deepEqual(repo.settings(), DEFAULT_SCHEDULE_SETTINGS)
    const item = repo.add({ title: '회의', date: '2026-12-07', time: '14:00', repeat: 'daily', reminders: before(60, 10, 0) }, at('08:00', '2026-12-07'))
    repo.setCursor(at('12:00'))
    service.start()
    assert.deepEqual(sent.map(row => row.kind), ['reminder', 'reminder', 'reminder', 'check'])
    assert.equal(sent[0].items[0].title, '회의')
    assert.deepEqual(buildScheduleView(repo, 0, 0, at('15:00')).recent.map(row => row.completed), [false, false])
    service.stop()
    service.start()
    assert.equal(sent.length, 4)
    repo.mark(item.id, date, 'complete')
    service.refresh()
    assert.equal(sent.length, 4)
  } finally { service.stop(); db.close() }
})

test('미리 알림 기본값은 설정 값이고 명시한 선택을 보존한다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    repo.settings({ advance: 30 })
    for (const [input, expected] of [[undefined, before(30, 0)], [[], []], [before(60), before(60)]] as const) {
      const item = repo.add({ title: '야간 회의', date, time: '22:00', reminders: input }, at('08:00'))
      assert.deepEqual(repo.schedules().find(row => row.id === item.id)?.reminders, expected)
    }
    const item = repo.add({ title: '주간 회의', date, time: '10:00' }, at('08:00'))
    assert.deepEqual(item.reminders, before(30, 0))
    const advance = reminderPlan([item], at('08:00'), at('09:30'), () => undefined).due[0]
    assert.equal(noticeTitle(advance), '10:00 주간 회의 (30분 전)')
    assert.equal(noticeText(advance), '“주간 회의” 이 일정으로 대화를 시작할까요?')
  } finally { db.close() }
})

test('기존 아침 설정과 분 단위 미리 알림을 마이그레이션한다', () => {
  const db = new Database(':memory:')
  try {
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE schema_version (version INTEGER NOT NULL, applied_at INTEGER NOT NULL); INSERT INTO schema_version VALUES (21,0)')
    for (const migration of migrations.filter(row => row.version === 20 || row.version === 21)) db.exec(migration.sql)
    db.prepare('INSERT INTO settings VALUES (?,?)').run('schedule.settings', JSON.stringify({ morning: false, advance: 15, hidden: 'windows' }))
    db.prepare('INSERT INTO schedules(id,title,date,repeat,weekdays,advance,created_at) VALUES (?,?,?,?,?,?,?)').run('old', '이전 일정', date, 'once', '[]', 60, 0)
    db.prepare('INSERT INTO schedule_notices(key,date,payload,presented) VALUES (?,?,?,?)').run(`morning:${date}`, date, '{}', 1)
    migrate(db)
    const repo = new ScheduleRepository(db)
    assert.deepEqual(repo.settings(), { ...DEFAULT_SCHEDULE_SETTINGS, advance: 15 })
    assert.deepEqual(repo.schedules()[0].reminders, [{ basis: 'start', daysBefore: 0, time: '08:00' }])
    assert.equal(repo.hasNotice(`morning:${date}`), false)
  } finally { db.close() }
})

test('v28은 원본 백업을 남기고 기존 즐겨찾기와 완료·일정 기록을 보존한다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hanul-schedule-v28-'))
  const path = join(dir, 'han-ul.db')
  const db = new Database(path)
  try {
    db.pragma('foreign_keys = ON')
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE schema_version (version INTEGER NOT NULL, applied_at INTEGER NOT NULL); INSERT INTO schema_version VALUES (27,0)')
    for (const migration of migrations.filter(row => row.version >= 20 && row.version <= 27)) db.exec(migration.sql)
    db.prepare(`INSERT INTO favorites(id,title,form,content,conversation_id,created_at,position)
      VALUES ('favorite','즐겨찾기','method','내용','conversation',0,0)`).run()
    db.prepare(`INSERT INTO schedules(id,title,date,time,repeat,weekdays,advance,again,created_at,favorite_id,end_time)
      VALUES ('timed','회의',?,'14:00','once','[]',60,10,0,'favorite','15:00')`).run(date)
    db.prepare("INSERT INTO schedule_occurrence_states VALUES ('timed',?,'complete')").run(date)
    const oldItem = { ...occurrence(schedule({ id: 'timed' }), date), favoriteId: 'favorite' }
    db.prepare("INSERT INTO schedule_notices(key,schedule_id,date,payload) VALUES ('advance:timed','timed',?,?)")
      .run(date, JSON.stringify({ key: 'advance:timed', kind: 'advance', items: [oldItem] }))
    db.prepare(`INSERT INTO schedules(id,title,date,repeat,weekdays,advance,again,created_at)
      VALUES ('untimed','하루 일정',?,'once','[]',60,15,0)`).run(date)
    const oldUntimed = occurrence(schedule({ id: 'untimed', time: null, reminders: [] }), date)
    const oldKey = `advance:untimed:${date}`
    db.prepare('INSERT INTO schedule_notices(key,schedule_id,date,payload,presented) VALUES (?,?,?,?,1)')
      .run(oldKey, 'untimed', date, JSON.stringify({ key: oldKey, kind: 'advance', items: [oldUntimed] }))
    db.prepare('INSERT INTO schedule_notices(key,schedule_id,date,payload,presented) VALUES (?,?,?,NULL,1)')
      .run(`again:untimed:${date}`, 'untimed', date)
    migrate(db)
    const repo = new ScheduleRepository(db)
    const item = repo.schedules().find(row => row.id === 'timed')!
    assert.equal(item.time, '14:00')
    assert.equal(item.endTime, '15:00')
    assert.deepEqual(item.reminders, before(0, 10, 60))
    assert.ok(!('favoriteId' in item))
    assert.ok(!db.prepare('PRAGMA table_info(schedules)').all().some(row => (row as { name: string }).name === 'favorite_id'))
    assert.equal(repo.states().get(`timed:${date}`), 'complete')
    assert.ok(!('favoriteId' in repo.notices()[0].items[0]))
    const due = reminderPlan(repo.schedules().filter(row => row.id === 'untimed'), at('07:59'), at('08:45'), () => undefined).due
    assert.equal(due.length, 2)
    assert.ok(due.every(notice => repo.hasNotice(notice.key)))
    assert.deepEqual(repo.notices().filter(notice => notice.items[0].id === 'untimed').map(notice => notice.key), [due[0].key])
    assert.equal(repo.hasNotice(oldKey), false)
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM favorites WHERE id='favorite'").get() as { n: number }).n, 1)
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    const backups = readdirSync(dir).filter(name => /^han-ul\.db\.v27-.*\.bak$/.test(name))
    assert.equal(backups.length, 1)
    const backup = new Database(join(dir, backups[0]), { readonly: true })
    try {
      assert.equal((backup.prepare("SELECT favorite_id FROM schedules WHERE id='timed'").get() as { favorite_id: string }).favorite_id, 'favorite')
      assert.equal((backup.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v, 27)
    } finally { backup.close() }
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})

test('v29는 v28 백업을 남기고 시간 값과 일정 기록을 보존하며 timed 열을 제거한다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hanul-schedule-v29-'))
  const db = new Database(join(dir, 'han-ul.db'))
  try {
    db.pragma('foreign_keys = ON')
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE schema_version (version INTEGER NOT NULL, applied_at INTEGER NOT NULL); INSERT INTO schema_version VALUES (28,0)')
    for (const migration of migrations.filter(row => row.version >= 20 && row.version <= 28)) db.exec(migration.sql)
    db.prepare(`INSERT INTO schedules(id,title,date,time,end_time,timed,repeat,weekdays,created_at)
      VALUES ('meeting','회의',?,'14:00','15:00',0,'once','[]',0)`).run(date)
    db.prepare("INSERT INTO schedule_occurrence_states VALUES ('meeting',?,'complete')").run(date)
    db.prepare("INSERT INTO schedule_notices(key,schedule_id,date) VALUES ('notice','meeting',?)").run(date)
    assert.equal(migrate(db), 31)
    assert.ok(!db.prepare('PRAGMA table_info(schedules)').all().some(row => (row as { name: string }).name === 'timed'))
    const repo = new ScheduleRepository(db)
    assert.equal(repo.schedules()[0].time, '14:00')
    assert.equal(repo.schedules()[0].endTime, '15:00')
    assert.equal(repo.states().get(`meeting:${date}`), 'complete')
    assert.ok(repo.hasNotice('notice'))
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    const backups = readdirSync(dir).filter(name => /^han-ul\.db\.v28-.*\.bak$/.test(name))
    assert.equal(backups.length, 1)
    const backup = new Database(join(dir, backups[0]), { readonly: true })
    try {
      assert.deepEqual(backup.prepare("SELECT time,timed FROM schedules WHERE id='meeting'").get(), { time: '14:00', timed: 0 })
      assert.equal((backup.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v, 28)
    } finally { backup.close() }
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})

test('v30은 기존 시간 알림 값과 발송 기록을 옮기고 v29 백업을 보존한다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hanul-schedule-v30-'))
  const db = new Database(join(dir, 'han-ul.db'))
  try {
    db.pragma('foreign_keys = ON')
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE schema_version (version INTEGER NOT NULL, applied_at INTEGER NOT NULL); INSERT INTO schema_version VALUES (29,0)')
    for (const migration of migrations.filter(row => row.version >= 20 && row.version <= 29)) db.exec(migration.sql)
    db.prepare(`INSERT INTO schedules(id,title,date,time,repeat,weekdays,advance,again,created_at)
      VALUES ('meeting','회의',?,'14:00','once','[]',60,10,0)`).run(date)
    const key = `advance:meeting:${date}`
    db.prepare('INSERT INTO schedule_notices(key,schedule_id,date,payload,presented) VALUES (?,?,?,?,1)')
      .run(key, 'meeting', date, JSON.stringify({ key, kind: 'advance', items: [{ ...occurrence(schedule({ id: 'meeting' }), date), advance: 60, again: 10 }] }))
    assert.equal(migrate(db), 31)
    const columns = db.prepare('PRAGMA table_info(schedules)').all() as { name: string }[]
    assert.ok(!columns.some(row => ['advance', 'again'].includes(row.name)))
    const repo = new ScheduleRepository(db)
    assert.deepEqual(repo.schedules()[0].reminders, before(0, 10, 60))
    assert.equal(repo.notices()[0].key, `reminder:meeting:${date}:before:60`)
    assert.deepEqual(repo.notices()[0].reminder, { kind: 'before', minutes: 60 })
    assert.ok(!('advance' in repo.notices()[0].items[0]))
    assert.deepEqual(repo.notices(true), [])
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    const backups = readdirSync(dir).filter(name => /^han-ul\.db\.v29-.*\.bak$/.test(name))
    assert.equal(backups.length, 1)
    const backup = new Database(join(dir, backups[0]), { readonly: true })
    try { assert.deepEqual(backup.prepare("SELECT advance,again FROM schedules WHERE id='meeting'").get(), { advance: 60, again: 10 }) }
    finally { backup.close() }
  } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
})

test('일정 도구는 리드가 쓰고 워커 목록에는 없다', () => {
  for (const name of ['add_schedule', 'list_schedules', 'start_schedule', 'complete_schedule', 'search_schedules', 'change_schedule', 'mark_schedule', 'drop_schedule']) {
    assert.ok(leadTools.some(tool => tool.name === name))
    assert.ok(!workerTools.some(tool => tool.name === name))
  }
  const start = leadTools.find(tool => tool.name === 'start_schedule')!
  assert.deepEqual(start.inputSchema.required, ['id', 'date'])
  assert.match(start.description, /alert room.*Ask if unclear or before switching/)
  assert.match(leadTools.find(tool => tool.name === 'complete_schedule')!.description, /wait for agreement.*explicitly requests/)
  for (const name of ['add_schedule', 'change_schedule']) {
    const properties = leadTools.find(tool => tool.name === name)?.inputSchema.properties as Record<string, unknown>
    assert.ok(properties.endDate)
    assert.ok(!properties.timed)
    assert.ok(properties.reminders)
    assert.ok(!properties.advance && !properties.again)
    assert.ok(!properties.favoriteId)
  }
})

test('기간 업무 기본 알림과 사용자 지정 알림을 저장하고 기간에 표시한다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    repo.settings({ summaryTimes: ['08:30', '13:00'] })
    const endDate = '2026-12-11'
    const item = repo.add({ title: '기간 업무', date, endDate }, at('07:00'))
    assert.deepEqual(item.reminders, [
      { basis: 'start', daysBefore: 0, time: '08:30' },
      { basis: 'end', daysBefore: 1, time: '08:30' },
      { basis: 'end', daysBefore: 0, time: '08:30' }
    ])
    assert.equal(repo.schedules()[0].endDate, endDate)
    const day = '2026-12-09'
    const now = at('12:00', day)
    const panel = readSchedulePanel(repo, day, '2026-12-01', false, now)
    assert.equal(panel.selected[0].date, date)
    assert.equal(panel.selected[0].endDate, endDate)
    assert.equal(panel.ongoing?.[0].daysRemaining, 2)
    assert.equal(buildScheduleView(repo, 0, 0, now).ongoing?.[0].id, item.id)
    assert.equal(summaryItems(repo.schedules(), repo.states(), now)[0].daysRemaining, 2)
    assert.deepEqual(checkScheduleOverlaps(repo, day, '10:00', '11:00'), [])
    const due = reminderPlan(repo.schedules(), at('08:00', '2026-12-10'), at('08:30', '2026-12-10'), () => undefined)
    assert.equal(due.due[0].items[0].id, item.id)
    const afterEnd = at('09:00', '2026-12-12')
    assert.equal(readSchedulePanel(repo, '2026-12-12', '2026-12-01', false, afterEnd).past[0].id, item.id)
    repo.mark(item.id, date, 'complete')
    assert.equal(summaryItems(repo.schedules(), repo.states(), now).length, 0)
    assert.equal(readSchedulePanel(repo, day, '2026-12-01', false, now).ongoing?.length, 0)
    const custom = [{ basis: 'end', daysBefore: 2, time: '11:15' }] as const
    const edited = repo.change(item.id, date, { title: item.title, date, endDate, reminders: custom })
    assert.deepEqual(edited.reminders, custom)
    assert.deepEqual(repo.schedules()[0].reminders, custom)
  } finally { db.close() }
})

test('시간 없는 하루 일정은 아침 알림 하나, 날짜 없는 반복은 오늘부터 시작한다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const item = repo.add({ title: '반복 확인', repeat: 'weekly' }, at('07:00'))
    assert.equal(item.date, date)
    assert.deepEqual(item.weekdays, [2])
    assert.deepEqual(item.reminders, [{ basis: 'start', daysBefore: 0, time: '09:00' }])
    const none = repo.add({ title: '알림 없음', date, reminders: [] }, at('07:00'))
    assert.deepEqual(none.reminders, [])
  } finally { db.close() }
})

test('날짜 없는 할 일을 내용으로 찾고 완료를 되돌릴 수 있다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const item = repo.add({ title: '정산', notes: '미지급 비용 확인' })
    assert.equal(item.date, '')
    assert.equal(readSchedulePanel(repo, date, '2026-12-01').unscheduled[0].id, item.id)
    assert.equal(searchScheduleRecords(repo, '미지급 비용')[0].notes, '미지급 비용 확인')
    repo.mark(item.id, '', 'complete')
    assert.equal(searchScheduleRecords(repo, '정산')[0].completed, true)
    repo.mark(item.id, '', 'pending')
    assert.equal(searchScheduleRecords(repo, '정산')[0].completed, false)
  } finally { db.close() }
})

test('회차 취소는 달력에 남고 드롭은 다음 회차와 알림을 중단한다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const item = repo.add({ title: '격주 회의', date, repeat: 'weekly', interval: 2, weekdays: [2, 4] }, at('08:00'))
    assert.equal(occursOn(item, '2026-12-10'), true)
    assert.equal(occursOn(item, '2026-12-17'), false)
    assert.equal(occursOn(item, '2026-12-24'), true)
    repo.mark(item.id, date, 'cancelled')
    assert.equal(readSchedulePanel(repo, date, '2026-12-01', false, at('12:00')).selected[0].status, 'cancelled')
    assert.equal(reminderPlan(repo.schedules(), at('08:00'), at('12:00'), (_, day) => repo.states().get(item.id + ':' + day)).checks.length, 0)
    repo.drop(item.id, at('12:00', '2026-12-11'))
    assert.equal(searchScheduleRecords(repo, '드롭됨')[0].status, 'dropped')
    assert.equal(occursOn(repo.schedules()[0], '2026-12-24'), false)
  } finally { db.close() }
})

test('매월 말일·마지막 평일과 주말 건너뛰기를 계산한다', () => {
  const item = schedule({ date: '2026-01-01', repeat: 'monthly' })
  assert.equal(occursOn({ ...item, monthRule: 'lastDay' }, '2026-02-28'), true)
  assert.equal(occursOn({ ...item, monthRule: 'lastWeekday' }, '2026-02-27'), true)
  assert.equal(occursOn({ ...item, monthRule: 'lastDay', weekend: 'skip' }, '2026-02-28'), false)
  assert.equal(occursOn({ ...item, monthRule: 'lastDay', weekend: 'next' }, '2026-03-02'), true)
})

test('날짜 없이 연기하면 할 일로 이동하고 일주일이 넘은 일정은 확인 알림만 멈춘다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const item = repo.add({ title: '연기할 일정', date, notes: '자료 준비' }, at('08:00'))
    assert.equal(repo.change(item.id, date, { title: item.title, notes: item.notes }).id, item.id)
    const old = repo.add({ title: '지난 일정', date: '2026-11-20' }, at('08:00', '2026-11-19'))
    assert.equal(checkTarget(old, at('12:00'), () => undefined), undefined)
    const page = readSchedulePanel(repo, date, '2026-12-01', true, at('12:00'))
    assert.equal(page.unscheduled[0].notes, '자료 준비')
    assert.equal(page.past.find(row => row.id === old.id)?.completed, false)
  } finally { db.close() }
})

test('마지막 주 전체는 하나의 회차이며 다음 달에 걸쳐도 같은 완료 기록을 쓴다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const item = repo.add({ title: '월말 정산', date: '2026-01-01', repeat: 'monthly', monthRule: 'lastWeek' })
    assert.deepEqual([...occurrenceDays(item, '2026-12-25', '2027-01-03')], ['2026-12-28'])
    const before = readSchedulePanel(repo, '2027-01-02', '2027-01-01', false, at('12:00', '2027-01-02'))
    assert.equal(before.selected[0].date, '2026-12-28')
    assert.equal(before.selected[0].endDate, '2027-01-03')
    repo.mark(item.id, before.selected[0].date, 'complete')
    assert.equal(readSchedulePanel(repo, '2027-01-03', '2027-01-01').selected[0].completed, true)
  } finally { db.close() }
})

test('반복 일정 드롭은 선택한 날짜에 남고 기존 회차의 완료 기록을 보존한다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const item = repo.add({ title: '일일 확인', date: '2026-12-01', repeat: 'daily' })
    repo.mark(item.id, '2026-12-07', 'complete')
    repo.drop(item.id, at('12:00'), date)
    const current = readSchedulePanel(repo, date, '2026-12-01', false, at('12:00'))
    assert.equal(current.selected[0].status, 'dropped')
    assert.equal(current.upcoming.length, 0)
    assert.equal(readSchedulePanel(repo, '2026-12-07', '2026-12-01', false, at('12:00')).selected[0].completed, true)
  } finally { db.close() }
})

test('공휴일은 국가·연도로 함께 조회하고 오프라인에서 저장된 결과를 읽는다', async () => {
  const db = openDb(':memory:')
  try {
    const calls: string[] = []
    const fetchOnline: typeof fetch = async url => {
      calls.push(String(url))
      return Response.json([
        { date: '2026-01-01', countryCode: 'KR', global: true, localName: '새해', types: ['Public'] },
        { date: '2026-01-02', countryCode: 'KR', global: false, localName: '지역 휴일', types: ['Public'] },
        { date: '2026-01-03', countryCode: 'KR', global: true, localName: '기념일', types: ['Observance'] }
      ])
    }
    const online = new ScheduleHolidays(db, fetchOnline)
    const expected = { '2026-01-01': '새해' }
    assert.deepEqual(await Promise.all([online.read('KR', 2026, 1), online.read('KR', 2026, 1)]), [expected, expected])
    assert.deepEqual(calls, ['https://date.nager.at/api/v3/PublicHolidays/2026/KR'])
    let retries = 0
    const offline = new ScheduleHolidays(db, async () => { retries++; throw new Error('offline') })
    assert.deepEqual(await offline.read('KR', 2026, 1000), expected)
    assert.equal(retries, 0)
    assert.deepEqual(await offline.read('KR', 2026, 90_000_000), expected)
    assert.deepEqual(await offline.read('KR', 2026, 90_000_001), expected)
    assert.equal(retries, 1)
    assert.deepEqual(await offline.read('US', 2026, 90_000_001), {})
    assert.deepEqual(await offline.read('', 2026), {})
  } finally { db.close() }
})

test('예정 일정과 미완료 기록의 표시 기간을 따로 저장한다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    repo.settings({ upcomingDays: 2, pastDays: 1, showUpcoming: false, notifications: false })
    repo.add({ title: '가까운 일정', date: '2026-12-10' })
    repo.add({ title: '먼 일정', date: '2026-12-11' })
    repo.add({ title: '지난 일정', date: '2026-12-06' })
    const panel = readSchedulePanel(repo, date, '2026-12-01', false, at('12:00'))
    assert.deepEqual(panel.upcoming.map(item => item.title), ['가까운 일정'])
    assert.equal(panel.past.length, 0)
    assert.equal(panel.olderPending, 1)
    assert.equal(panel.settings.showUpcoming, false)
    assert.equal(panel.settings.notifications, false)
  } finally { db.close() }
})

test('모음과 패널은 지난 반복 회차를 묶고 진행·오늘·할 일을 한 번씩 센다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const rooms = new MessengerRooms(db)
    const now = at('12:00')
    const daily = repo.add({ title: '반복', date: '2026-11-28', repeat: 'daily' }, now)
    const task = repo.add({ title: '할 일', date: '' }, now)
    const future = repo.add({ title: '예정', date: '2026-12-10' }, now)
    repo.add({ title: '기간', date: '2026-12-05', endDate: '2026-12-09' }, now)
    const panel = () => readSchedulePanel(repo, '2026-12-10', '2026-12-01', false, now, id => id === 'waiting')
    const summary = () => summaryItems(repo.schedules(), repo.states(), now, repo.settings(), repo.progress())
    assert.equal(panel().total, 4)
    assert.equal(panel().total, summary().length)
    assert.equal(panel().red, true)
    assert.deepEqual(panel().past.map(row => [row.date, row.overdueCount]), [['2026-12-07', 10]])
    assert.equal(panel().todayItems[0].id, daily.id)
    assert.equal(panel().unscheduled[0].id, task.id)
    repo.settings({ showPast: false })
    assert.equal(panel().red, false)
    assert.equal(summary().length, 3)
    const room = rooms.start('p', { scheduleId: future.id, date: future.date, title: future.title, body: '' })
    rooms.attach(room, 'waiting')
    assert.equal(panel().red, true)
    assert.equal(panel().ongoing?.length, 2)
    assert.equal(panel().total, summary().length)
    assert.ok(!panel().upcoming.some(item => item.id === future.id))
    repo.mark(future.id, future.date, 'cancelled')
    assert.equal(panel().red, false)
    for (const item of [daily, task]) rooms.start('p', { scheduleId: item.id, date: item.date, title: item.title, body: '' })
    assert.equal(panel().unscheduled.length, 0)
    repo.drop(daily.id, now)
    repo.mark(task.id, '', 'deleted')
    assert.equal(repo.progress().size, 0)
  } finally { db.close() }
})

test('v31은 기존 대화가 있는 일정 방만 진행 중으로 연결하고 모든 알림을 유지한다', () => {
  const db = new Database(':memory:')
  try {
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE schema_version (version INTEGER NOT NULL, applied_at INTEGER NOT NULL); INSERT INTO schema_version VALUES (30,0)')
    for (const migration of migrations.filter(row => row.version >= 20 && row.version <= 30)) db.exec(migration.sql)
    db.exec(`INSERT INTO schedules(id,title,date,repeat,weekdays,created_at) VALUES ('s','일정','2026-12-08','daily','[]',0);
      INSERT INTO messenger_rooms(id,kind,project_id,conversation_id,schedule_id,created_at,last_active_at)
        VALUES ('work','schedule','p','chat','s',0,0),('idle','schedule','p',NULL,'s',0,0);
      INSERT INTO messenger_alerts(id,room_id,schedule_id,schedule_date,title,body,created_at)
        VALUES ('a','work','s','2026-12-08','원본','본문',0),('b','idle','s','2026-12-09','다음','본문',0);`)
    assert.equal(migrate(db), 31)
    const rooms = new MessengerRooms(db)
    assert.equal(rooms.room('work').conversationId, 'chat')
    assert.equal(rooms.alerts('work')[0].workRoomId, 'work')
    assert.equal(rooms.alerts('work')[0].title, '원본')
    assert.equal(rooms.alerts('idle')[0].started, false)
    assert.deepEqual(db.pragma('foreign_key_check'), [])
  } finally { db.close() }
})

test('시작한 반복 회차를 옮기면 새 일정에 진행 기록과 방이 이어진다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const rooms = new MessengerRooms(db)
    const daily = repo.add({ title: '반복', date, repeat: 'daily' })
    const room = rooms.start('p', { scheduleId: daily.id, date, title: daily.title, body: '' })
    rooms.attach(room, 'chat')
    const next = repo.change(daily.id, date, { title: '변경', date: '2026-12-11' })
    assert.notEqual(next.id, daily.id)
    assert.deepEqual([...repo.progress().values()].map(p => [p.id, p.date, p.roomId, p.conversationId]), [[next.id, next.date, room, 'chat']])
    assert.equal(rooms.room(room).scheduleId, next.id)
    assert.equal(rooms.room(room).scheduleDate, next.date)
    const panel = (active: boolean) => readSchedulePanel(repo, date, '2026-12-01', false, at('12:00'), () => false, id => active && id === 'chat')
    assert.equal(panel(true).ongoing![0].working, true)
    assert.equal(panel(false).ongoing![0].working, false)
  } finally { db.close() }
})

test('기간 밖에만 밀린 일정은 한 번 세고 전체 보기에서만 합계에 넣는다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    repo.settings({ pastDays: 1 })
    repo.add({ title: '매주', date: '2026-11-04', repeat: 'weekly', weekdays: [3] })
    repo.add({ title: '매일', date: '2026-12-04', repeat: 'daily' })
    for (const all of [false, true]) {
      const p = readSchedulePanel(repo, date, '2026-12-01', all, at('12:00'))
      assert.equal(p.olderPending, 1)
      assert.deepEqual(p.past.map(row => row.overdueCount), all ? [4, 5] : [4])
      assert.equal(p.total, p.past.length + p.todayItems.length + p.ongoing!.length + p.unscheduled.length)
    }
  } finally { db.close() }
})

test('완료한 반복 회차를 바꿔도 완료가 이어지고, 완료하지 않은 회차는 그대로다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new ScheduleRepository(db)
    const daily = repo.add({ title: '반복', date, repeat: 'daily' })
    const other = repo.add({ title: '반복 2', date, repeat: 'daily' })
    repo.mark(daily.id, date, 'complete')
    const next = repo.change(daily.id, date, { title: '변경', date: '2026-12-11' })
    const open = repo.change(other.id, date, { title: '변경 2', date: '2026-12-11' })
    assert.deepEqual(db.prepare('SELECT schedule_id AS id, date, state FROM schedule_occurrence_states WHERE schedule_id IN (?,?,?) ORDER BY state').all(daily.id, next.id, open.id),
      [{ id: daily.id, date, state: 'cancelled' }, { id: next.id, date: '2026-12-11', state: 'complete' }])
    // 새 규칙에 그 날짜의 회차가 없어도 수정은 저장된다(2026-12-10은 목요일, 새 규칙은 화요일)
    for (const repeat of ['daily', 'once'] as const) {
      const item = repo.add({ title: repeat, date: '2026-12-10', repeat })
      repo.mark(item.id, '2026-12-10', 'complete')
      const weekly = repo.change(item.id, '2026-12-10', { title: '화요일', date: '2026-12-10', repeat: 'weekly', weekdays: [2] })
      assert.equal(weekly.repeat, 'weekly')
      assert.equal(db.prepare("SELECT 1 FROM schedule_occurrence_states WHERE schedule_id=? AND state='complete'").get(weekly.id), undefined)
    }
  } finally { db.close() }
})

test('모음 안내는 설정한 시각마다 예약된 안내로, 앱 시작은 아닌 것으로 알린다', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at('10:00') })
  const db = openDb(':memory:')
  const repo = new ScheduleRepository(db)
  const sent: [string, boolean][] = []
  const service = new ScheduleScheduler(repo, () => {}, () => {}, (_, now, scheduled) => sent.push([new Date(now).toTimeString().slice(0, 5), scheduled]))
  try {
    repo.add({ title: '할 일' }, at('09:30'))
    repo.setCursor(at('09:59'))
    service.start()
    for (let minute = 0; minute < 8 * 60; minute++) t.mock.timers.tick(60_000)
    assert.deepEqual(sent, [['10:00', false], ['13:00', true], ['17:00', true]])
  } finally { service.stop(); db.close() }
})
