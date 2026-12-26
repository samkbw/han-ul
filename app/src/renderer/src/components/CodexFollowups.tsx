import { followUpMode } from '@shared/codexFollowups'
// Codex 다음 턴 대기 글 목록과 취소 (입력창 위에 붙여 쓴다)
import type { FollowupSnapshot } from '../../../main/conversation/followups'
import { PendingSend } from './PendingSend'
import './codexFollowups.css'

export function CodexFollowups({ snapshot, running, behavior, onCancel, onResume, onSendNow, sendingId, canResume = true }: {
  behavior?: import('@shared/codexFollowups').FollowUpSettings
  snapshot: FollowupSnapshot
  /** 답하는 중이면 단축키 안내를 보인다 */
  running: boolean
  onCancel: (id: string, edit: boolean) => void
  onResume: () => void
  onSendNow?: (id: string) => void
  sendingId?: string
  canResume?: boolean
}) {
  const { items, paused, error } = snapshot
  const mode = behavior ? followUpMode(behavior.mode, false, behavior.modes) : 'steer'
  const alternate = behavior?.modes.includes('queue') && behavior.modes.includes('steer')
    ? followUpMode(behavior.mode, true, behavior.modes) : undefined
  if (!running && items.length === 0 && !error) return null
  return (
    <div className="codex-followups" role="region" aria-label="다음 턴 대기 중인 메시지">
      {running && (
        <div className="codex-followups-hints">
          <span><kbd>Enter</kbd> {mode === 'queue' ? '다음 턴에 예약' : mode === 'interrupt' ? '중단 후 보내기' : '현재 턴에 바로 추가'}</span>
          {alternate && <span><kbd>Ctrl+Shift+Enter</kbd> {alternate === 'queue' ? '이번 메시지를 대기열에 추가' : '이번 메시지를 현재 작업에 추가'}</span>}
        </div>
      )}
      {items.length > 0 && (
        <ul className="codex-followups-list">
          {items.map(item => <PendingSend key={item.id} text={item.text} images={item.images}
            status={item.status === 'sending' ? '보내는 중' : paused ? '일시정지' : '대기'}
            busy={item.status === 'sending' || item.id === sendingId}
            sendNow={snapshot.canSendNow && onSendNow ? { label: '지금 보내기', run: () => onSendNow(item.id) } : undefined}
            onAction={item.status === 'sending' ? undefined : edit => onCancel(item.id, edit)} />)}
        </ul>
      )}
      {error && <div className="codex-followups-error" role="alert">{error}</div>}
      {paused && items.length > 0 && <button type="button" className="codex-followups-resume" disabled={!canResume}
        title={canResume ? undefined : 'Codex 리드로 돌아오면 이어서 보낼 수 있습니다.'} onClick={onResume}>이어서 보내기</button>}
    </div>
  )
}
