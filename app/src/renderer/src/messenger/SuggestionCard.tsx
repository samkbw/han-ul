import { useEffect, useState } from 'react'
import type { LastLead } from '@shared/ipc-types'
import type { Suggestion, SuggestionAction } from '@shared/messenger'
import { t } from '../../../shared/i18n'
import { api, errText } from '../api'
import { providerLabel } from '../team'
import type { AlertView } from './RoomParts'

export type SuggestionLead = { provider: LastLead['provider']; accountId?: string } | null | undefined

export function SuggestionCard({ showAlerts, roomId, alertId, enabled, lead, onComplete, onProceed, onError }: {
  showAlerts: (view?: AlertView) => React.ReactNode
  roomId: string; alertId: string; enabled: boolean; lead: SuggestionLead
  onComplete: () => void; onProceed: (text: string) => Promise<boolean>; onError: (text: string) => void
}) {
  const [state, setState] = useState<Suggestion | null>(null)
  const [busy, setBusy] = useState<SuggestionAction | null>(null)
  const [opened, setOpened] = useState(false)
  const [progress, setProgress] = useState('')
  const request = (action: SuggestionAction) =>
    api.invoke('messenger.suggestion', roomId, action, lead?.provider, lead?.accountId, action === 'progress' ? progress : undefined)
  useEffect(() => {
    if (lead === undefined) return
    let alive = true
    setBusy(enabled && lead ? 'open' : null)
    void request('open').then(result => { if (alive) setState(result) })
      .catch(error => { if (alive) onError(errText(error)) }).finally(() => { if (alive) { setBusy(null); setOpened(true) } })
    return () => { alive = false }
  }, [roomId, alertId, enabled, !!lead, lead === undefined])
  async function act(action: SuggestionAction) {
    if (busy) return
    if (!lead && action !== 'later') { onError(t('main:chooseChatAccount')); return }
    setBusy(action)
    try {
      if (action === 'started' && (state?.kind !== 'task' || !await onProceed(t('messenger:request', { task: state.task })))) return
      setState(await request(action))
    } catch (e) { onError(errText(e)) } finally { setBusy(null) }
  }
  if (!opened && !busy) return showAlerts({ hideButtons: true, hideQuestion: true })
  if (busy === 'started' || state?.kind === 'started') return showAlerts({ hideQuestion: true })
  if (busy === 'later' || !busy && (!state || state.kind === 'later')) return showAlerts()
  if (!busy && state?.kind === 'check') return showAlerts({ hideButtons: true, hideQuestion: true, check: {
    text: t('messenger:finished'),
    buttons: <>
      <button className="small" onClick={onComplete}>{t('common:done')}</button>
      <button className="small" onClick={() => act('resume')}>{t('messenger:resume')}</button>
    </>
  } })
  return <>{showAlerts({ hideButtons: !!busy || state?.kind !== 'failed', hideQuestion: true })}<article className="chat-message ai lead" aria-live="polite">
    <div className="msg-who provider-mark" data-provider={lead?.provider}>{lead && providerLabel(lead.provider)}{t('chat:leadSuffix')}</div>
    {busy ? t('messenger:thinking') : state?.kind === 'task' ? <>
      <div>{t('messenger:question', { task: state.task })}</div>
      <div className="schedule-actions">
        <button className="small" onClick={() => act('started')}>{t('messenger:proceed')}</button>
        <button className="small" onClick={() => act('later')}>{t('messenger:defer')}</button>
      </div>
    </> : state?.kind === 'progress' ? <>
      <label>{t('messenger:progress')} <input value={progress} onChange={e => setProgress(e.target.value)} /></label>
      <div className="schedule-actions">
        <button className="small" disabled={!progress.trim()} onClick={() => act('progress')}>{t('messenger:resume')}</button>
      </div>
    </> : t('messenger:failure')}
  </article></>
}
