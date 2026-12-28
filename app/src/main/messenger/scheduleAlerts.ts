// 일정 알림이 울릴 때 메신저 방에 알림 메시지로 남긴다
import { SCHEDULE_NOTICE_KINDS, noticeText, noticeTitle, type ScheduleNotice } from '../../shared/schedule'
import { log, errMsg } from '../log'
import type { MessengerRooms } from './rooms'

/** 알림 key → 방 id */
export function recordScheduleAlerts(rooms: MessengerRooms, projectId: string, notices: readonly ScheduleNotice[], now = Date.now()): Map<string, string> {
  const result = new Map<string, string>()
  for (const notice of notices) {
    if (!SCHEDULE_NOTICE_KINDS.includes(notice.kind)) continue
    const [item] = notice.items
    if (!item) continue
    const reminder = notice.reminder
    const endReminder = reminder && 'basis' in reminder ? reminder.basis === 'end' && reminder.daysBefore <= 1 : undefined
    try { result.set(notice.key, rooms.addScheduleAlert(projectId, { endReminder, scheduleId: item.id, date: item.date, title: noticeTitle(notice), body: noticeText(notice) }, now)) }
    catch (e) { log.error('messenger', `일정 알림 방 기록 실패 key=${notice.key}: ${errMsg(e)}`) }
  }
  return result
}
