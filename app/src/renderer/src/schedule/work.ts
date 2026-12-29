import type { Occurrence } from '../../../shared/schedule'
import type { MessengerAlert } from '../../../shared/messenger'
import { t } from '../../../shared/i18n'

export type Work = Pick<Occurrence, 'id' | 'date' | 'title' | 'started' | 'waiting' | 'working' | 'overdueCount'>
export function workLabel(item: Work) {
  return item.waiting ? t('schedule:answerWork') : item.working ? t('schedule:viewChat')
    : item.started ? t('schedule:resumeWork') : t('schedule:startWork')
}

export function overdue(item: Work) {
  return item.overdueCount ? t('schedule:behind', { count: item.overdueCount }) : ''
}

export function distinctAlerts(alerts: readonly MessengerAlert[]) {
  return [...new Map(alerts.map(a => [a.scheduleId + ':' + a.scheduleDate, a])).values()]
}
