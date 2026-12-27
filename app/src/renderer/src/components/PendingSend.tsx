import { t } from '../../../shared/i18n'
import type { ClaudePendingInput } from '@shared/ipc-types'
import './pendingSend.css'

const waitLabels = {
  get 'team-result'() { return t('chat:waitTeam') },
  get 'background-turn'() { return t('chat:waitBackground') },
  get compacting() { return t('chat:compacting') }
}

export function PendingSend({ text, status, reason, images, onAction, sendNow, busy }: {
  text: string
  status: string
  reason?: ClaudePendingInput['pendingSendReason']
  images?: number
  onAction?: (edit: boolean) => void
  sendNow?: { label: string; disabled?: boolean; run: () => void }
  busy?: boolean
}) {
  return <li className="pending-send" title={text}>
    {!onAction && <span className="spinner" aria-hidden="true" />}
    <span className="pending-send-label">{reason ? `${t('chat:waiting')} · ${waitLabels[reason]}` : status}</span>
    <span className="pending-send-text">{text}</span>
    {!!images && <span className="pending-send-label">{t('chat:attachments', { total: images })}</span>}
    {onAction && <>
      <button type="button" disabled={busy} onClick={() => onAction(true)}>{t('common:edit')}</button>
      <button type="button" disabled={busy} onClick={() => onAction(false)}>{t('common:cancel')}</button>
    </>}
    {sendNow && <button type="button" disabled={busy || sendNow.disabled} onClick={sendNow.run}>{sendNow.label}</button>}
  </li>
}
