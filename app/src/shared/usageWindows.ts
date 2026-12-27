import { t } from './i18n'
/** 사용량 창 하나가 5시간 창인지 7일 창인지. AI가 준 공식 값만 본다:
 *  minutes(Codex windowDurationMins)가 있으면 300/10080, 없으면 Claude 공식 키 five_hour/seven_day 정확 일치.
 *  seven_day_opus 같은 부가 창이나 못 알아보는 창은 undefined */
export type UsageWindowKind = 'five_hour' | 'seven_day'
export function usageWindowKind(w: { minutes?: number; key?: string }): UsageWindowKind | undefined {
  if (typeof w.minutes === 'number') return w.minutes === 300 ? 'five_hour' : w.minutes === 10080 ? 'seven_day' : undefined
  return w.key === 'five_hour' || w.key === 'seven_day' ? w.key : undefined
}

type WindowLike = { minutes?: number; key?: string }
/** 기간을 아는 가장 짧은 창을 비교한다. 기간을 모두 모르면 사용률이 가장 높은 창을 쓴다. */
export function comparisonWindow<W extends WindowLike & { percent: number }>(windows: W[]): W | undefined {
  let shortest: { window: W; minutes: number } | undefined
  let highest: W | undefined
  for (const window of windows) {
    const kind = usageWindowKind(window)
    const minutes = typeof window.minutes === 'number' && window.minutes > 0 ? window.minutes
      : kind === 'five_hour' ? 300 : kind === 'seven_day' ? 10080 : undefined
    if (minutes !== undefined && (!shortest || minutes < shortest.minutes)) shortest = { window, minutes }
    if (!highest || window.percent > highest.percent) highest = window
  }
  return shortest?.window ?? highest
}
/** 사용량 묶음: 5시간 창이 있으면 유료(paid), 없으면 무료(free). 남은 %는 같은 묶음 안에서만 비교한다 */
export type UsageGroup = 'paid' | 'free' | 'unlimited'
export function usageGroup(windows: WindowLike[]): UsageGroup {
  return windows.some(w => usageWindowKind(w) === 'five_hour') ? 'paid' : 'free'
}
/** 배정에 쓸 수 있는 사용량인지: 창이 있거나 한도가 없다고 확인된 계정 */
export function usageKnown<U extends { unlimited?: true; windows: unknown[] }>(usage: U | null | undefined): usage is U {
  return !!usage && (!!usage.unlimited || usage.windows.length > 0)
}
/** 창 기간 표시(공식 minutes로 계산, Claude는 공식 키로 5시간·7일) */
export function windowPeriod(w: WindowLike): string | undefined {
  if (typeof w.minutes === 'number' && w.minutes > 0) return w.minutes % 1440 === 0 ? t('main:days', { count: w.minutes / 1440 }) : w.minutes % 60 === 0 ? t('main:hours', { count: w.minutes / 60 }) : t('main:minutes', { count: w.minutes })
  const kind = usageWindowKind(w)
  return kind === 'five_hour' ? t('main:hours', { count: 5 }) : kind === 'seven_day' ? t('main:days', { count: 7 }) : undefined
}
