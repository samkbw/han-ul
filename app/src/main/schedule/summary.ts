import { DEFAULT_SUMMARY_TIMES, SCHEDULE_PREVIEW_DAYS, type ScheduleSettings, type Occurrence, type Schedule } from '../../shared/schedule'
import { byDate, localDay, localTime, occurrence, occurrenceDays, occurrenceKey, ongoingPeriod, shiftDay } from './occurrences'
import type { OccurrenceState, ScheduleRepository } from './repository'

export function summaryTime(times: readonly string[] | undefined, from: number, now: number) {
  const day = localDay(now)
  const slots = (times ?? DEFAULT_SUMMARY_TIMES).map(time => localTime(day, time))
  return {
    dueAt: slots.findLast(at => at > from && at <= now),
    next: slots.find(at => at > now) ?? localTime(shiftDay(day, 1), '00:00')
  }
}

type Progress = ReturnType<ScheduleRepository['progress']>

export function scheduleGroups(schedules: readonly Schedule[], states: ReadonlyMap<string, OccurrenceState>, now: number,
  settings: Partial<ScheduleSettings> = {}, progress: Progress = new Map(), includeOlder = false) {
  const today = localDay(now)
  const cutoff = shiftDay(today, -(settings.pastDays ?? SCHEDULE_PREVIEW_DAYS))
  const todayItems: Occurrence[] = [], ongoing: Occurrence[] = [], unscheduled: Occurrence[] = [], past: Occurrence[] = []
  let olderPending = 0
  const byId = new Map(schedules.map(item => [item.id, item]))
  for (const work of progress.values()) {
    const schedule = byId.get(work.id)
    if (!schedule || schedule.droppedAt) continue
    const row = { ...occurrence(schedule, work.date), ...work, status: states.get(occurrenceKey(work.id, work.date)) }
    ongoing.push(ongoingPeriod(row, today) ?? row)
  }
  for (const schedule of schedules) {
    if (schedule.droppedAt) continue
    let latest: Occurrence | undefined
    const dates = schedule.date ? occurrenceDays(schedule, schedule.date, today, true) : ['']
    for (const date of dates) {
      const key = occurrenceKey(schedule.id, date)
      const status = states.get(key)
      if (progress.has(key) || status && status !== 'later') continue
      const row = { ...occurrence(schedule, date), status }
      if (!date) { unscheduled.push(row); continue }
      const period = ongoingPeriod(row, today)
      if (period) { ongoing.push(period); continue }
      if ((row.endDate ?? date) >= today) { todayItems.push(row); continue }
      if (settings.showPast === false) continue
      if ((row.endDate ?? date) < cutoff) {
        olderPending++
        if (!includeOlder) continue
      }
      if (!latest) {
        latest = row
        past.push(row)
      }
      if (schedule.repeat !== 'once') latest.overdueCount = (latest.overdueCount ?? 0) + 1
    }
  }
  ongoing.sort(byDate)
  todayItems.sort(byDate)
  past.sort((a, b) => byDate(b, a))
  const visiblePast = past.filter(row => (row.endDate ?? row.date) >= cutoff)
  const items = [...visiblePast, ...todayItems, ...ongoing, ...unscheduled]
  return { todayItems, ongoing, unscheduled, past, olderPending, items, total: items.length,
    red: visiblePast.length > 0 || ongoing.some(row => row.waiting) }
}

export function summaryItems(schedules: readonly Schedule[], states: ReadonlyMap<string, OccurrenceState>, now: number,
  settings?: Partial<ScheduleSettings>, progress?: Progress): Occurrence[] {
  return scheduleGroups(schedules, states, now, settings, progress).items.filter(item => item.notifications !== false)
}
