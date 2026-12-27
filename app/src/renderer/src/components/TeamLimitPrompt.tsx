import { useState, type KeyboardEvent } from 'react'
import { t } from '../../../shared/i18n'
import type { TeamLimitChoice, TeamLimitPromptInfo } from '@shared/leadUsage'
import { api, errText } from '../api'
type AccountOption = TeamLimitPromptInfo['accounts'][number] | NonNullable<TeamLimitPromptInfo['unavailable']>[number]

function moveChoice(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
  const index = buttons.indexOf(event.target as HTMLButtonElement)
  if (index < 0) return
  event.preventDefault()
  const step = event.key === 'ArrowDown' ? 1 : -1
  buttons[(index + step + buttons.length) % buttons.length].focus()
}

export function TeamLimitPrompt({ conversationId, limit, percent }: {
  conversationId: string
  limit: TeamLimitPromptInfo
  percent: number
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const choose = async (choice: TeamLimitChoice) => {
    setSaving(true)
    setError('')
    try { await api.invoke('team.chooseLimit', conversationId, choice) }
    catch (e) { setError(errText(e)) }
    finally { setSaving(false) }
  }
  const accounts = [...limit.accounts, ...(limit.unavailable ?? [])]
  const lead = accounts.find(account => account.lead)
  const row = (name: string, description: string, choice: TeamLimitChoice, disabled: boolean) =>
    <button type="button" disabled={saving || disabled} onClick={() => void choose(choice)}>
      <strong>{name}</strong><span>{description}</span>
    </button>
  const accountRow = (account: AccountOption) => {
    const label = account.lead ? t('ai:teamLimitLead') : t('ai:teamLimitTeammate', { name: account.name })
    const detail = [account.lead && account.name, account.percent !== undefined && account.percent + '%'].filter(Boolean).join(' · ')
    const reason = 'reason' in account ? account.reason : undefined
    const description = reason ?? (account.lead ? t('ai:teamLimitLeadHint') : t('ai:teamLimitTeammateHint'))
    return row(detail ? label + ' (' + detail + ')' : label, description,
      account.lead ? { kind: 'leadOnly' } : { kind: 'teammateOnly', accountId: account.id }, !!reason)
  }
  return <section className="team-limit-card" aria-label={t('ai:teamLimitTitle')} onKeyDown={moveChoice}>
    <p role="status">{t('ai:teamLimitWarning', { percent })}</p>
    {!limit.accounts.length && <p>{t('ai:teamLimitNone')}</p>}
    {row(t('ai:teamLimitContinue'), limit.canContinue ? t('ai:teamLimitCompare') : t('ai:teamLimitUnavailable'),
      { kind: 'continue' }, !limit.canContinue)}
    {lead ? accountRow(lead) : row(t('ai:teamLimitLead'), t('ai:teamLimitLeadUnavailable'), { kind: 'leadOnly' }, true)}
    {accounts.filter(account => !account.lead).map(account => <div key={account.id}>{accountRow(account)}</div>)}
    {error && <p role="alert" className="error-text">{error}</p>}
  </section>
}
