import { t } from './i18n'
import { formatDate, formatNumber, formatScheduleDate, formatScheduleTime } from './i18n/format'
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
export const UNTIMED_REMINDER_TIME = '09:00'
export const validScheduleTime = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
export const SCHEDULE_EVENT = 'schedule.changed'
export const OPEN_SCHEDULE_NOTICE_EVENT = 'schedule.openNotice'
export function weekdays(): string[] {
  return Array.from({ length: 7 }, (_, day) => formatDate(new Date(2026, 0, 4 + day), { weekday: 'short' }))
}
export function reminderOptions() {
  return [[0, t('schedule:onTime')], [5, t('schedule:fiveMinutes')], [10, t('schedule:tenMinutes')],
    [15, t('schedule:fifteenMinutes')], [30, t('schedule:thirtyMinutes')], [60, t('schedule:oneHour')],
    [120, t('schedule:twoHours')], [1440, t('schedule:oneDay')]] as const
}
export function defaultScheduleReminders(date: string, timed: boolean, period: boolean, settings: ScheduleSettings): ScheduleReminder[] {
  if (!date) return []
  if (timed) return [...(settings.advance ? [{ kind: 'before' as const, minutes: settings.advance }] : []), { kind: 'before', minutes: 0 }]
  const time = [...(settings.summaryTimes ?? [])].sort()[0] ?? UNTIMED_REMINDER_TIME
  return [{ basis: 'start', daysBefore: 0, time }, ...(period ? [{ basis: 'end' as const, daysBefore: 1, time }, { basis: 'end' as const, daysBefore: 0, time }] : [])]
}
export function reminderLabel(reminder: ScheduleReminder): string {
  if ('kind' in reminder) return reminder.kind === 'repeat' ? t('schedule:repeatMinutes', { minutes: formatNumber(reminder.minutes) }) : reminderOptions().find(([minutes]) => minutes === reminder.minutes)?.[1] ?? t('schedule:beforeMinutes', { minutes: formatNumber(reminder.minutes) })
  return `${reminder.basis === 'start' ? t('schedule:startDate') : t('schedule:endDate')}${reminder.daysBefore ? t('schedule:beforeDays', { count: reminder.daysBefore }) : ''} ${formatScheduleTime(reminder.time)}`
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
  if (notice.kind === 'summary') return notice.items.some(item => item.daysRemaining !== undefined) ? t('schedule:fullSummary') : t('schedule:summary')
  const [item] = notice.items
  if (notice.kind === 'reminder') {
    const reminder = notice.reminder
    if (!reminder) return t('schedule:alertTitle', { title: item.title })
    if ('kind' in reminder) return `${formatScheduleTime(item.time ?? UNTIMED_REMINDER_TIME)} ${item.title} (${reminderLabel(reminder)})`
    const basis = reminder.basis === 'start' ? t('schedule:startDate') : t('schedule:endDate')
    return `${formatScheduleTime(reminder.time)} ${item.title} · ${basis}${reminder.daysBefore ? t('schedule:beforeDays', { count: reminder.daysBefore }) : ''}`
  }
  if (notice.kind === 'start') return t('schedule:startTitle', { time: formatScheduleTime(item.time ?? UNTIMED_REMINDER_TIME), title: item.title })
  if (notice.kind === 'check') return t('schedule:checkTitle', { title: item.title })
  // 이전 알림 기록은 저장 당시의 분 값으로 표시한다.
  const legacy = item as Occurrence & { advance?: number; again?: number }
  const minutes = notice.kind === 'advance' ? legacy.advance : legacy.again
  if (typeof minutes === 'number') return `${formatScheduleTime(item.time ?? UNTIMED_REMINDER_TIME)} ${item.title} (${reminderLabel({ kind: 'before', minutes })}${notice.kind === 'again' ? t('schedule:repeatAlert') : ''})`
  return t('schedule:timedTitle', { time: formatScheduleTime(item.time ?? UNTIMED_REMINDER_TIME), title: item.title })
}
export function noticeText(notice: ScheduleNotice): string {
  if (notice.kind === 'summary') {
    const tasks = notice.items.filter(item => !item.date).length
    const ongoing = notice.items.filter(item => item.daysRemaining !== undefined).length
    const past = notice.items.length - tasks - ongoing
    return [tasks && t('schedule:taskCount', { count: tasks }), ongoing && t('schedule:ongoingCount', { count: ongoing }), past && t('schedule:pastCount', { count: past })].filter(Boolean).join(' · ')
  }
  const [item] = notice.items
  if (notice.kind === 'start' || notice.reminder && 'kind' in notice.reminder && notice.reminder.kind === 'before' && notice.reminder.minutes === 0)
    return t('schedule:startNow', { title: item.title })
  if (notice.kind === 'check') return t('schedule:checkDone', { date: formatScheduleDate(item.date), title: item.title })
  return t('schedule:startChat', { title: item.title })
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
