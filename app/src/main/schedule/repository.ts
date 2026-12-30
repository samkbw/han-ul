import { t } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { DEFAULT_SCHEDULE_SETTINGS, SCHEDULE_NOTICE_KINDS, defaultScheduleReminders, validScheduleTime, type Schedule, type RecurrenceOptions, type ScheduleNotice, type ScheduleSettings, type ScheduleReminder } from '../../shared/schedule'
import { completeRoom } from '../messenger/rooms'
import { logOpSync } from '../log'
import type { DB } from '../store/db'
import { readSetting, saveSetting } from '../store/settings'
import { dayDistance, localDay, occurrenceDays, occurrenceKey, occursOn, shiftDay, validDay, weekday } from './occurrences'

export type OccurrenceState = 'complete' | 'later' | 'deleted' | 'cancelled'
const validAdvance = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10080)

export class ScheduleRepository {
  constructor(readonly db: DB) {}

  settings(patch?: Partial<ScheduleSettings>): ScheduleSettings {
    // 예전 버전이 남긴 업무 준비·마무리·창이 숨어 있을 때 설정 값은 읽지 않는다(저장 값은 지우지 않음).
    const stored = JSON.parse(readSetting(this.db, 'schedule.settings') ?? '{}') as Partial<ScheduleSettings>
    const saved: ScheduleSettings = {
      ...(Array.isArray(stored.summaryTimes) && stored.summaryTimes.every(validScheduleTime) ? { summaryTimes: [...new Set(stored.summaryTimes)].sort() } : {}),
      advance: stored.advance === undefined ? DEFAULT_SCHEDULE_SETTINGS.advance : stored.advance
    }
    for (const key of ['upcomingDays', 'pastDays'] as const) {
      const value = stored[key]
      if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 90) saved[key] = value
    }
    for (const key of ['showUpcoming', 'showPast', 'notifications', 'defaultNotifications'] as const) {
      if (typeof stored[key] === 'boolean') saved[key] = stored[key]
    }
    if (patch === undefined) return saved
    return logOpSync('schedule', '알림 설정 저장', () => {
      const next: ScheduleSettings = { ...saved, advance: patch.advance === undefined ? saved.advance : patch.advance }
      for (const key of ['upcomingDays', 'pastDays'] as const) {
        const value = patch[key]
        if (value === undefined) continue
        if (!Number.isInteger(value) || value < 1 || value > 90) throw new Error(t('schedule:invalidPeriod'))
        next[key] = value
      }
      for (const key of ['showUpcoming', 'showPast', 'notifications', 'defaultNotifications'] as const) {
        const value = patch[key]
        if (value === undefined) continue
        if (typeof value !== 'boolean') throw new Error(t('schedule:invalidDisplay'))
        next[key] = value
      }
      if (patch.summaryTimes !== undefined) {
        if (!Array.isArray(patch.summaryTimes) || patch.summaryTimes.length > 1440 || !patch.summaryTimes.every(validScheduleTime)) throw new Error(t('schedule:invalidSummary'))
        next.summaryTimes = [...new Set(patch.summaryTimes)].sort()
      }
      if (!validAdvance(next.advance)) {
        throw new Error(t('schedule:invalidAlerts'))
      }
      saveSetting(this.db, 'schedule.settings', JSON.stringify(next))
      return next
    })
  }

  add(input: unknown, now = Date.now(), existing?: Schedule): Schedule {
    return logOpSync('schedule', '일정 등록', () => {
      if (!input || typeof input !== 'object') throw new Error(t('schedule:inputRequired'))
      const { title, date: requestedDate = '', notes = '', time: requestedTime = null, endTime: requestedEndTime, endDate: requestedEndDate, reminders: requestedReminders, repeat = 'once', weekdays,
        interval = 1, monthRule = 'date', monthDay, weekend = 'keep' } = input as Record<string, unknown>
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 200 || (requestedDate !== '' && !validDay(requestedDate))) throw new Error(t('schedule:invalidTitleDate'))
      const date = requestedDate || (repeat !== 'once' ? localDay(now) : '')
      if (typeof notes !== 'string' || notes.length > 20000) throw new Error(t('schedule:invalidContent'))
      const time = requestedTime === '' ? null : requestedTime
      const timed = time !== null
      if (timed && (!date || !validScheduleTime(time))) throw new Error(t('schedule:invalidStart'))
      let endDate: string | undefined
      if (requestedEndDate !== undefined && requestedEndDate !== '' && requestedEndDate !== null) {
        if (!validDay(requestedEndDate) || !date || requestedEndDate < date) throw new Error(t('schedule:endBeforeStart'))
        endDate = requestedEndDate
      }
      let endTime = timed ? requestedEndTime === '' ? null : requestedEndTime : null
      if (timed && validScheduleTime(time) && endTime === undefined) {
        const minutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) + 60
        endTime = `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${time.slice(3)}`
        if (minutes >= 1440 && (!endDate || endDate === date)) endDate = shiftDay(date, 1)
      }
      if (interval !== 1 && interval !== 2 || !['date', 'lastDay', 'lastWeekday', 'lastWeek'].includes(String(monthRule)) ||
        !['keep', 'skip', 'previous', 'next'].includes(String(weekend)) ||
        (monthDay !== undefined && (typeof monthDay !== 'number' || !Number.isInteger(monthDay) || monthDay < 1 || monthDay > 31))) {
        throw new Error(t('schedule:invalidRepeat'))
      }
      if (time !== null && !validScheduleTime(time)) throw new Error(t('schedule:invalidTime'))
      if (endTime !== null && (!validScheduleTime(endTime) || !time || (!endDate || endDate === date) && endTime <= time)) throw new Error(t('schedule:endTime'))
      const defaults = this.settings()
      const notifications = (input as Record<string, unknown>).notifications
      if (notifications !== undefined && typeof notifications !== 'boolean') throw new Error(t('schedule:invalidAlerts'))
      const enabled = notifications ?? existing?.notifications ?? (defaults.defaultNotifications !== false)
      if (repeat !== 'once' && repeat !== 'daily' && repeat !== 'weekly' && repeat !== 'monthly') throw new Error(t('schedule:chooseRepeat'))
      const days = repeat === 'weekly' ? weekdays ?? [weekday(date)] : repeat === 'monthly' && monthRule === 'lastWeek' ? weekdays ?? [] : []
      if (!Array.isArray(days) || !days.length && repeat === 'weekly' || days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) {
        throw new Error(t('schedule:chooseDays'))
      }
      const period = endDate ? endDate > date : repeat === 'monthly' && monthRule === 'lastWeek' && !days.length
      const reminders = requestedReminders ?? defaultScheduleReminders(date, timed, period, defaults)
      if (!Array.isArray(reminders) || (!date && reminders.length) || reminders.some(reminder => !reminder || typeof reminder !== 'object' ||
        (timed ? !['before', 'repeat'].includes(reminder.kind) || !validAdvance(reminder.minutes) || reminder.minutes === null || (reminder.kind === 'repeat' && reminder.minutes === 0)
          : !['start', 'end'].includes(reminder.basis) || !Number.isSafeInteger(reminder.daysBefore) || reminder.daysBefore < 0 ||
            reminder.daysBefore > dayDistance('1000-01-01', reminder.basis === 'end' ? endDate ?? date : date) || !validScheduleTime(reminder.time)))) throw new Error(t('schedule:invalidReminder'))
      const cleanReminders: ScheduleReminder[] = reminders.map(reminder => timed
        ? { kind: reminder.kind, minutes: reminder.minutes }
        : { basis: reminder.basis, daysBefore: reminder.daysBefore, time: reminder.time })
      if (new Set(cleanReminders.map(reminder => JSON.stringify(reminder))).size !== cleanReminders.length ||
        cleanReminders.filter(reminder => 'kind' in reminder && reminder.kind === 'repeat').length > 1) throw new Error(t('schedule:duplicateReminder'))
      const recurrence = { interval, monthRule, monthDay, weekend } as RecurrenceOptions
      const item: Schedule = { id: existing?.id ?? randomUUID(), title: title.trim(), date, notes, time, endTime, endDate, reminders: cleanReminders, repeat,
        weekdays: [...new Set<number>(days)], createdAt: existing?.createdAt ?? now, notifications: enabled, ...recurrence }
      const values = [item.title, item.date, item.time, item.repeat, JSON.stringify(item.weekdays), item.createdAt, notes, JSON.stringify(recurrence), Number(enabled), endTime, endDate ?? null, JSON.stringify(cleanReminders), item.id]
      if (existing) {
        this.db.prepare('UPDATE schedules SET title=?,date=?,time=?,repeat=?,weekdays=?,created_at=?,notes=?,recurrence=?,notifications=?,end_time=?,end_date=?,reminders=? WHERE id=?').run(...values)
      } else {
        this.db.prepare('INSERT INTO schedules(title,date,time,repeat,weekdays,created_at,notes,recurrence,notifications,end_time,end_date,reminders,id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...values)
      }
      return item
    })
  }

  setNotifications(id: string, enabled: boolean): boolean {
    if (typeof enabled !== 'boolean') throw new Error(t('schedule:invalidAlerts'))
    return logOpSync('schedule', `일정 알림 변경 id=${id} enabled=${enabled}`, () => this.db.transaction(() => {
      const result = this.db.prepare('UPDATE schedules SET notifications=? WHERE id=? AND dropped_at IS NULL').run(Number(enabled), id)
      if (!result.changes) throw new Error(t('schedule:missingAlertEvent'))
      if (!enabled) this.db.prepare('UPDATE schedule_notices SET payload=NULL WHERE schedule_id=? AND payload IS NOT NULL').run(id)
      return enabled
    })())
  }

  schedules(): Schedule[] {
    // advance_at_wrap_up 열(예전 '업무 마무리 때' 알림)은 더 쓰지 않는다. 그 일정은 미리 알림 없음으로 읽힌다.
    const rows = this.db.prepare('SELECT id,title,date,time,repeat,weekdays,created_at AS createdAt,notes,recurrence,notifications,end_time AS endTime,end_date AS endDate,reminders,dropped_at AS droppedAt,dropped_occurrence AS droppedOccurrence FROM schedules').all() as
      (Omit<Schedule, 'weekdays' | 'notifications' | 'reminders' | 'endDate'> & { weekdays: string; recurrence: string; notifications: number; reminders: string; endDate: string | null })[]
    return rows.map(({ recurrence, ...row }) => ({ ...row, endDate: row.endDate ?? undefined, reminders: JSON.parse(row.reminders) as ScheduleReminder[], notifications: row.notifications === 1, ...JSON.parse(recurrence) as RecurrenceOptions, weekdays: JSON.parse(row.weekdays) as number[] }))
  }

  change(id: string, date: string, input: unknown): Schedule {
    return this.db.transaction(() => {
      const item = this.schedules().find(row => row.id === id)
      if (!item || !occursOn(item, date) || item.droppedAt) throw new Error(t('schedule:missingEditEvent'))
      const recurring = item.repeat !== 'once'
      const completed = this.states().get(occurrenceKey(id, date)) === 'complete'
      const next = recurring
        ? this.add(input && typeof input === 'object' ? { notifications: item.notifications, ...input } : input)
        : this.add(input, Date.now(), item)
      this.db.prepare('UPDATE schedule_progress SET schedule_id=?,date=? WHERE schedule_id=? AND date=?').run(next.id, next.date, id, date)
      this.db.prepare(`UPDATE messenger_rooms SET schedule_id=?,schedule_date=?,title=?
        WHERE id=(SELECT room_id FROM schedule_progress WHERE schedule_id=? AND date=?)`).run(next.id, next.date, next.title, next.id, next.date)
      // 새 반복 규칙에 그 날짜의 회차가 없으면 이어받을 완료도 없다
      if (recurring) {
        this.mark(id, date, 'cancelled')
        if (completed && occursOn(next, next.date)) this.mark(next.id, next.date, 'complete')
        return next
      }
      this.db.prepare('DELETE FROM schedule_occurrence_states WHERE schedule_id=?').run(id)
      this.db.prepare('DELETE FROM schedule_notices WHERE schedule_id=?').run(id)
      if (completed && occursOn(next, next.date)) this.mark(id, next.date, 'complete')
      return next
    })()
  }

  drop(id: string, now = Date.now(), date?: string): void {
    logOpSync('schedule', '일정 드롭', () => this.db.transaction(() => {
      const item = this.schedules().find(row => row.id === id)
      if (!item || item.droppedAt || date !== undefined && !occursOn(item, date)) throw new Error(t('schedule:missingDropEvent'))
      const today = localDay(now)
      const next = occurrenceDays(item, today, shiftDay(today, 62)).next().value
      this.db.prepare('DELETE FROM schedule_progress WHERE schedule_id=?').run(id)
      this.db.prepare('UPDATE schedules SET dropped_at=?,dropped_occurrence=? WHERE id=?').run(today, date ?? next ?? item.date, id)
      this.db.prepare('UPDATE schedule_notices SET payload=NULL WHERE schedule_id=?').run(id)
    })())
  }

  progress(waiting: (id: string) => boolean = () => false, working: (id: string) => boolean = () => false) {
    const rows = this.db.prepare(`SELECT p.schedule_id AS id,p.date,p.room_id AS roomId,r.conversation_id AS conversationId
      FROM schedule_progress p LEFT JOIN messenger_rooms r ON r.id=p.room_id`).all() as
      { id: string; date: string; roomId: string | null; conversationId: string | null }[]
    return new Map(rows.map(row => [occurrenceKey(row.id, row.date), { ...row, started: true,
      waiting: !!row.conversationId && waiting(row.conversationId), working: !!row.conversationId && working(row.conversationId) }]))
  }

  states(): Map<string, OccurrenceState> {
    const rows = this.db.prepare('SELECT schedule_id AS id,date,state FROM schedule_occurrence_states').all() as
      { id: string; date: string; state: OccurrenceState }[]
    return new Map(rows.map(row => [occurrenceKey(row.id, row.date), row.state]))
  }

  mark(id: string, date: string, state: OccurrenceState | 'pending', now = Date.now()): void {
    logOpSync('schedule', '일정 회차 상태 저장', () => {
      if (!['complete', 'later', 'deleted', 'cancelled', 'pending'].includes(state)) throw new Error(t('schedule:invalidStatus'))
      const item = this.schedules().find(item => item.id === id)
      if (!item || (!occursOn(item, date) && !(state === 'deleted' && item.droppedAt && (item.droppedOccurrence ?? item.date) === date))) throw new Error(t('schedule:missingOccurrence'))
      this.db.transaction(() => {
        if (state === 'deleted' && (item.repeat === 'once' || item.droppedAt && item.date === date)) {
          this.db.prepare('DELETE FROM schedules WHERE id=?').run(id)
          return
        }
        const previous = this.db.prepare('SELECT state FROM schedule_occurrence_states WHERE schedule_id=? AND date=?').get(id, date) as { state: OccurrenceState } | undefined
        if (previous?.state === 'deleted' || (previous?.state === 'complete' && state === 'later')) return
        if (state !== 'later' && state !== 'pending') {
          const work = this.db.prepare('DELETE FROM schedule_progress WHERE schedule_id=? AND date=? RETURNING room_id AS roomId')
            .get(id, date) as { roomId: string | null } | undefined
          if (state === 'complete' && work?.roomId) completeRoom(this.db, work.roomId, now)
        }
        if (state === 'pending') {
          this.db.prepare('DELETE FROM schedule_occurrence_states WHERE schedule_id=? AND date=?').run(id, date)
          return
        }
        this.db.prepare(`INSERT INTO schedule_occurrence_states(schedule_id,date,state) VALUES(?,?,?)
          ON CONFLICT(schedule_id,date) DO UPDATE SET state=excluded.state`).run(id, date, state)
        this.db.prepare('UPDATE schedule_notices SET payload=NULL WHERE schedule_id=? AND date=?').run(id, date)
      })()
    })
  }

  cursor(): number { return Number(readSetting(this.db, 'schedule.checkedThrough') ?? 0) }
  setCursor(now: number): void { saveSetting(this.db, 'schedule.checkedThrough', String(now)) }

  latestChecks(): Map<string, string> {
    const rows = this.db.prepare("SELECT schedule_id AS id, MAX(date) AS date FROM schedule_notices WHERE key LIKE 'check:%' GROUP BY schedule_id")
      .all() as { id: string; date: string }[]
    return new Map(rows.map(row => [row.id, row.date]))
  }

  enqueue(notice: ScheduleNotice, date: string): void {
    const id = notice.items[0].id
    this.db.prepare('INSERT OR IGNORE INTO schedule_notices(key,schedule_id,date,payload) VALUES(?,?,?,?)')
      .run(notice.key, id, date, JSON.stringify(notice))
  }

  hasNotice(key: string): boolean { return !!this.db.prepare('SELECT 1 FROM schedule_notices WHERE key=?').get(key) }

  notices(unpresented = false): ScheduleNotice[] {
    const rows = this.db.prepare(`SELECT payload FROM schedule_notices WHERE payload IS NOT NULL${unpresented ? ' AND presented=0' : ''} ORDER BY rowid`)
      .all() as { payload: string }[]
    // 예전 버전의 업무 준비·마무리 알림(prepare·wrap-up) 등 지금 없는 종류는 건너뛴다.
    return rows.flatMap(({ payload }) => {
      const notice = JSON.parse(payload) as ScheduleNotice
      return SCHEDULE_NOTICE_KINDS.includes(notice.kind) && notice.items?.length ? [notice] : []
    })
  }

  presented(notices: ScheduleNotice[]): void {
    const update = this.db.prepare('UPDATE schedule_notices SET presented=1 WHERE key=?')
    this.db.transaction(() => { for (const { key } of notices) update.run(key) })()
  }

  dismiss(key: string): void { this.db.prepare('UPDATE schedule_notices SET payload=NULL WHERE key=?').run(key) }

}
