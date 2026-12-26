import type { Occurrence, Schedule, ScheduleInput } from '../../shared/schedule'
import { boundedDay, durationDays, localTime, occurrence, occurrenceDays, occurrenceKey, validDay } from './occurrences'
import { validScheduleTime } from '../../shared/schedule'
import type { OccurrenceState, ScheduleRepository } from './repository'

function overlaps(left: Occurrence, right: Occurrence): boolean {
  if (!left.time || !right.time || left.id === right.id) return false
  const leftStart = localTime(left.date, left.time), rightStart = localTime(right.date, right.time)
  const leftEnd = localTime(left.endDate ?? left.date, left.endTime ?? left.time)
  const rightEnd = localTime(right.endDate ?? right.date, right.endTime ?? right.time)
  return leftStart === rightStart || (leftStart < rightStart ? rightStart < leftEnd : leftStart < rightEnd)
}

function schedulesBetween(first: string, last: string, items: readonly Schedule[], states: ReadonlyMap<string, OccurrenceState>): Occurrence[] {
  return items.flatMap(item => {
    if (!item.time) return []
    const rows: Occurrence[] = []
    for (const start of occurrenceDays(item, boundedDay(first, -durationDays(item)), last)) {
      const status = states.get(occurrenceKey(item.id, start))
      if (status === 'deleted' || status === 'cancelled') continue
      const row = occurrence(item, start, status === 'complete')
      if ((row.endDate ?? start) >= first && !(start < first && row.endDate === first && row.endTime === '00:00')) rows.push(row)
    }
    return rows
  })
}

export function schedulesOn(day: string, items: readonly Schedule[], states: ReadonlyMap<string, OccurrenceState>): Occurrence[] {
  return schedulesBetween(day, day, items, states)
}

export function overlappingTitles(item: Occurrence, rows: readonly Occurrence[]): string[] {
  if (!item.time || !item.date || item.status === 'cancelled' || item.status === 'dropped') return []
  return rows.filter(row => overlaps(item, row)).map(row => row.endTime
    ? `${row.title} (${row.time}–${row.endTime})` : `${row.title} (${row.time})`)
}

export function overlappingScheduleTitles(item: Occurrence, schedules: readonly Schedule[], states: ReadonlyMap<string, OccurrenceState>): string[] {
  if (!item.time) return []
  return [...new Set(overlappingTitles(item, schedulesBetween(item.date, item.endDate ?? item.date, schedules, states)))]
}

export function checkScheduleOverlaps(repo: ScheduleRepository, date: string, time: string, endTime: string, id?: string,
  recurrence?: Pick<ScheduleInput, 'repeat' | 'weekdays' | 'interval' | 'monthRule' | 'monthDay' | 'weekend' | 'endDate'>): string[] {
  const endDate = recurrence?.endDate
  if (!validDay(date) || !validScheduleTime(time) || (endDate !== undefined && (!validDay(endDate) || endDate < date)) ||
    (endTime && (!validScheduleTime(endTime) || (!endDate || endDate === date) && endTime <= time))) return []
  const item: Schedule = { ...recurrence, id: id ?? '', title: '', date, time, endTime: endTime || null, repeat: recurrence?.repeat ?? 'once',
    weekdays: Array.isArray(recurrence?.weekdays) ? recurrence.weekdays : [], createdAt: 0, reminders: [] }
  const schedules = repo.schedules(), states = repo.states()
  const matchesFor = (row: Occurrence) => overlappingScheduleTitles(row, schedules, states)
  if (item.repeat === 'once') return matchesFor(occurrence(item, date))
  for (const day of occurrenceDays(item, date, boundedDay(date, 90))) {
    const matches = matchesFor(occurrence(item, day))
    if (matches.length) return matches.map(title => `${day} · ${title}`)
  }
  return []
}
