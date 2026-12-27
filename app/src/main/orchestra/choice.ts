import { t } from '../../shared/i18n'
import type { Account, Usage } from '../adapters/types'
import { comparisonWindow, usageGroup, usageKnown, usageWindowKind, windowPeriod, type UsageGroup } from '../../shared/usageWindows'
import { DEFAULT_FREE_ACCOUNTS_FIRST, DEFAULT_LEAD_MARGIN_PERCENT, DEFAULT_TEAMMATE_STOP_PERCENT, DEFAULT_UNLIMITED_ACCOUNTS_FIRST, DEFAULT_WEEKLY_WARN_PERCENT } from './workerRules'

export type Candidate = { account: Account & { workerModel: string; teamExcluded?: boolean }; usage: Usage }
function weekly(usage: Usage) { return usage.windows.find(w => usageWindowKind(w) === 'seven_day') }
/** 비교 창(계정의 가장 짧은 창)의 남은 %. 어느 한도든 99% 이상이거나 한도에 막혔으면 -1(맡기지 않음). 한도 없는 계정은 비교하지 않으므로 늘 100. */
export function headroom(usage: Usage): number {
  if (usage.blocked) return -1
  if (usage.unlimited) return 100
  const first = comparisonWindow(usage.windows)
  if (!first || usage.windows.some(w => w.percent >= 99)) return -1
  return 100 - first.percent
}
/** 7일 사용량이 경고 기준 이상이면 그 %를, 아니면 undefined(7일 창이 없는 계정은 경고 없음) */
export function weeklyWarning(usage: Usage, weeklyWarnPercent = DEFAULT_WEEKLY_WARN_PERCENT): number | undefined {
  const week = weekly(usage)
  return week && week.percent >= weeklyWarnPercent ? week.percent : undefined
}
/** 묶음 순서: 기본은 유료(5시간 창 있음) 먼저, freeAccountsFirst면 무료 먼저. 한도 없는 계정은 구독(유료·무료) 다음, unlimitedAccountsFirst면 맨 앞 */
export function groupOrder(freeAccountsFirst = DEFAULT_FREE_ACCOUNTS_FIRST, unlimitedAccountsFirst = DEFAULT_UNLIMITED_ACCOUNTS_FIRST): UsageGroup[] {
  const subscription: UsageGroup[] = freeAccountsFirst ? ['free', 'paid'] : ['paid', 'free']
  return unlimitedAccountsFirst ? ['unlimited', ...subscription] : [...subscription, 'unlimited']
}
/** 앞 묶음에 맡을 팀원이 있으면 그 묶음 안에서만 남은 %를 비교한다(기간이 다른 창끼리 비교하지 않음). 리드는 같은 묶음의 가장 여유 있는 팀원과 비교한다 */
export function chooseWorker(candidates: Candidate[], leadId: string, worker?: string, leadMarginPercent = DEFAULT_LEAD_MARGIN_PERCENT, freeAccountsFirst = DEFAULT_FREE_ACCOUNTS_FIRST, unlimitedAccountsFirst = DEFAULT_UNLIMITED_ACCOUNTS_FIRST): Candidate | undefined {
  const selected = worker?.trim()
  const eligible = candidates
    .filter(c => !selected || c.account.id === selected || c.account.provider === selected.toLowerCase())
    .map(candidate => ({ candidate, room: headroom(candidate.usage), group: candidate.usage.unlimited ? 'unlimited' as const : usageGroup(candidate.usage.windows) }))
    .filter(c => c.room >= 0)
    .sort((a, b) => b.room - a.room)
  const lead = eligible.find(c => c.candidate.account.id === leadId)
  const group = groupOrder(freeAccountsFirst, unlimitedAccountsFirst).find(g => eligible.some(c => c.group === g && c.candidate.account.id !== leadId))
  const teammate = eligible.find(c => c.group === group && c.candidate.account.id !== leadId)
  if (!teammate) return lead?.candidate
  // leadMarginPercent: 같은 묶음 비교 창의 남은 양 차이(%p). 한도 없는 묶음은 비교할 양이 없어 팀원에게 맡긴다
  if (lead && group !== 'unlimited' && lead.group === teammate.group && lead.room >= teammate.room + leadMarginPercent) return lead.candidate
  return teammate.candidate
}
export function delegationNote(candidates: Candidate[], weeklyWarnPercent = DEFAULT_WEEKLY_WARN_PERCENT): string | undefined {
  // 맡길 곳은 dispatch_tasks에서 worker를 비우면 chooseWorker가 규칙대로 고른다. 여기서는 7일 경고만 알린다.
  const warnings = candidates.flatMap(c => { const p = weeklyWarning(c.usage, weeklyWarnPercent); return p === undefined ? [] : [`${c.account.name} seven-day usage warning (${p}%)`] })
  return warnings.join(', ') || undefined
}

/** 팀원 후보 한 명의 상태(로그인·제외·사용량). usage가 없으면 사용량을 못 읽은 것 */
export type TeamAccount = { account: Account & { workerModel: string; teamExcluded?: boolean }; login: 'ok' | 'logged_out'; usage: Usage | null }
/** autoExcluded: 단독으로 바뀐 동안 자동으로 빠진 계정(직접 제외 제외)별 이유(reasons의 같은 글) */
export type TeamMode = { solo: boolean; reasons: string[]; keep: boolean; teammateStopPercent: number; stoppedByUsage: boolean; autoExcluded: Record<string, string> }
export function atTeammateStop(usage: Usage, teammateStopPercent: number): boolean {
  return usage.windows.some(w => w.percent >= teammateStopPercent)
}
/** 팀 계속 쓰기를 요청한 대화에서는 배정 중단 기준을 넘은 팀원도 맡을 수 있다. */
export function teamMode(accounts: TeamAccount[], leadId: string, keep: boolean, teammateStopPercent = DEFAULT_TEAMMATE_STOP_PERCENT, audience: 'screen' | 'ai' | 'summary' = 'summary'): TeamMode {
  const reasons: string[] = [], auto: Record<string, string> = {}
  let available = false, stopped = false
  for (const { account, login, usage } of accounts) {
    if (account.id === leadId) continue
    const reason = account.teamExcluded ? (audience === 'ai' ? 'excluded' : t('ai:excluded')) : login !== 'ok' ? (audience === 'ai' ? 'signed out' : t('ai:loggedOut')) : !usageKnown(usage) ? (audience === 'ai' ? 'usage unknown' : audience === 'screen' ? t('ai:unknown') : t('ai:unknownUsage'))
      : usage.blocked ? (audience === 'ai' ? 'blocked' : t('ai:blocked', { reason: usage.blocked.reason }))
      : headroom(usage) < 0 ? (audience === 'ai' ? 'at limit' : t('ai:limit')) : undefined
    if (reason) {
      reasons.push(`${account.name} ${reason}`)
      if (!account.teamExcluded) auto[account.id] = reasons[reasons.length - 1]
    }
    else if (usage && !keep && atTeammateStop(usage, teammateStopPercent)) {
      stopped = true
      reasons.push(audience === 'ai' ? `${account.name} usage at or above ${teammateStopPercent}%` : t('ai:overThreshold', { name: account.name, percent: teammateStopPercent }))
      auto[account.id] = reasons[reasons.length - 1]
    }
    else available = true
  }
  if (!available && !reasons.length) reasons.push(audience === 'ai' ? 'no other accounts' : t('ai:noOther'))
  return { solo: !available, reasons: available ? [] : reasons, keep, teammateStopPercent, stoppedByUsage: !available && stopped, autoExcluded: available ? {} : auto }
}
