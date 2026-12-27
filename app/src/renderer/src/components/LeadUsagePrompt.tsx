import { t } from '../../../shared/i18n'
import { useLayoutEffect, useRef } from 'react'
import type { LeadUsageChoice, LeadUsageNotice } from '@shared/leadUsage'
import { DialogHead } from './DialogHead'

function UsageDetails({ notice }: { notice: LeadUsageNotice }) {
  return <ul>{notice.windows.map(window => {
    const minutes = window.resetsAt ? Math.max(0, Math.ceil((window.resetsAt * 1000 - Date.now()) / 60000)) : null
    const hours = minutes === null ? 0 : Math.floor(minutes / 60)
    return <li key={window.label}>{t('chat:usageLine', { label: window.label, percent: Math.round(window.percent) })} · {minutes === null
      ? t('chat:resetUnknown') : hours ? t('chat:resetHours', { hours, minutes: minutes % 60 }) : t('chat:resetMinutes', { minutes })}</li>
  })}</ul>
}

export function LeadUsageBanner({ notice, onClose, onMute }: { notice: LeadUsageNotice; onClose: () => void; onMute: () => void }) {
  return <div className="lead-usage-banner">
    <div role="status">
      <UsageDetails notice={notice} />
      <p>{notice.busy ? t('chat:usageBusy') : t('chat:usageNoAccounts')}</p>
    </div>
    <div className="lead-usage-banner-actions">
      <button type="button" onClick={() => { console.info('[대화] 사용량 안내 닫기'); onClose() }}>{t('common:close')}</button>
      <button type="button" onClick={() => { console.info('[대화] 사용량 안내 갱신까지 숨기기'); onMute() }}>{t('chat:hideUntilReset')}</button>
    </div>
  </div>
}

export function LeadUsagePrompt({ notice, onChoice, onClose }: {
  notice: LeadUsageNotice
  onChoice: (action: LeadUsageChoice['action']) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const first = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    dialog.current?.showModal()
    first.current?.focus()
  }, [])

  return <dialog ref={dialog} className="modal lead-usage-dialog" aria-label={t('chat:leadChangeNotice')}
    onCancel={event => { event.preventDefault(); onClose() }}
    onKeyDown={event => {
      // 좌우·위아래 방향키 모두 버튼 사이를 옮긴다
      const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown'
      if (!forward && event.key !== 'ArrowLeft' && event.key !== 'ArrowUp') return
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.dialog-actions button'))
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
      if (current < 0) return
      event.preventDefault()
      const step = forward ? 1 : -1
      buttons[(current + step + buttons.length) % buttons.length]?.focus()
    }}>
    <DialogHead onClose={onClose}><h3>{t('chat:switchAndSendTitle')}</h3></DialogHead>
    <UsageDetails notice={notice} />
    <p>{t('chat:suggestedLead', { name: notice.target?.name ?? '' })}</p>
    <p>{t('chat:muteHint')}</p>
    <div className="dialog-actions">
      <button ref={first} type="button" className="primary" onClick={() => onChoice('switch')}>{t('chat:switchAndSend')}</button>
      <button type="button" onClick={() => onChoice('keep')}>{t('chat:keepLeadSend')}</button>
      <button type="button" onClick={() => onChoice('mute')}>{t('chat:muteUntilReset')}</button>
    </div>
  </dialog>
}
