import { t } from '../../shared/i18n'
import { formatNumber, formatScheduleDate, formatScheduleTime } from '../../shared/i18n/format'
import type { ScheduleNotice } from '../../shared/schedule'
import type { ScheduleAlertInput } from '../messenger/rooms'

export function summaryAlertRows(notice: ScheduleNotice): ScheduleAlertInput[] {
  return notice.items.map(item => {
    const summaryGroup = item.daysRemaining !== undefined ? 'ongoing' : item.date ? 'past' : 'task'
    const period = item.endDate && item.endDate !== item.date ? `${formatScheduleDate(item.date)} ~ ${formatScheduleDate(item.endDate)}` : formatScheduleDate(item.date)
    const body = summaryGroup === 'ongoing'
      ? `D-${formatNumber(item.daysRemaining!)} · ${period}`
      : [summaryGroup === 'past' ? t('schedule:pastEvents') : t('schedule:tasks'), period, formatScheduleTime(item.time ?? ''), item.notes].filter(Boolean).join(' · ')
    return { scheduleId: item.id, date: item.date, title: item.title, body, summaryGroup }
  })
}
