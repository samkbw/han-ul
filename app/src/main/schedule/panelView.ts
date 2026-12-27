import { i18n, t } from '../../shared/i18n'
import { SCHEDULE_PREVIEW_DAYS, type Occurrence, type SchedulePanelView } from '../../shared/schedule'
import { byDate, durationDays, localDay, occurrence, occurrenceDays, occurrenceKey, ongoingPeriod, occursOn, shiftDay, validDay } from './occurrences'
import type { ScheduleRepository } from './repository'
import { overlappingScheduleTitles, overlappingTitles, schedulesOn } from './overlaps'

export function readSchedulePanel(repo: ScheduleRepository, date: string, month: string, includeOlder = false, now = Date.now()): SchedulePanelView {
  if (!validDay(date) || !validDay(month) || !month.endsWith('-01')) throw new Error(t('schedule:invalidDate'))
  const today = localDay(now)
  const settings = repo.settings()
  const cutoff = shiftDay(today, -(settings.pastDays ?? SCHEDULE_PREVIEW_DAYS))
  const upcomingEnd = shiftDay(today, settings.upcomingDays ?? SCHEDULE_PREVIEW_DAYS)
  const afterMonth = new Date(month + 'T00:00:00Z')
  afterMonth.setUTCMonth(afterMonth.getUTCMonth() + 1)
  const lastOfMonth = shiftDay(afterMonth.toISOString().slice(0, 10), -1)
  const states = repo.states()
  const schedules = repo.schedules()
  const timed = new Map<string, Occurrence[]>()
  const onDay = (day: string) => {
    let rows = timed.get(day)
    if (!rows) { rows = schedulesOn(day, schedules, states); timed.set(day, rows) }
    return rows
  }
  const withOverlaps = (item: Occurrence): Occurrence => item.time
    ? { ...item, overlaps: overlappingScheduleTitles(item, schedules, states) } : item
  const selected: Occurrence[] = [], upcoming: Occurrence[] = [], unscheduled: Occurrence[] = [], past: Occurrence[] = [], ongoing: Occurrence[] = [], periods: Occurrence[] = []
  const markedDays = new Set<string>()
  let olderPending = 0
  for (const schedule of schedules) {
    function at(day: string): Occurrence {
      const status = states.get(occurrenceKey(schedule.id, day))
      return { ...occurrence(schedule, day, status === 'complete'), status }
    }
    if (!schedule.date) {
      if (!schedule.droppedAt) unscheduled.push(at(''))
      continue
    }
    const duration = durationDays(schedule)
    for (const day of occurrenceDays(schedule, shiftDay(month, -duration), lastOfMonth)) {
      const row = at(day)
      if (row.status === 'deleted') continue
      if (!row.time && row.endDate && row.endDate > day && row.endDate >= month && row.status !== 'cancelled') periods.push(row)
      for (let current = day < month ? month : day; current <= (row.endDate ?? day) && current <= lastOfMonth; current = shiftDay(current, 1)) markedDays.add(current)
    }
    const droppedDate = schedule.droppedOccurrence ?? schedule.date
    for (const day of occurrenceDays(schedule, shiftDay(date, -duration), date)) {
      const row = at(day)
      if (row.status !== 'deleted' && (row.endDate ?? day) >= date && (!schedule.droppedAt || day !== droppedDate)) selected.push(row)
    }
    if (schedule.droppedAt && droppedDate >= month && droppedDate <= lastOfMonth) markedDays.add(droppedDate)
    if (schedule.droppedAt && droppedDate === date) selected.push({ ...at(date), status: 'dropped' })
    if (schedule.droppedAt) continue
    for (const day of occurrenceDays(schedule, shiftDay(today, -duration), today)) {
      const row = ongoingPeriod(at(day), today)
      if (row) ongoing.push(row)
    }
    for (const day of occurrenceDays(schedule, shiftDay(today, 1), upcomingEnd)) {
      const row = at(day)
      if (!row.status || row.status === 'complete' || row.status === 'later') upcoming.push(row)
    }
    for (const day of occurrenceDays(schedule, schedule.date, shiftDay(today, -1), true)) {
      const row = at(day)
      if (row.endDate && row.endDate >= today) continue
      if (row.status && row.status !== 'later') continue
      if ((row.endDate ?? day) < cutoff) {
        olderPending++
        if (!includeOlder) continue
      }
      past.push(row)
    }
  }
  const overlapDays = [...markedDays].filter(day => {
    const rows = onDay(day)
    return rows.some(row => overlappingTitles(row, rows).length)
  })
  return { today, selected: selected.sort(byDate).map(withOverlaps), upcoming: upcoming.sort(byDate).map(withOverlaps), unscheduled,
    ongoing: ongoing.sort(byDate), periods: periods.sort(byDate), past: past.sort((a, b) => byDate(b, a)).map(withOverlaps), olderPending, markedDays: [...markedDays], overlapDays, settings }
}

export function searchScheduleRecords(repo: ScheduleRepository, query = '', offset = 0): Occurrence[] {
  if (typeof query !== 'string' || query.length > 1000) throw new Error(t('schedule:invalidQuery'))
  const terms = query.trim().toLocaleLowerCase(i18n.language).split(/\s+/).filter(Boolean)
  const states = repo.states()
  const today = localDay(Date.now())
  const results: Occurrence[] = []
  for (const schedule of repo.schedules()) {
    const matches = (row: Occurrence) => terms.every(term => [
      row.title, row.notes, row.date, row.endDate, row.daysRemaining !== undefined ? t('schedule:ongoing') : '', row.status === 'dropped' ? t('schedule:dropped') :
        row.status === 'cancelled' ? t('schedule:cancelled') : row.completed ? t('common:done') : t('schedule:pending')
    ].join(' ').toLocaleLowerCase(i18n.language).includes(term))
    const add = (date: string, dropped = false) => {
      const status = dropped ? 'dropped' : states.get(occurrenceKey(schedule.id, date))
      if (status === 'deleted') return
      const row = { ...occurrence(schedule, date, status === 'complete'), status } as Occurrence
      const entry = ongoingPeriod(row, today) ?? row
      if (matches(entry)) results.push(entry)
    }
    if (!schedule.date) { add('', !!schedule.droppedAt); continue }
    const droppedDate = schedule.droppedOccurrence ?? schedule.date
    if (schedule.droppedAt) add(droppedDate, true)
    const end = schedule.date > today ? schedule.date : today
    for (const date of occurrenceDays(schedule, schedule.date, end, true)) {
      if (!schedule.droppedAt || droppedDate !== date) add(date)
    }
    if (!schedule.droppedAt && schedule.repeat !== 'once') {
      for (const date of occurrenceDays(schedule, shiftDay(end, 1), shiftDay(end, 62))) add(date)
    }
  }
  return results.sort((a, b) => byDate(b, a)).slice(offset, offset + 30)
}

export function scheduleDetail(repo: ScheduleRepository, id: string, date: string): Occurrence {
  const schedule = repo.schedules().find(item => item.id === id)
  if (!schedule) throw new Error(t('schedule:notFound'))
  const status = schedule.droppedAt && (schedule.droppedOccurrence ?? schedule.date) === date ? 'dropped' : repo.states().get(occurrenceKey(id, date))
  if (status === 'deleted' || !status && !occursOn(schedule, date)) throw new Error(t('schedule:notFound'))
  return { ...occurrence(schedule, date, status === 'complete'), status }
}
