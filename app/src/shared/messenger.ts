// 메신저(미니 모드) 방·일정 알림·설정 공용 형식(PLAN 메신저 방·설정 2026-12-13)
import { localDay, shiftDay } from './scheduleDate'

export const MESSENGER_EVENT = 'messenger.changed'
export const OPEN_MESSENGER_ROOM_EVENT = 'messenger.openRoom'
/** 따로 창으로 열린 방 번호 목록(방 창이 열리거나 닫힐 때 모든 창에) */
export const ROOM_WINDOWS_EVENT = 'messenger.roomWindows'
/** 목록에서 방을 누를 때: 따로 창으로 열려 있으면 그 창을 앞으로, 아니면 이 창에서 연다 */
export const roomOpenTarget = (roomId: string, inWindows: readonly string[]): 'window' | 'here' => inWindows.includes(roomId) ? 'window' : 'here'

export function formatRoomTime(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp)
  const day = localDay(date)
  const today = localDay(now)
  if (day === today) {
    const hour = date.getHours()
    return `${hour < 12 ? '오전' : '오후'} ${hour % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')}`
  }
  if (day === shiftDay(today, -1)) return '어제'
  if (date.getFullYear() === new Date(now).getFullYear()) return `${date.getMonth() + 1}월 ${date.getDate()}일`
  return day.replaceAll('-', '.')
}

export interface MessengerRoom {
  id: string
  kind: 'chat' | 'schedule' | 'summary'
  projectId: string
  conversationId: string | null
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
  summaryGroup?: 'ongoing' | 'past' | 'task' | null
  createdAt: number
  /** 답장과 함께 AI에 전달했는지 */
  delivered: boolean
  started?: boolean
  actionable?: boolean
  status?: import('./schedule').ScheduleRecordState
}
export interface MessengerSettings {
  /** 완료한 방: 읽기 전용(권장) / 계속 쓰기 */
  readOnly: boolean
  /** 손대지 않은 방을 완료 칸으로 옮기는 날 수(0 = 끔) */
  autoTidyDays: number
  /** 긴 방 안내 */
  longHint: boolean
}
export const RECOMMENDED_MESSENGER_SETTINGS: MessengerSettings = { readOnly: true, autoTidyDays: 7, longHint: true }
/** 긴 방 안내를 띄울 사용자 메시지 수. 막지 않고 안내만 하는 단순 기준이다 */
export const LONG_ROOM_USER_MESSAGES = 30

/** 답장할 때 AI에 함께 보낼 일정 알림 머리말 */
export function alertPrefix(alerts: readonly Pick<MessengerAlert, 'title'>[]): string {
  return alerts.map(alert => `[일정 알림] ${alert.title}\n`).join('')
}

/** 공식 사용자 메시지에 인용의 경계를 남긴다. 알림 제목은 줄바꿈도 보존한다. */
export function scheduleReply(alerts: readonly Pick<MessengerAlert, 'title'>[], text: string): string {
  return alerts.length ? `[한울 일정 알림] ${JSON.stringify(alerts.map(alert => alert.title))}\n${text}` : text
}

export function splitScheduleReply(text: string): { alerts: string[]; text: string } {
  const prefix = '[한울 일정 알림] '
  const end = text.indexOf('\n')
  if (text.startsWith(prefix) && end >= 0) {
    try {
      const alerts: unknown = JSON.parse(text.slice(prefix.length, end))
      if (Array.isArray(alerts) && alerts.length && alerts.every(alert => typeof alert === 'string'))
        return { alerts, text: text.slice(end + 1) }
    } catch { /* 형식에 맞지 않는 일반 사용자 글 */ }
  }
  // 이전 공식 기록에 남아 있는 일정 알림 머리말도 표시한다.
  const lines = text.split('\n')
  const alerts: string[] = []
  while (lines.length > 1 && lines[0].startsWith('[일정 알림] ')) alerts.push(lines.shift()!.slice('[일정 알림] '.length))
  return { alerts, text: lines.join('\n') }
}
