// 메신저(미니 모드) 방·일정 알림·설정 공용 형식(PLAN 메신저 방·설정 2026-12-13)
import { i18n, t } from './i18n'
import { formatDate } from './i18n/format'
import { localDay, shiftDay } from './scheduleDate'
export { MESSENGER_EVENT, OPEN_MESSENGER_ROOM_EVENT, ROOM_WINDOWS_EVENT } from './channels'

/** 목록에서 방을 누를 때: 따로 창으로 열려 있으면 그 창을 앞으로, 아니면 이 창에서 연다 */
export const roomOpenTarget = (roomId: string, inWindows: readonly string[]): 'window' | 'here' => inWindows.includes(roomId) ? 'window' : 'here'

export function formatRoomTime(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp)
  const day = localDay(date)
  const today = localDay(now)
  if (day === today) {
    return formatDate(date, { hour: 'numeric', minute: '2-digit', hour12: i18n.language === 'ko' ? true : undefined })
  }
  if (day === shiftDay(today, -1)) return t('messenger:yesterday')
  if (date.getFullYear() === new Date(now).getFullYear()) return formatDate(date, { month: 'long', day: 'numeric' })
  return i18n.language === 'ko' ? day.replaceAll('-', '.') : formatDate(date)
}

export interface MessengerRoom {
  id: string
  kind: 'chat' | 'schedule' | 'summary'
  projectId: string
  conversationId: string | null
  scheduleDate?: string | null
  scheduleId: string | null
  title: string | null
  createdAt: number
  lastActiveAt: number
  completedAt: number | null
  autoDone: boolean
  reopened: boolean
  /** 안 읽은 새 일정 알림·AI 답 수 */
  unread: number
  supersededBy?: string | null
  preview?: string
  progress?: string
}
export interface MessengerAlert {
  id: string
  roomId: string
  scheduleId: string
  scheduleDate: string
  title: string
  body: string
  /** 모음 방의 구역. notes는 일정 방에서 본문이 질문이 아니라 사용자의 일정 메모라는 뜻 */
  overdueCount?: number | null
  waiting?: boolean
  working?: boolean
  workRoomId?: string | null
  summaryGroup?: 'today' | 'ongoing' | 'past' | 'task' | 'notes' | null
  createdAt: number
  /** 답장과 함께 AI에 전달했는지 */
  delivered: boolean
  started?: boolean
  actionable?: boolean
  status?: import('./schedule').ScheduleRecordState
}
export type SuggestionAction = 'open' | 'resume' | 'later' | 'started' | 'progress'
export type Suggestion = { kind: 'check' | 'progress' | 'failed' } | { kind: 'task' | 'started'; task: string }
  /** alerted: 나중에를 누른 알림의 시각. 이보다 새 알림이 오면 같은 제안을 다시 보인다 */
  | { kind: 'later'; task: string; alerted: number }

export interface MessengerSettings {
  /** 완료한 방: 읽기 전용(권장) / 계속 쓰기 */
  readOnly: boolean
  /** 손대지 않은 방을 완료 칸으로 옮기는 날 수(0 = 끔) */
  autoTidyDays: number
  /** 긴 방 안내 */
  longHint: boolean
  suggest: boolean
  useLast: boolean
  leadAccount: string
}
export const RECOMMENDED_MESSENGER_SETTINGS: MessengerSettings = { readOnly: true, autoTidyDays: 7, longHint: true, suggest: false, useLast: true, leadAccount: '' }
/** 긴 방 안내를 띄울 사용자 메시지 수. 막지 않고 안내만 하는 단순 기준이다 */
export const LONG_ROOM_USER_MESSAGES = 30

// Official messages use stable markers. The parser also accepts Korean transcripts.
const koreanAlertMarker = '[일정 알림] '
const koreanReplyMarker = '[한울 일정 알림] '
const alertMarker = '[Schedule alert] '
const replyMarker = '[Han-ul schedule alerts] '

/** 답장할 때 AI에 함께 보낼 일정 알림 머리말 */
export function alertPrefix(alerts: readonly Pick<MessengerAlert, 'title'>[]): string {
  return alerts.map(alert => `${i18n.language === 'ko' ? koreanAlertMarker : alertMarker}${alert.title}\n`).join('')
}

/** 공식 사용자 메시지에 인용의 경계를 남긴다. 알림 제목은 줄바꿈도 보존한다. */
export function scheduleReply(alerts: readonly Pick<MessengerAlert, 'title'>[], text: string): string {
  return alerts.length ? `${i18n.language === 'ko' ? koreanReplyMarker : replyMarker}${JSON.stringify(alerts.map(alert => alert.title))}\n${text}` : text
}

export function splitScheduleReply(text: string): { alerts: string[]; text: string } {
  const prefix = [replyMarker, koreanReplyMarker].find(marker => text.startsWith(marker))
  const end = text.indexOf('\n')
  if (prefix && end >= 0) {
    try {
      const alerts: unknown = JSON.parse(text.slice(prefix.length, end))
      if (Array.isArray(alerts) && alerts.length && alerts.every(alert => typeof alert === 'string'))
        return { alerts, text: text.slice(end + 1) }
    } catch { /* 형식에 맞지 않는 일반 사용자 글 */ }
  }
  // 이전 공식 기록에 남아 있는 일정 알림 머리말도 표시한다.
  const lines = text.split('\n')
  const alerts: string[] = []
  while (lines.length > 1) {
    const marker = [alertMarker, koreanAlertMarker].find(value => lines[0].startsWith(value))
    if (!marker) break
    alerts.push(lines.shift()!.slice(marker.length))
  }
  return { alerts, text: lines.join('\n') }
}
