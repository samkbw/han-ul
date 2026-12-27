// 메신저 방 안의 부분: 일정 알림 말풍선, 완료한 방 줄, 긴 방 안내
import { t } from '../../../shared/i18n'
import { formatDate } from '../../../shared/i18n/format'
import { Trans } from 'react-i18next'
import { useId, useRef, useState } from 'react'
import { LONG_ROOM_USER_MESSAGES, type MessengerAlert } from '@shared/messenger'
import { api, errText } from '../api'
import { confirmDialog } from '../confirm'
import { positionSchedulePopover } from '../schedule/ScheduleRecord'

const timeText = (at: number) => formatDate(at, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** 일정 알림은 한울만 보여 주는 받은 메시지(AI에는 답장할 때 함께 전달) */
export function MessengerAlerts({ alerts, summary, archived, onStart, onError }: {
  alerts: readonly MessengerAlert[]; summary: boolean; archived: boolean
  onStart: (alert: MessengerAlert) => Promise<void>; onError: (text: string) => void
}) {
  if (!alerts.length) return null
  const group = (rows: readonly MessengerAlert[]) => rows.map((alert, index) => <AlertRow key={alert.id} alert={alert} summary={summary}
    archived={archived || !summary && index < rows.length - 1} onStart={onStart} onError={onError} />)
  const tasks = summary ? alerts.filter(item => !item.scheduleDate) : []
  const ongoing = summary ? alerts.filter(item => item.summaryGroup === 'ongoing' && (archived || item.actionable)) : []
  const past = summary ? alerts.filter(item => item.scheduleDate && item.summaryGroup !== 'ongoing') : []
  return <div className="messenger-alerts">
    {summary ? <>
      {!!tasks.length && <section aria-label={t('schedule:tasks')}><h3>{t('schedule:tasks')}</h3>{group(tasks)}</section>}
      {!!ongoing.length && <section aria-label={t('schedule:ongoing')}><h3>{t('schedule:ongoing')}</h3>{group(ongoing)}</section>}
      {!!past.length && <section aria-label={t('schedule:pastEvents')}><h3>{t('schedule:pastEvents')}</h3>{group(past)}</section>}
    </> : group(alerts)}
  </div>
}

function AlertRow({ alert, summary, archived, onStart, onError }: {
  alert: MessengerAlert; summary: boolean; archived: boolean
  onStart: (alert: MessengerAlert) => Promise<void>; onError: (text: string) => void
}) {
  const menu = useId(), trigger = useRef<HTMLButtonElement>(null)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  function run(action: () => Promise<unknown>) {
    if (pending.current) return
    pending.current = true; setBusy(true)
    void action().catch(error => onError(errText(error))).finally(() => { pending.current = false; setBusy(false) })
  }
  const mark = (state: 'complete' | 'later' | 'cancelled' | 'deleted') =>
    api.invoke('schedule.mark', alert.scheduleId, alert.scheduleDate, state)
  function remove(action: 'drop' | 'delete') {
    const label = action === 'drop' ? t('messenger:drop') : t('common:delete')
    run(async () => {
      if (!await confirmDialog({ title: t('messenger:confirmRemove', { title: alert.title, action: label }), confirmLabel: label })) return
      if (action === 'drop') await api.invoke('schedule.drop', alert.scheduleId, alert.scheduleDate)
      else await mark('deleted')
    })
  }
  return <article className="messenger-alert" aria-label={t('common:scheduleAlert')}>
    {!summary && <span className="messenger-alert-from">{t('messenger:alertHeading')}<time>{timeText(alert.createdAt)}</time></span>}
    <strong>{alert.title}{summary && alert.summaryGroup === 'ongoing' && ` · ${alert.body}`}</strong>
    {alert.body && !(summary && alert.summaryGroup === 'ongoing') && <p>{alert.body}</p>}
    {!archived && <div className="schedule-actions">
      {alert.actionable && <>
        <button className="small" disabled={busy} onClick={() => run(() => onStart(alert))}>{alert.started ? t('messenger:continueChat') : t('messenger:startChat')}</button>
        <button className="small" disabled={busy} onClick={() => run(() => mark('complete'))}>{t('common:done')}</button>
        {summary && alert.scheduleDate && alert.summaryGroup !== 'ongoing' && <button className="small" disabled={busy || alert.status === 'later'} onClick={() => run(() => mark('later'))}>{t('common:notYet')}</button>}
      </>}
      <button type="button" ref={trigger} className="icon-btn" aria-label={t('common:menuFor', { name: alert.title })} popoverTarget={menu}>⋯</button>
      <div id={menu} popover="auto" className="schedule-menu" onToggle={event => positionSchedulePopover(event.currentTarget, trigger.current)}>
        <button className="small" disabled={alert.status === 'deleted'} popoverTarget={menu} popoverTargetAction="hide" onClick={() => run(() => api.invoke('schedule.openDetail', alert.scheduleId, alert.scheduleDate))}>{t('common:details')}</button>
        <button className="small" disabled={!alert.actionable} popoverTarget={menu} popoverTargetAction="hide" onClick={() => run(() => mark('cancelled'))}>{t('common:cancel')}</button>
        <button className="small" disabled={!alert.actionable} popoverTarget={menu} popoverTargetAction="hide" onClick={() => remove('drop')}>{t('messenger:drop')}</button>
        <button className="small" disabled={alert.status === 'deleted'} popoverTarget={menu} popoverTargetAction="hide" onClick={() => remove('delete')}>{t('common:delete')}</button>
      </div>
    </div>}
  </article>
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
