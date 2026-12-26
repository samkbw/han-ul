import type { ClaudePendingInput } from '@shared/ipc-types'
import './pendingSend.css'

const waitLabels = {
  'team-result': '팀원 결과 처리 후 전송',
  'background-turn': '백그라운드 작업 처리 후 전송',
  compacting: '압축 중'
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
    <span className="pending-send-label">{reason ? `대기 중 · ${waitLabels[reason]}` : status}</span>
    <span className="pending-send-text">{text}</span>
    {!!images && <span className="pending-send-label">첨부 {images}</span>}
    {onAction && <>
      <button type="button" disabled={busy} onClick={() => onAction(true)}>수정</button>
      <button type="button" disabled={busy} onClick={() => onAction(false)}>취소</button>
    </>}
    {sendNow && <button type="button" disabled={busy || sendNow.disabled} onClick={sendNow.run}>{sendNow.label}</button>}
  </li>
}
