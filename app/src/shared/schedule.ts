export type Repeat = 'once' | 'daily' | 'weekly' | 'monthly'
export type MonthRule = 'date' | 'lastDay' | 'lastWeekday' | 'lastWeek'
export type WeekendRule = 'keep' | 'skip' | 'previous' | 'next'
export interface RecurrenceOptions {
  interval?: number
  monthRule?: MonthRule
  monthDay?: number
  weekend?: WeekendRule
}
export type ScheduleRecordState = 'complete' | 'later' | 'deleted' | 'cancelled' | 'dropped'
export interface DateReminder {
  basis: 'start' | 'end'
  daysBefore: number
  time: string
}
export type TimeReminder = { kind: 'before' | 'repeat'; minutes: number }
export type ScheduleReminder = DateReminder | TimeReminder
export interface ScheduleInput extends RecurrenceOptions {
  title: string
  date?: string
  notes?: string
  time?: string | null
  endTime?: string | null
  endDate?: string
  reminders?: ScheduleReminder[]
  repeat?: Repeat
  weekdays?: number[]
  notifications?: boolean
}
export type Schedule = Required<Pick<ScheduleInput, 'title' | 'date' | 'time' | 'repeat' | 'weekdays' | 'reminders'>> & RecurrenceOptions & {
  id: string
  createdAt: number
  endTime?: string | null
  endDate?: string
  notes?: string
  droppedAt?: string
  droppedOccurrence?: string
  notifications?: boolean
}
export type Occurrence = Pick<Schedule, 'id' | 'title' | 'time' | 'endTime' | 'reminders' | 'repeat' | 'weekdays' | 'notes' | 'notifications'> & RecurrenceOptions & {
  overlaps?: string[]
  status?: ScheduleRecordState
  endDate?: string
  daysRemaining?: number
  date: string
  completed: boolean
}
export const SCHEDULE_PREVIEW_DAYS = 7
export interface ScheduleSettings {
  defaultNotifications?: boolean
  summaryTimes?: string[]
  upcomingDays?: number
  pastDays?: number
  showUpcoming?: boolean
  showPast?: boolean
  notifications?: boolean
  advance: number | null
}
export const DEFAULT_SCHEDULE_SETTINGS: ScheduleSettings = {
  advance: 60
}
export const DEFAULT_SUMMARY_TIMES = ['09:00', '13:00', '17:00'] as const
export const SCHEDULE_SUMMARY_TITLE = '할 일·지난 일정 안내'
export const UNTIMED_REMINDER_TIME = '09:00'
export const validScheduleTime = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
export const SCHEDULE_EVENT = 'schedule.changed'
export const OPEN_SCHEDULE_NOTICE_EVENT = 'schedule.openNotice'
export const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토']
export const REMINDER_OPTIONS = [[0, '정각'], [5, '5분 전'], [10, '10분 전'], [15, '15분 전'], [30, '30분 전'], [60, '1시간 전'], [120, '2시간 전'], [1440, '1일 전']] as const
export function defaultScheduleReminders(date: string, timed: boolean, period: boolean, settings: ScheduleSettings): ScheduleReminder[] {
  if (!date) return []
  if (timed) return [...(settings.advance ? [{ kind: 'before' as const, minutes: settings.advance }] : []), { kind: 'before', minutes: 0 }]
  const time = [...(settings.summaryTimes ?? [])].sort()[0] ?? UNTIMED_REMINDER_TIME
  return [{ basis: 'start', daysBefore: 0, time }, ...(period ? [{ basis: 'end' as const, daysBefore: 1, time }, { basis: 'end' as const, daysBefore: 0, time }] : [])]
}
export function reminderLabel(reminder: ScheduleReminder): string {
  if ('kind' in reminder) return reminder.kind === 'repeat' ? `${reminder.minutes}분마다 다시` : REMINDER_OPTIONS.find(([minutes]) => minutes === reminder.minutes)?.[1] ?? `${reminder.minutes}분 전`
  return `${reminder.basis === 'start' ? '시작일' : '종료일'}${reminder.daysBefore ? ` ${reminder.daysBefore}일 전` : ''} ${reminder.time}`
}

export type ScheduleNotice = {
  key: string
  kind: 'advance' | 'again' | 'check' | 'start' | 'summary' | 'reminder'
  reminder?: ScheduleReminder
  items: Occurrence[]
}
export const SCHEDULE_NOTICE_KINDS: readonly string[] = ['advance', 'again', 'check', 'start', 'reminder']
export function pendingScheduleNoticeCount(notices: readonly ScheduleNotice[]): number {
  return notices.length
}
export function noticeTitle(notice: ScheduleNotice): string {
  if (notice.kind === 'summary') return notice.items.some(item => item.daysRemaining !== undefined) ? '할 일·진행 중·지난 일정 안내' : SCHEDULE_SUMMARY_TITLE
  const [item] = notice.items
  if (notice.kind === 'reminder') {
    const reminder = notice.reminder
    if (!reminder) return `${item.title} · 일정 알림`
    if ('kind' in reminder) return `${item.time ?? UNTIMED_REMINDER_TIME} ${item.title} (${reminderLabel(reminder)})`
    const basis = reminder.basis === 'start' ? '시작일' : '종료일'
    return `${reminder.time} ${item.title} · ${basis}${reminder.daysBefore ? ` ${reminder.daysBefore}일 전` : ''}`
  }
  if (notice.kind === 'start') return `${item.time ?? UNTIMED_REMINDER_TIME} ${item.title} · 시작`
  if (notice.kind === 'check') return `${item.title} · 완료 확인`
  // 이전 알림 기록은 저장 당시의 분 값으로 표시한다.
  const legacy = item as Occurrence & { advance?: number; again?: number }
  const minutes = notice.kind === 'advance' ? legacy.advance : legacy.again
  if (typeof minutes === 'number') return `${item.time ?? UNTIMED_REMINDER_TIME} ${item.title} (${reminderLabel({ kind: 'before', minutes })}${notice.kind === 'again' ? ' · 다시 알림' : ''})`
  return `${item.time ?? UNTIMED_REMINDER_TIME} ${item.title} · 일정 알림`
}
export function noticeText(notice: ScheduleNotice): string {
  if (notice.kind === 'summary') {
    const tasks = notice.items.filter(item => !item.date).length
    const ongoing = notice.items.filter(item => item.daysRemaining !== undefined).length
    const past = notice.items.length - tasks - ongoing
    return [tasks && `할 일 ${tasks}건`, ongoing && `진행 중 ${ongoing}건`, past && `지난 일정 ${past}건`].filter(Boolean).join(' · ')
  }
  const [item] = notice.items
  if (notice.kind === 'start' || notice.reminder && 'kind' in notice.reminder && notice.reminder.kind === 'before' && notice.reminder.minutes === 0)
    return `“${item.title}”을 시작할 시간입니다.`
  if (notice.kind === 'check') return `${item.date} 일정 “${item.title}”, 했나요?`
  return `“${item.title}” 이 일정으로 대화를 시작할까요?`
}
export interface ScheduleView {
  date: string
  today: Occurrence[]
  ongoing?: Occurrence[]
  upcoming: Occurrence[]
  next?: Occurrence
  recent: Occurrence[]
  older: Occurrence[]
  more: boolean
  notices: ScheduleNotice[]
  pendingNotices: ScheduleNotice[]
  settings: ScheduleSettings
}

export interface SchedulePanelView {
  today: string
  selected: Occurrence[]
  upcoming: Occurrence[]
  ongoing?: Occurrence[]
  periods?: Occurrence[]
  unscheduled: Occurrence[]
  past: Occurrence[]
  olderPending: number
  markedDays: string[]
  overlapDays: string[]
  settings: ScheduleSettings
}
