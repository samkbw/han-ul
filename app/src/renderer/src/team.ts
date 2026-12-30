import { formatDate, formatNumber } from '../../shared/i18n/format'
import { t } from '../../shared/i18n'
// AI 팀 줄 (순수 함수): `연결 : N AI` · `리드 : Claude ▾`. 팀 줄에는 리드(계정 별칭)만, 다른 계정·사용량은 AI 팀 목록에.
import type { Provider, TeamActivity, TeamMember, Usage } from '../../shared/ipc-types'
import { TEAM_LABELS } from './teamLabels'
import { usageWindowKind } from '../../shared/usageWindows'

export const providerLabel = (p: Provider): string => p === 'claude' ? 'Claude' : 'Codex'
export const ACTIVITY_LABEL: Record<TeamActivity, string> = { get idle() { return t('ai:idle') }, get chat() { return t('ai:chatting') }, get work() { return t('ai:busy') } }

export interface TeamStripData { count: number; lead: string; leadAccountId: string | null }

/** lead: 대화의 리드(계정 id가 있으면 그 계정, 없으면 그 AI의 기본 계정). 계정 별칭만 보인다(아직 팀을 못 읽었으면 AI 이름) */
export function teamStrip(members: readonly TeamMember[], lead: { provider: Provider; model: string; accountId?: string | null } | null): TeamStripData {
  const leadMember = lead?.accountId ? members.find(m => m.accountId === lead.accountId)
    : lead ? members.find(m => m.provider === lead.provider && m.isDefault) ?? members.find(m => m.provider === lead.provider) : undefined
  const count = members.length
  const leadText = lead ? TEAM_LABELS.lead(leadMember?.name || providerLabel(lead.provider)) : TEAM_LABELS.noLead
  return { count, lead: leadText, leadAccountId: leadMember?.accountId ?? lead?.accountId ?? null }
}

function resetDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return t('ai:duration', {
    first: t('ai:days', { count: Math.floor(hours / 24) }),
    second: t('ai:hours', { count: hours % 24 })
  })
  if (hours > 0) return t('ai:duration', {
    first: t('ai:hours', { count: hours }),
    second: t('ai:minutes', { count: minutes % 60 })
  })
  return t('ai:minutes', { count: minutes })
}

export function usageWindows(usage: Usage | null | undefined, now: number) {
  const name = (w: Usage['windows'][number]) => { const kind = usageWindowKind(w); return kind === 'five_hour' ? t('ai:fiveHours') : kind === 'seven_day' ? t('ai:sevenDays') : w.label.replaceAll('_', ' ') }
  return (usage?.windows ?? []).filter(w => Number.isFinite(w.percent)).map(w => {
    const reset = w.resetsAt && new Date(w.resetsAt * 1000)
    const label = `${name(w)} ${formatNumber(Math.round(w.percent))}%`
    if (!reset || !Number.isFinite(reset.getTime())) return { text: label, title: TEAM_LABELS.resetUnknown }
    const minutes = Math.ceil((reset.getTime() - now) / 60_000)
    const remaining = minutes <= 0 ? TEAM_LABELS.resetPassed : TEAM_LABELS.resetIn(resetDuration(minutes))
    return { text: `${label} · ${remaining}`, title: TEAM_LABELS.resetAt(formatDate(reset, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', timeZoneName: 'short' })) }
  })
}

/** 리드를 바꿀 수 있는 AI(지금 리드 말고 연결된 것) */
