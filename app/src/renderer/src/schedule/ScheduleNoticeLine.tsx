import React from 'react'
import { t } from '../../../shared/i18n'
import { formatScheduleDate, formatScheduleTime } from '../../../shared/i18n/format'
import { noticeText, noticeTitle, type Occurrence, type ScheduleNotice } from '../../../shared/schedule'

export function ScheduleNoticeLine({ notice, count, next, busy, onMark, onDismiss, onPrepare, onNext, targetRef }: {
  notice?: ScheduleNotice; count: number; next?: Occurrence; busy: boolean
  onMark: (item: Occurrence, state: 'complete' | 'later') => void
  onDismiss: (key: string) => void; onPrepare: (item: Occurrence) => React.ReactNode; onNext: () => void
  targetRef?: React.Ref<HTMLDivElement>
}) {
  if (!notice) return next && <div className="schedule-notice">
    <span>{t('schedule:nextEvent', { date: formatScheduleDate(next.date), time: next.time ? formatScheduleTime(next.time) : t('schedule:anyTime'), title: next.title })}</span>
  </div>
  const first = notice.items[0]
  return <div ref={targetRef} className="schedule-notice">
    <div className="schedule-notice-main">
      <span role="status">{notice.kind === 'check' ? noticeText(notice) : noticeTitle(notice)}{count > 1 && t('schedule:moreAlerts', { count: count - 1 })}</span>
      {notice.kind === 'check' ? <div className="schedule-actions">
        <button className="small" disabled={busy} onClick={() => onMark(first, 'complete')}>{t('common:done')}</button>
        <button className="small" disabled={busy} onClick={() => onMark(first, 'later')}>{t('common:notYet')}</button>
      </div> : <div className="schedule-actions">
        {first && !first.completed && onPrepare(first)}
        <button className="small" disabled={busy} onClick={() => onDismiss(notice.key)} aria-label={t('schedule:dismiss')}>×</button>
      </div>}
      {count > 1 && <button className="small" onClick={onNext}>{t('schedule:nextAlert')}</button>}
    </div>
  </div>
}
