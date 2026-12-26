import type { Occurrence } from '../../shared/schedule'
import { byDate, durationDays, endsAt, localDay, localTime, occurrence, occurrenceDays, occurrenceKey, ongoingPeriod, shiftDay, splitPast } from './occurrences'
import type { ScheduleRepository } from './repository'

export const HISTORY_PAGE = 20

export function buildScheduleView(repo: ScheduleRepository, offset = 0, limit = HISTORY_PAGE, now = Date.now()) {
  const date = localDay(now)
  const cutoff = shiftDay(date, -7)
  const states = repo.states()
  const today: Occurrence[] = [], ongoing: Occurrence[] = [], upcoming: Occurrence[] = [], past: Occurrence[] = []
  const schedules = repo.schedules()
  for (const item of schedules) {
    if (!item.date) continue
    const status = (day: string) => states.get(occurrenceKey(item.id, day))
    for (const day of occurrenceDays(item, shiftDay(date, -durationDays(item)), date)) {
      const row = { ...occurrence(item, day, status(day) === 'complete'), status: status(day) }
      const entry = ongoingPeriod(row, date)
      if (entry) ongoing.push(entry)
      else if (day < date && row.time && row.endDate && (row.endDate > date || row.endDate === date && row.endTime !== '00:00') && !['deleted', 'cancelled'].includes(row.status ?? '')) today.push(row)
    }
    const futureStart = item.date > date ? item.date : date
    for (const day of occurrenceDays(item, futureStart, shiftDay(futureStart, 62))) {
      if (['deleted', 'cancelled'].includes(status(day) ?? '')) continue
      const entry = occurrence(item, day, status(day) === 'complete')
      if (day === date) { if (!ongoingPeriod(entry, date)) today.push(entry) }
      else {
        upcoming.push(entry)
        break
      }
    }
    let count = 0
    for (const day of occurrenceDays(item, item.date, date, true)) {
      if (status(day) === 'deleted' || endsAt(item, day) > now) continue
      past.push(occurrence(item, day, status(day) === 'complete'))
      if ((occurrence(item, day).endDate ?? day) < cutoff && ++count > offset + limit) break
    }
  }
  const { recent, older } = splitPast(past.sort((a, b) => byDate(b, a)), now)
  today.sort(byDate)
  upcoming.sort(byDate)
  const next = today.find(row => !row.completed && (!row.time || localTime(row.date, row.time) > now))
    ?? upcoming.find(row => !row.completed)
  const notices = repo.notices()
  return {
    date, today, ongoing: ongoing.sort(byDate), upcoming, next,
    recent, older: older.slice(offset, offset + limit), more: older.length > offset + limit,
    notices,
    pendingNotices: notices,
    settings: repo.settings()
  }
}
