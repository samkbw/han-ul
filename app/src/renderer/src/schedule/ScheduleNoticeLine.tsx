import { noticeText, noticeTitle, type Occurrence, type ScheduleNotice } from '../../../shared/schedule'

export function ScheduleNoticeLine({ notice, count, next, busy, onMark, onDismiss, onPrepare, onNext, targetRef }: {
  notice?: ScheduleNotice; count: number; next?: Occurrence; busy: boolean
  onMark: (item: Occurrence, state: 'complete' | 'later') => void
  onDismiss: (key: string) => void; onPrepare: (item: Occurrence) => React.ReactNode; onNext: () => void
  targetRef?: React.Ref<HTMLDivElement>
}) {
  if (!notice) return next && <div className="schedule-notice">
    <span>다음 일정 · {next.date} {next.time ?? '하루 중'} {next.title}</span>
  </div>
  const first = notice.items[0]
  return <div ref={targetRef} className="schedule-notice">
    <div className="schedule-notice-main">
      <span role="status">{notice.kind === 'check' ? noticeText(notice) : noticeTitle(notice)}{count > 1 && ` · 외 ${count - 1}건`}</span>
      {notice.kind === 'check' ? <div className="schedule-actions">
        <button className="small" disabled={busy} onClick={() => onMark(first, 'complete')}>완료</button>
        <button className="small" disabled={busy} onClick={() => onMark(first, 'later')}>아직</button>
      </div> : <div className="schedule-actions">
        {first && !first.completed && onPrepare(first)}
        <button className="small" disabled={busy} onClick={() => onDismiss(notice.key)} aria-label="일정 알림 닫기">×</button>
      </div>}
      {count > 1 && <button className="small" onClick={onNext}>다음 알림</button>}
    </div>
  </div>
}
