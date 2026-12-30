import { useState } from 'react'
import type { MessengerAlert } from '@shared/messenger'
import type { Occurrence, ScheduleSettings } from '@shared/schedule'
import { t } from '../../../shared/i18n'
import { formatScheduleDate } from '../../../shared/i18n/format'
import { api, errText } from '../api'
import { ScheduleEditor } from '../schedule/ScheduleDialog'
import { scheduleRecordSummary } from '../schedule/ScheduleRecord'
import { useSchedulePanel } from '../schedule/useSchedulePanel'
import { overdue, type Work } from '../schedule/work'
import { WorkActions } from '../schedule/WorkActions'
import { useMessengerRooms } from './useMessenger'

export function WorkCard({ item, alert, past, archived, body }: {
  item: Work; alert?: MessengerAlert; past?: boolean; archived?: boolean; body?: string
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editor, setEditor] = useState<{ item: Occurrence; settings: ScheduleSettings }>()
  function run(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    void work().catch(e => setError(errText(e))).finally(() => setBusy(false))
  }
  const actions = (part: 'main' | 'more') => !archived && <WorkActions item={item} alert={alert} past={past}
    part={part} disabled={busy} run={run}
    complete={() => run(() => api.invoke('schedule.mark', item.id, item.date, 'complete'))}
    change={() => run(async () => {
      const [record, settings] = await Promise.all([api.invoke('schedule.detail', item.id, item.date), api.invoke('schedule.settings')])
      setEditor({ item: record, settings })
    })} />
  const facts = [item.date && formatScheduleDate(item.date), overdue(item)].filter(Boolean).join(' · ')
  return <article className="work-card">
    <div className="work-head">
      <button type="button" className="work-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <i data-state={item.waiting ? 'waiting' : item.working ? 'working' : past ? 'past' : undefined} />
        <span><strong>{item.title}</strong>{facts && <small>{facts}</small>}</span>
      </button>
      {actions('main')}
    </div>
    {open && <div className="work-more">
      {body && <p>{body}</p>}
      <div className="schedule-actions">{actions('more')}</div>
    </div>}
    {error && !editor && <p role="alert" className="error-text">{error}</p>}
    {editor && <ScheduleEditor editing {...editor} date={item.date} busy={busy} error={error}
      onClose={() => { setEditor(undefined); setError('') }}
      onSave={input => run(async () => {
        await api.invoke('schedule.change', item.id, item.date, input)
        setEditor(undefined)
      })} />}
  </article>
}

export function RemainingWork({ next = false }: { next?: boolean }) {
  const { data, error } = useSchedulePanel()
  if (error) return <p role="alert">{error}</p>
  if (!data?.total) return null
  return <section className="messenger-alerts">
    <h3>{next ? t('messenger:nextWork') : t('messenger:remainingWork')}</h3>
    {[...data.past, ...data.todayItems, ...(data.ongoing ?? []), ...data.unscheduled].map(item =>
      <WorkCard key={item.id + ':' + item.date} item={item}
        body={[scheduleRecordSummary(item), item.notes].filter(Boolean).join(' · ')} />)}
  </section>
}

export function WorkHint({ projectId, roomId, onOpen, onError }: {
  projectId: string | null; roomId?: string; onOpen: (id: string) => void; onError: (text: string) => void
}) {
  const { data } = useSchedulePanel()
  const rooms = useMessengerRooms(projectId, onError)
  const [dismissed, setDismissed] = useState<string>()
  const others = data?.ongoing?.filter(item => item.roomId && item.roomId !== roomId) ?? []
  const target = others.find(item => item.waiting) ?? others.find(item => !item.working &&
    rooms?.some(room => room.id === item.roomId && room.unread > 0))
  const key = [roomId, target?.roomId, target?.waiting, rooms?.find(room => room.id === target?.roomId)?.lastActiveAt].join(':')
  if (!target?.roomId || dismissed === key) return null
  return <div className="work-hint">
    <button type="button" onClick={() => onOpen(target.roomId!)}>
      <span>{target.waiting ? t('messenger:waitingWork', { title: target.title }) : t('messenger:finishedWork', { title: target.title })}</span>
      {target.waiting ? t('schedule:answerWork') : t('schedule:viewChat')}
    </button>
    <button type="button" aria-label={t('messenger:dismissHint')} onClick={() => setDismissed(key)}>×</button>
  </div>
}
