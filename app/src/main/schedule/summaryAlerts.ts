import type { ScheduleNotice } from '../../shared/schedule'
import type { ScheduleAlertInput } from '../messenger/rooms'

export function summaryAlertRows(notice: ScheduleNotice): ScheduleAlertInput[] {
  return notice.items.map(item => {
    const summaryGroup = item.daysRemaining !== undefined ? 'ongoing' : item.date ? 'past' : 'task'
    const period = item.endDate && item.endDate !== item.date ? `${item.date} ~ ${item.endDate}` : item.date
    const body = summaryGroup === 'ongoing'
      ? `D-${item.daysRemaining} · ${period}`
      : [summaryGroup === 'past' ? '지난 일정' : '할 일', period, item.time, item.notes].filter(Boolean).join(' · ')
    return { scheduleId: item.id, date: item.date, title: item.title, body, summaryGroup }
  })
}
