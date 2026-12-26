import { DEFAULT_SUMMARY_TIMES, type Occurrence, type Schedule } from '../../shared/schedule'
import { endsAt, localDay, localTime, occurrence, occurrenceDays, occurrenceKey, ongoingPeriod, shiftDay } from './occurrences'
import type { OccurrenceState } from './repository'

export function summaryTime(times: readonly string[] | undefined, from: number, now: number) {
  const day = localDay(now)
  const slots = (times ?? DEFAULT_SUMMARY_TIMES).map(time => localTime(day, time))
  return {
    dueAt: slots.findLast(at => at > from && at <= now),
    next: slots.find(at => at > now) ?? localTime(shiftDay(day, 1), '00:00')
  }
}

export function summaryItems(schedules: readonly Schedule[], states: ReadonlyMap<string, OccurrenceState>, now: number): Occurrence[] {
  const today = localDay(now)
  const items: Occurrence[] = []
  for (const schedule of schedules) {
    if (schedule.notifications === false || schedule.droppedAt) continue
    const dates = schedule.date ? occurrenceDays(schedule, schedule.date, today, true) : ['']
    for (const date of dates) {
      const status = states.get(occurrenceKey(schedule.id, date))
      if (status === 'complete' || status === 'cancelled' || status === 'deleted') continue
      const row = { ...occurrence(schedule, date), status }
      const ongoing = ongoingPeriod(row, today)
      if (ongoing) { items.push(ongoing); continue }
      if (date && endsAt(schedule, date) > now) continue
      items.push(row)
      break
    }
  }
  return items
}
