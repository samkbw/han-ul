import { useLayoutEffect, useRef } from 'react'
import type { LeadUsageChoice, LeadUsageNotice } from '@shared/leadUsage'
import { DialogHead } from './DialogHead'

function UsageDetails({ notice }: { notice: LeadUsageNotice }) {
  return <ul>{notice.windows.map(window => {
    const minutes = window.resetsAt ? Math.max(0, Math.ceil((window.resetsAt * 1000 - Date.now()) / 60000)) : null
    const hours = minutes === null ? 0 : Math.floor(minutes / 60)
    return <li key={window.label}>{window.label} 사용량 {Math.round(window.percent)}% · {minutes === null
      ? '갱신 시각 알 수 없음' : `${hours ? `${hours}시간 ` : ''}${minutes % 60}분 후 갱신`}</li>
  })}</ul>
}

export function LeadUsageBanner({ notice, onClose, onMute }: { notice: LeadUsageNotice; onClose: () => void; onMute: () => void }) {
  return <div className="lead-usage-banner">
    <div role="status">
      <UsageDetails notice={notice} />
      <p>{notice.busy ? '진행 중인 작업이 끝날 때까지 새 요청은 잠시 기다려 주세요.' : '현재 전환할 수 있는 계정의 여유가 확인되지 않았습니다.'}</p>
    </div>
    <div className="lead-usage-banner-actions">
      <button type="button" onClick={() => { console.info('[대화] 사용량 안내 닫기'); onClose() }}>닫기</button>
      <button type="button" onClick={() => { console.info('[대화] 사용량 안내 갱신까지 숨기기'); onMute() }}>갱신까지 숨기기</button>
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

  return <dialog ref={dialog} className="modal lead-usage-dialog" aria-label="리드 변경 안내"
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
    <DialogHead onClose={onClose}><h3>리드를 전환하고 보낼까요?</h3></DialogHead>
    <UsageDetails notice={notice} />
    <p>추천 리드: {notice.target?.name}</p>
    <p>‘갱신까지 묻지 않기’를 선택해도 이 메시지는 현재 리드에게 보내요.</p>
    <div className="dialog-actions">
      <button ref={first} type="button" className="primary" onClick={() => onChoice('switch')}>전환 후 보내기</button>
      <button type="button" onClick={() => onChoice('keep')}>현재 리드로 보내기</button>
      <button type="button" onClick={() => onChoice('mute')}>갱신까지 묻지 않기</button>
    </div>
  </dialog>
}
