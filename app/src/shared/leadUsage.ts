import type { Provider, Usage } from '../main/adapters/types'
import { usageWindowKind, windowPeriod } from './usageWindows'

export type LeadUsageTarget = { id: string; name: string; provider: Provider }
export type LeadUsageNotice = {
  accountId: string
  windows: Usage['windows']
  muteUntil: number
  target?: LeadUsageTarget
  busy: boolean
}
export type LeadUsageChoice = { action: 'keep' | 'mute' | 'switch'; notice: LeadUsageNotice }
export type ComposerSendResult = { id: string; sent: boolean; notice?: LeadUsageNotice; account?: LeadUsageTarget }


export function liveUsageWindows(usage: Usage | null, now: number): Usage['windows'] {
  return (usage?.windows ?? []).filter(w => Number.isFinite(w.percent) &&
    (w.resetsAt ? w.resetsAt * 1000 > now : now - usage!.checkedAt < 60000))
}

export function leadLimitWindows(windows: Usage['windows']): Usage['windows'] {
  return windows.flatMap(w => {
    const kind = usageWindowKind(w)
    return kind ? [{ ...w, label: windowPeriod({ key: kind })! }] : []
  })
}

export const LEAD_USAGE_THRESHOLD = 80

export type TeamLimitChoice = { kind: 'continue' } | { kind: 'leadOnly' } | { kind: 'teammateOnly'; accountId: string }
export type TeamLimitPromptInfo = {
  canContinue: boolean
  unavailable?: (LeadUsageTarget & { lead: boolean; percent?: number; reason: string })[]
  accounts: (LeadUsageTarget & { percent: number; lead: boolean })[]
}
export type TeamLimitPhase = 'waiting' | 'continue' | 'partial' | 'leadOnly' | 'teammateOnly'

export function usagePrompt(phase?: TeamLimitPhase): 'team' | 'lead' | 'none' {
  return phase === 'waiting' ? 'team' : phase && phase !== 'partial' ? 'none' : 'lead'
}
