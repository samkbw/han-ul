import { i18n, t } from './index'

export function formatDate(value: Date | number, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(i18n.language, options).format(value)
}

export function formatMonth(date: Date): string {
  return t('schedule:month', { year: formatNumber(date.getFullYear(), { useGrouping: false }), month: formatNumber(date.getMonth() + 1) })
}

export function formatScheduleDate(value: string): string {
  return !value || i18n.language === 'ko' ? value : formatDate(new Date(value + 'T12:00'))
}

export function formatScheduleTime(value: string): string {
  return !value || i18n.language === 'ko' ? value : formatDate(new Date('2000-01-01T' + value), { hour: 'numeric', minute: '2-digit' })
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(i18n.language, options).format(value)
}

export function compareText(left: string, right: string): number {
  return left.localeCompare(right, i18n.language)
}
