import { type Schedule, type ScheduleNotice } from '../../shared/schedule'
import { boundedDay, checkTarget, dayDistance, durationDays, endsAt, localDay, localTime, occurrence, occurrenceDays, occurrenceKey, shiftDay } from './occurrences'

const minute = 60_000
export const nextMidnight = (now: number): number => localTime(shiftDay(localDay(now), 1), '00:00')

/** 지정된 알림 시각과 회차 종료 시점에 확인한다. */
export function reminderPlan(items: Schedule[], from: number, now: number, state: (id: string, date: string) => string | undefined) {
  let next = nextMidnight(now)
  const due: { at: number; notice: ScheduleNotice }[] = []
  const checks: ScheduleNotice[] = []
  for (const item of items) {
    if (!item.date || item.droppedAt || item.notifications === false) continue
    const status = (date: string) => state(item.id, date)
    const target = checkTarget(item, now, status)
    if (target) checks.push({ key: `check:${occurrenceKey(item.id, target.date)}`, kind: 'check', items: [target] })

    const duration = durationDays(item)
    for (const date of occurrenceDays(item, shiftDay(localDay(now), -duration), localDay(now))) {
      const end = endsAt(item, date)
      if (end > now && !status(date)) next = Math.min(next, end)
    }

    if (!item.time) {
      const lower = Math.max(from, item.createdAt - 1)
      for (const reminder of item.reminders) {
        if ('kind' in reminder) continue
        const maxOffset = reminder.basis === 'end' ? duration : 0
        const minOffset = reminder.basis === 'end' && item.endDate ? duration : 0
        const first = boundedDay(localDay(lower), item.createdAt >= lower ? -duration : reminder.daysBefore - maxOffset)
        const last = boundedDay(localDay(nextMidnight(now)), reminder.daysBefore - minOffset)
        for (const date of occurrenceDays(item, first, last)) {
          if (status(date) || endsAt(item, date) <= item.createdAt) continue
          const row = occurrence(item, date)
          const basis = reminder.basis === 'end' ? row.endDate ?? date : date
          if (reminder.daysBefore > dayDistance('1000-01-01', basis)) continue
          const at = Math.max(localTime(shiftDay(basis, -reminder.daysBefore), reminder.time), item.createdAt)
          if (at > now) next = Math.min(next, at)
          else if (at >= lower) due.push({ at, notice: {
            key: `reminder:${occurrenceKey(item.id, date)}:${reminder.basis}:${reminder.daysBefore}:${reminder.time}`,
            kind: 'reminder', items: [row], reminder
          } })
        }
      }
      continue
    }

    for (const reminder of item.reminders) {
      if (!('kind' in reminder)) continue
      const lower = Math.max(from, item.createdAt - 1)
      const offset = reminder.minutes * minute
      const repeating = reminder.kind === 'repeat'
      const first = repeating ? item.date : localDay(lower)
      const last = localDay(nextMidnight(now) + (repeating ? 0 : offset))
      for (const date of occurrenceDays(item, first, last)) {
        if (status(date)) continue
        const start = localTime(date, item.time)
        if (!repeating && start < item.createdAt) continue
        const at = repeating ? start + Math.max(1, Math.floor((now - start) / offset)) * offset : Math.max(start - offset, item.createdAt)
        if (at > now) next = Math.min(next, at)
        else {
          if (repeating) next = Math.min(next, at + offset)
          if (at >= lower) due.push({ at, notice: {
            key: `reminder:${occurrenceKey(item.id, date)}:${reminder.kind}:${reminder.minutes}${repeating ? ':' + at : ''}`,
            kind: 'reminder', items: [occurrence(item, date)], reminder
          } })
        }
      }
    }
  }
  due.sort((a, b) => a.at - b.at)
  return { next, due: due.map(({ notice }) => notice), checks }
}
