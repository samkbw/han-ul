import { t } from '../../shared/i18n'
import { formatNumber, formatScheduleDate, formatScheduleTime } from '../../shared/i18n/format'
import type { ScheduleNotice } from '../../shared/schedule'
import type { ScheduleAlertInput } from '../messenger/rooms'
import { localDay } from './occurrences'

export function summaryAlertRows(notice: ScheduleNotice, today = localDay(Date.now())): ScheduleAlertInput[] {
  const label = { past: t('schedule:pastEvents'), today: t('schedule:today'), ongoing: t('schedule:ongoing'), task: t('schedule:tasks') }
  return notice.items.map(item => {
    const summaryGroup = item.started || item.daysRemaining !== undefined ? 'ongoing' : !item.date ? 'task' : (item.endDate ?? item.date) >= today ? 'today' : 'past'
    const period = item.endDate && item.endDate !== item.date ? `${formatScheduleDate(item.date)} ~ ${formatScheduleDate(item.endDate)}` : formatScheduleDate(item.date)
    const body = item.daysRemaining !== undefined
      ? `D-${formatNumber(item.daysRemaining!)} · ${period}`
      : [label[summaryGroup], period, formatScheduleTime(item.time ?? ''), item.notes].filter(Boolean).join(' · ')
    return { scheduleId: item.id, date: item.date, title: item.title, body, summaryGroup, overdueCount: item.overdueCount }
  })
}
