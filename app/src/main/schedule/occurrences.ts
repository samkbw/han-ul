import type { Occurrence, Schedule } from '../../shared/schedule'

import { localDay, shiftDay, validDay } from '../../shared/scheduleDate'
export { localDay, shiftDay, validDay } from '../../shared/scheduleDate'

export function weekday(date: string): number { return new Date(date + 'T00:00:00Z').getUTCDay() }
export function localTime(date: string, time: string): number { return +new Date(`${date}T${time}:00`) }

function lastWeekStart(date: string, monthOffset: number): string {
  const month = new Date(date + 'T00:00:00Z')
  const last = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1 + monthOffset, 0)).toISOString().slice(0, 10)
  return shiftDay(last, -((weekday(last) + 6) % 7))
}

function lastWeekAnchor(schedule: Schedule, date: string): boolean {
  return [0, -1].some(offset => {
    const monday = lastWeekStart(date, offset)
    const start = monday < schedule.date ? schedule.date : monday
    const sunday = shiftDay(monday, 6)
    return schedule.weekdays.length ? date >= start && date <= sunday && schedule.weekdays.includes(weekday(date))
      : date === start && start <= sunday
  })
}

function weekEnd(schedule: Schedule, date: string): string | undefined {
  if (schedule.repeat !== 'monthly' || schedule.monthRule !== 'lastWeek' || schedule.weekdays.length) return
  return shiftDay(date, (7 - weekday(date)) % 7)
}

export function dayDistance(start: string, end: string): number {
  return (Date.parse(end) - Date.parse(start)) / 86_400_000
}

/** 조회 범위가 지원 날짜를 넘어가면 유효한 달력 범위까지만 조회한다. */
export function boundedDay(date: string, days: number): string {
  const offset = Math.max(dayDistance(date, '1000-01-01'), Math.min(days, dayDistance(date, '9999-12-31')))
  return shiftDay(date, offset)
}

export function durationDays(schedule: Schedule): number {
  if (schedule.endDate && schedule.date) return dayDistance(schedule.date, schedule.endDate)
  return schedule.repeat === 'monthly' && schedule.monthRule === 'lastWeek' && !schedule.weekdays.length ? 6 : 0
}

export function occurrenceEndDate(schedule: Schedule, date: string): string | undefined {
  if (schedule.endDate && date) return shiftDay(date, dayDistance(schedule.date, schedule.endDate))
  return date ? weekEnd(schedule, date) : undefined
}

function baseOccurrence(schedule: Schedule, date: string): boolean {
  if (date < schedule.date) return false
  switch (schedule.repeat) {
    case 'once': return date === schedule.date
    case 'daily': return true
    case 'weekly': {
      const start = shiftDay(schedule.date, -((weekday(schedule.date) + 6) % 7))
      const weeks = Math.floor((Date.parse(date) - Date.parse(start)) / 604800000)
      return weeks % (schedule.interval ?? 1) === 0 && schedule.weekdays.includes(weekday(date))
    }
    case 'monthly': {
      const value = new Date(date + 'T00:00:00Z')
      const last = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + 1, 0)).toISOString().slice(0, 10)
      if (schedule.monthRule === 'lastDay') return date === last
      if (schedule.monthRule === 'lastWeekday') {
        return date === shiftDay(last, weekday(last) === 0 ? -2 : weekday(last) === 6 ? -1 : 0)
      }
      if (schedule.monthRule === 'lastWeek') return lastWeekAnchor(schedule, date)
      const day = schedule.monthDay ?? Number(schedule.date.slice(-2))
      return Number(date.slice(-2)) === Math.min(day, Number(last.slice(-2)))
    }
  }
}

export function occursOn(schedule: Schedule, date: string): boolean {
  if (!schedule.date) return date === ''
  if (!validDay(date) || (schedule.droppedAt && date >= schedule.droppedAt)) return false
  const day = weekday(date)
  const rule = schedule.repeat === 'once' ? 'keep' : schedule.weekend
  if (!rule || rule === 'keep') return baseOccurrence(schedule, date)
  if (day === 0 || day === 6) return false
  if (baseOccurrence(schedule, date)) return true
  if ((rule === 'previous' && day === 5) || (rule === 'next' && day === 1)) {
    const step = rule === 'previous' ? 1 : -1
    return baseOccurrence(schedule, shiftDay(date, step)) || baseOccurrence(schedule, shiftDay(date, step * 2))
  }
  return false
}

export function* occurrenceDays(schedule: Schedule, start: string, end: string, reverse = false): Generator<string> {
  if (!schedule.date) return
  if (schedule.repeat === 'once') {
    if (schedule.date >= start && schedule.date <= end && occursOn(schedule, schedule.date)) yield schedule.date
    return
  }
  const earliest = schedule.weekend === 'previous' ? shiftDay(schedule.date, -2) : schedule.date
  const first = start < earliest ? earliest : start
  for (let date = reverse ? end : first; date >= first && date <= end; date = shiftDay(date, reverse ? -1 : 1)) {
    if (occursOn(schedule, date)) yield date
    if (date === (reverse ? first : end)) break
  }
}

export function occurrence(schedule: Schedule, date: string, completed = false): Occurrence {
  const { id, title, notes, time, endTime, reminders, repeat, weekdays, notifications, interval, monthRule, monthDay, weekend } = schedule
  return { id, title, notes, date, endDate: occurrenceEndDate(schedule, date), time, endTime, reminders, repeat, weekdays, notifications, completed, interval, monthRule, monthDay, weekend }
}

export function ongoingPeriod(item: Occurrence, today: string): Occurrence | undefined {
  if (item.time || item.completed || item.status === 'deleted' || item.status === 'cancelled' || item.status === 'dropped') return
  if (item.endDate && item.endDate > item.date && item.date <= today && item.endDate >= today)
    return { ...item, daysRemaining: dayDistance(today, item.endDate) }
}

export function occurrenceKey(id: string, date: string): string { return `${id}:${date}` }
export function endsAt(schedule: Schedule, date: string): number {
  const end = occurrenceEndDate(schedule, date) ?? date
  return schedule.time ? localTime(end, schedule.endTime ?? schedule.time) : localTime(shiftDay(end, 1), '00:00')
}

export function checkTarget(schedule: Schedule, now: number, state: (date: string) => string | undefined): Occurrence | undefined {
  if (!schedule.date || schedule.droppedAt) return
  const today = localDay(now), cutoff = shiftDay(today, -7)
  const start = shiftDay(cutoff, -durationDays(schedule))
  for (const date of occurrenceDays(schedule, start, today, true)) {
    if ((occurrenceEndDate(schedule, date) ?? date) < cutoff) break
    const status = state(date)
    if (endsAt(schedule, date) > now || status === 'deleted' || status === 'cancelled' || status === 'complete') continue
    if (status === 'later') return
    return occurrence(schedule, date)
  }
}

export function splitPast(items: Occurrence[], now: number): { recent: Occurrence[]; older: Occurrence[] } {
  const cutoff = shiftDay(localDay(now), -7)
  const recent: Occurrence[] = [], older: Occurrence[] = []
  for (const item of items) ((item.endDate ?? item.date) >= cutoff ? recent : older).push(item)
  return { recent, older }
}

export function byDate(a: Occurrence, b: Occurrence): number {
  return a.date.localeCompare(b.date, 'en') || (a.time ?? '24:00').localeCompare(b.time ?? '24:00', 'en') || a.id.localeCompare(b.id, 'en')
}
