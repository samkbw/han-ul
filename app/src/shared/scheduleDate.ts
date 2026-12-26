export function localDay(value: Date | number): string {
  const date = new Date(value)
  return [String(date.getFullYear()).padStart(4, '0'), date.getMonth() + 1, date.getDate()]
    .map(part => String(part).padStart(2, '0')).join('-')
}

// 날짜 간격은 달력 기준으로 계산한다. 현지 시각은 알림·종료 시점에만 사용한다.
export function shiftDay(date: string, days: number): string {
  const value = new Date(date + 'T00:00:00Z')
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

export function validDay(date: unknown): date is string {
  if (typeof date !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)) return false
  const value = new Date(date + 'T00:00:00Z')
  return !Number.isNaN(+value) && value.toISOString().slice(0, 10) === date
}
