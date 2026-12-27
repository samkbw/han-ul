import { t } from '../../shared/i18n'
import { noticeText, noticeTitle, type ScheduleNotice } from '../../shared/schedule'
import { logOpSync } from '../log'
import { showNotice } from '../notify/popup'

/** 일정 알림: 한울 알림 창에 띄우고 Windows 알림 기록에도 남긴다(배너 없음). 누르면 한울에서 그 일정을 연다 */
export function showScheduleNotification(notice: ScheduleNotice, open: (key: string) => void): void {
  const { key } = notice
  logOpSync('schedule', `한울 일정 알림 표시 key=${key}`, () => {
    showNotice({ title: noticeTitle(notice), body: noticeText(notice), action: t('common:viewInApp') }, () => open(key))
  })
}
