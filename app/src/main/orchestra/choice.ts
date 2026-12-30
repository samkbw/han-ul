import type { LoginStatus } from '../../shared/ipc-types'
import type { TeamLimitChoice, TeamLimitPhase, TeamLimitPromptInfo } from '../../shared/leadUsage'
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
export function chooseWorker(candidates: Candidate[], leadId: string, worker?: string, leadMarginPercent = DEFAULT_LEAD_MARGIN_PERCENT, freeAccountsFirst = DEFAULT_FREE_ACCOUNTS_FIRST, unlimitedAccountsFirst = DEFAULT_UNLIMITED_ACCOUNTS_FIRST, comparePeak = false): Candidate | undefined {
  const selected = worker?.trim()
  const eligible = candidates
    .filter(c => !selected || c.account.id === selected || c.account.provider === selected.toLowerCase())
    .map(candidate => ({ candidate, room: headroom(candidate.usage), group: candidate.usage.unlimited ? 'unlimited' as const : usageGroup(candidate.usage.windows) }))
    .filter(c => c.room >= 0)
    .sort((a, b) => b.room - a.room)
  if (comparePeak) {
    return eligible.sort((a, b) => peakUsage(a.candidate.usage) - peakUsage(b.candidate.usage)
      || Number(a.candidate.account.id === leadId) - Number(b.candidate.account.id === leadId))[0]?.candidate
  }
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
export type TeamAccount = { account: Account & { workerModel: string; teamExcluded?: boolean }; login: LoginStatus; usage: Usage | null }
export type TeamMode = {
  solo: boolean
  reasons: string[]
  keep: boolean
  teammateStopPercent: number
  stoppedByUsage: boolean
  autoExcluded: Record<string, string>
  phase?: TeamLimitPhase
  teammateId?: string
  limit?: TeamLimitPromptInfo
}
export type TeamSelection = (TeamLimitChoice | { kind: 'waiting' }) & { stopped: string[] }

function peakUsage(usage: Usage): number {
  return Math.max(0, ...usage.windows.map(w => w.percent))
}
export function atTeammateStop(usage: Usage, teammateStopPercent: number): boolean {
  return usage.windows.some(w => w.percent >= teammateStopPercent)
}
/** 새 조회로 확인한 계정만 초과 목록에서 뺀다. 미리 켠 스위치는 첫 발동 전까지 빈 목록이다. 리드까지 기준 이상일 때만 사용자에게 묻고, 리드에 여유가 있으면 자동 단독이 된다. */
export function decideTeam(accounts: TeamAccount[], leadId: string, previous: TeamSelection | undefined, threshold: number, fresh: boolean) {
  const known = accounts.filter(row => row.login === 'ok' && !row.account.teamExcluded && usageKnown(row.usage))
  const teammates = known.filter(row => row.account.id !== leadId)
  const over = teammates.filter(row => atTeammateStop(row.usage!, threshold))
  const available = teammates.some(row => headroom(row.usage!) >= 0 && !atTeammateStop(row.usage!, threshold))
  const stopped = new Set(previous?.stopped)
  const returned = fresh ? known.filter(row => stopped.has(row.account.id) && !atTeammateStop(row.usage!, threshold)) : []
  for (const row of returned) stopped.delete(row.account.id)
  if (previous?.kind === 'leadOnly' || previous?.kind === 'teammateOnly') {
    if (!returned.length) {
      if (previous.kind === 'leadOnly') return { selection: previous, phase: previous.kind, returned }
      const { accountId } = previous
      const target = accounts.find(row => row.account.id === accountId)
      if (target && target.account.id !== leadId && !target.account.teamExcluded && target.login === 'ok' &&
        (!target.usage || headroom(target.usage) >= 0)) {
        return { selection: previous, phase: previous.kind, returned }
      }
    }
    previous = undefined
    stopped.clear()
  }
  if (previous?.stopped.length || !available) {
    for (const row of over) stopped.add(row.account.id)
  }
  const ids = [...stopped]
  if (available || !ids.length) {
    const armed = previous?.kind === 'continue' && !previous.stopped.length
    const selection: TeamSelection | undefined = previous?.kind === 'continue' && (armed || ids.length)
      ? { kind: 'continue', stopped: ids } : undefined
    return { selection, phase: ids.length && selection ? 'partial' as const : undefined, returned }
  }
  if (!over.length) {
    const selection = previous?.kind === 'continue' ? { ...previous, stopped: ids } : previous
    return { selection, phase: undefined, returned }
  }
  const keep = previous?.kind === 'continue'
  if (keep && over.some(row => headroom(row.usage!) >= 0)) {
    return { selection: { kind: 'continue', stopped: ids } as TeamSelection, phase: 'continue' as const, returned }
  }
  const lead = accounts.find(row => row.account.id === leadId)?.usage
  const leadOver = !!lead && usageKnown(lead) && (headroom(lead) < 0 || atTeammateStop(lead, threshold))
  const selection: TeamSelection | undefined = keep ? { kind: 'continue', stopped: ids } : leadOver ? { kind: 'waiting', stopped: ids } : undefined
  return { selection, phase: leadOver ? 'waiting' as const : undefined, returned }
}

export function teamMode(accounts: TeamAccount[], leadId: string, keep: boolean, teammateStopPercent = DEFAULT_TEAMMATE_STOP_PERCENT, audience: 'screen' | 'ai' | 'summary' = 'summary', phase = decideTeam(accounts, leadId, keep ? { kind: 'continue', stopped: [] } : undefined, teammateStopPercent, true).phase): TeamMode {
  const reasons: string[] = [], auto: Record<string, string> = {}
  let available = false
  for (const { account, login, usage } of accounts) {
    if (account.id === leadId) continue
    const reason = account.teamExcluded ? (audience === 'ai' ? 'excluded' : t('ai:excluded'))
      : login === 'unknown' ? (audience === 'ai' ? 'sign-in status unknown' : t('ai:loginUnknown'))
      : login === 'logged_out' ? (audience === 'ai' ? 'signed out' : t('ai:loggedOut'))
      : !usageKnown(usage) ? (audience === 'ai' ? 'usage unknown' : audience === 'screen' ? t('ai:unknown') : t('ai:unknownUsage'))
      : usage.blocked ? (audience === 'ai' ? 'blocked' : t('ai:blocked', { reason: usage.blocked.reason }))
      : headroom(usage) < 0 ? (audience === 'ai' ? 'at limit' : t('ai:limit')) : undefined
    if (reason) {
      reasons.push(`${account.name} ${reason}`)
      if (!account.teamExcluded) auto[account.id] = reasons[reasons.length - 1]
    }
    else if (usage && phase !== 'continue' && phase !== 'teammateOnly' && atTeammateStop(usage, teammateStopPercent)) {
      reasons.push(audience === 'ai' ? `${account.name} usage at or above ${teammateStopPercent}%` : t('ai:overThreshold', { name: account.name, percent: teammateStopPercent }))
      auto[account.id] = reasons[reasons.length - 1]
    }
    else available = true
  }
  if (!available && !reasons.length) reasons.push(audience === 'ai' ? 'no other accounts' : t('ai:noOther'))
  const solo = phase === 'leadOnly' || (!available && phase !== 'waiting' && phase !== 'teammateOnly')
  const mode: TeamMode = { solo, reasons: available ? [] : reasons, keep, teammateStopPercent, stoppedByUsage: phase === 'waiting', autoExcluded: available ? {} : auto }
  if (phase) mode.phase = phase
  if (phase === 'waiting') {
    const options = accounts.flatMap(({ account, login, usage }) => {
      const lead = account.id === leadId
      if (login !== 'ok' || (!lead && account.teamExcluded) || !usageKnown(usage) || headroom(usage) < 0) return []
      return [{ id: account.id, name: account.name, provider: account.provider, lead, percent: peakUsage(usage) }]
    })
    mode.limit = { canContinue: options.some(row => !row.lead), accounts: options }
    // 선택할 수 없는 계정은 설명용으로만 전달한다.
    mode.limit.unavailable = accounts.flatMap(({ account, login, usage }) => {
      if (options.some(row => row.id === account.id)) return []
      const reason = login === 'unknown' ? t('ai:loginUnknown') : login === 'logged_out' ? t('ai:loggedOut') : account.teamExcluded ? t('ai:excluded')
        : usage?.blocked ? t('ai:blocked', { reason: usage.blocked.reason }) : usageKnown(usage) ? t('ai:limit') : t('ai:unknown')
      return [{ id: account.id, name: account.name, provider: account.provider, lead: account.id === leadId,
        percent: usage?.windows.length ? peakUsage(usage) : undefined, reason }]
    })
  }
  return mode
}
