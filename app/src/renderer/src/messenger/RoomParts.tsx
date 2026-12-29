import { t } from '../../../shared/i18n'
import { formatDate } from '../../../shared/i18n/format'
import { Trans } from 'react-i18next'
import { useState } from 'react'
import { LONG_ROOM_USER_MESSAGES, type MessengerAlert } from '@shared/messenger'
import { distinctAlerts } from '../schedule/work'
import { WorkCard } from './WorkList'

/** 일정 방 알림의 표시 상태. 정하지 않으면 질문 문장과 버튼을 모두 보인다 */
export interface AlertView {
  /** 대화 시작·완료 버튼 숨김 */
  hideButtons?: boolean
  /** 작업 제안이나 완료 확인이 대신 묻는 동안 알림의 질문 문장 숨김 */
  hideQuestion?: boolean
  /** 마지막 알림 메시지에 넣는 완료 확인 */
  check?: { text: string; buttons: React.ReactNode }
}

export function MessengerAlerts({ view, alerts, summary, archived }: {
  view?: AlertView; alerts: readonly MessengerAlert[]; summary: boolean; archived: boolean
}) {
  const rows = distinctAlerts(alerts)
  if (!rows.length) return null
  const card = (alert: MessengerAlert) => <WorkCard key={alert.scheduleId + ':' + alert.scheduleDate}
    item={{ ...alert, id: alert.scheduleId, date: alert.scheduleDate, overdueCount: alert.overdueCount ?? undefined }} alert={alert}
    archived={archived || !alert.actionable || view?.hideButtons}
    past={summary && alert.summaryGroup === 'past'}
    body={summary ? alert.body : undefined} />
  if (!summary) return <>
    {rows.map(alert => <article key={alert.id} className="chat-message messenger-notice" aria-label={t('common:scheduleAlert')}>
      <div className="messenger-alert-from">{t('messenger:alertHeading')}<time>{formatDate(alert.createdAt, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time></div>
      {alert.started || archived || !alert.actionable || view?.hideButtons ? alert.title : card(alert)}
      {alert.body && (alert.summaryGroup === 'notes' || !view?.hideQuestion && !alert.started) && <p>{alert.body}</p>}
    </article>)}
    {view?.check && <div className="messenger-notice"><p>{view.check.text}</p><div className="schedule-actions">{view.check.buttons}</div></div>}
  </>
  const groups = { past: t('schedule:pastEvents'), today: t('schedule:today'), ongoing: t('schedule:ongoing'), task: t('schedule:tasks') }
  return <div className="messenger-alerts">
      <p className="muted">{t('messenger:summaryHint')}</p>
      {Object.entries(groups).map(([key, label]) => {
        const items = rows.filter(a => (a.summaryGroup && a.summaryGroup !== 'notes' ? a.summaryGroup : a.scheduleDate ? 'today' : 'task') === key)
        return items.length > 0 && <section key={key}><h3>{label}</h3>{items.map(card)}</section>
      })}
  </div>
}

/** 완료한 방(읽기 전용): 입력칸 대신 */
export function CompletedRoomBar({ onReopen, onContinue }: { onReopen: () => void; onContinue: () => void }) {
  return <div className="messenger-completed" role="status">
    <span>{t('messenger:completed')}</span>
    <button className="small" onClick={onReopen}>{t('messenger:reopen')}</button>
    <button className="small" onClick={onContinue}>{t('messenger:startNew')}</button>
  </div>
}

/** 방이 길어지면 막지 않고 한 줄 안내(닫을 수 있음) */
export function LongRoomHint({ userMessages, onContinue }: { userMessages: number; onContinue: () => void }) {
  const [closed, setClosed] = useState(false)
  if (closed || userMessages < LONG_ROOM_USER_MESSAGES) return null
  return <div className="messenger-long-hint" role="note">
    <span><Trans ns="messenger" i18nKey="longHint" components={{ button: <button className="link" onClick={onContinue} /> }} /></span>
    <button className="icon-btn" aria-label={t('messenger:dismissHint')} onClick={() => { console.info('[메신저] 긴 방 안내 닫기'); setClosed(true) }}>×</button>
  </div>
}
