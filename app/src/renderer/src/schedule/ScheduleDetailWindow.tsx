import { WorkActions } from './WorkActions'
import { t } from '../../../shared/i18n'
import { useEffect, useRef, useState } from 'react'
import { reminderLabel, type Occurrence, type ScheduleSettings } from '@shared/schedule'
import { api, errText } from '../api'
import { FrameHeader } from '../components/Header'
import { useTheme } from '../theme'
import { scheduleRecordSummary } from './ScheduleRecord'
import { ScheduleEditor, ScheduleRemoval } from './ScheduleDialog'
import { scheduleRequest } from './requests'
import './schedule.css'

const fitDetail = api.invoke as (channel: 'schedule.fitDetail', height: number) => Promise<void>

export function ScheduleDetailWindow({ id, date }: { id: string; date: string }) {
  useTheme()
  const [target, setTarget] = useState({ id, date })
  const [item, setItem] = useState<Occurrence>()
  const [readError, setReadError] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [editor, setEditor] = useState<{ item: Occurrence; settings: ScheduleSettings }>()
  const [removing, setRemoving] = useState<Occurrence>()
  const frame = useRef<HTMLDivElement>(null)
  const title = item?.title ?? t('schedule:detail')
  useEffect(() => { document.title = title }, [title])
  useEffect(() => {
    let revision = 0, mounted = true
    const refresh = () => {
      const request = ++revision
      void api.invoke('schedule.detail', target.id, target.date).then(value => {
        if (mounted && request === revision) { setItem(value); setReadError('') }
      }).catch(reason => {
        if (mounted && request === revision) { setItem(undefined); setReadError(errText(reason)) }
      })
    }
    const off = api.onScheduleChanged(refresh)
    refresh()
    return () => { mounted = false; off() }
  }, [target])
  useEffect(() => {
    const root = frame.current
    if (!root) return
    const header = root.querySelector('header')!
    const main = root.querySelector('main')!
    const memo = main.querySelector<HTMLElement>('.schedule-detail-memo')
    const memoText = memo?.firstElementChild
    const dialog = root.querySelector('dialog')
    const dialogBody = dialog?.firstElementChild
    let requestedHeight = 0
    const observer = new ResizeObserver(() => {
      const detailHeight = header.getBoundingClientRect().height + Math.max(main.getBoundingClientRect().height, main.scrollHeight) +
        (memo ? Math.max(0, memo.scrollHeight - memo.clientHeight) : 0)
      const dialogHeight = dialog ? dialog.scrollHeight + (dialog.offsetHeight - dialog.clientHeight) + 16 : 0
      const height = Math.ceil(Math.max(detailHeight, dialogHeight))
      if (height === requestedHeight) return
      requestedHeight = height
      void fitDetail('schedule.fitDetail', height).catch(reason => console.error('[일정] 상세 창 크기 오류', reason))
    })
    for (const element of [header, main, memoText, dialogBody]) if (element) observer.observe(element)
    return () => observer.disconnect()
  }, [item, editor, removing])
  async function run(label: string, work: () => Promise<unknown>) {
    setSaving(true)
    setError('')
    try { await scheduleRequest(label, work) }
    catch (reason) { setError(errText(reason)) }
    finally { setSaving(false) }
  }
  const inactive = item?.status === 'dropped' || item?.status === 'cancelled'
  const summary = item && scheduleRecordSummary(item)
  return <div className="app" ref={frame}>
    <FrameHeader title={title} />
    <main className="schedule-detail-window">
      {item && <>
        <h1 className="schedule-detail-title" title={item.title}>{item.title}</h1>
        <p className="schedule-detail-summary muted" title={summary}>{summary}</p>
        <div className="schedule-detail-reminders">
          <div><strong>{t('schedule:alert')}</strong><span className="muted">{item.reminders.map(reminderLabel).join(' · ') || t('schedule:noAlerts')}</span></div>
          {item.status !== 'dropped' && <label className="switch" title={item.repeat === 'once' ? undefined : t('schedule:allOccurrences')}>
            <input type="checkbox" role="switch" aria-label={t('common:scheduleAlert')} checked={item.notifications !== false} disabled={saving}
              onChange={event => {
                const enabled = event.target.checked
                void run('일정 알림 변경', async () => {
                  const notifications = await api.invoke('schedule.setNotifications', item.id, enabled)
                  setItem(current => current?.id === item.id ? { ...current, notifications } : current)
                })
              }} /><span className="switch-track" aria-hidden="true" />
          </label>}
        </div>
        <strong className="schedule-detail-memo-label">{t('schedule:notes')}</strong>
        {item.notes && <div className="schedule-detail-memo" tabIndex={0} aria-label={t('schedule:notes')}><p>{item.notes}</p></div>}
        <footer className="schedule-detail-actions">
          {!inactive && !item.completed && <WorkActions item={item} disabled={saving} run={work => void run('일정 시작', work)}
            complete={() => void run('일정 완료', () => api.invoke('schedule.mark', item.id, item.date, 'complete'))}
            change={() => void run('일정 수정 열기', async () => setEditor({ item, settings: await api.invoke('schedule.settings') }))} />}
          {!inactive && item.completed && <>
            <button className="small primary" disabled={saving} onClick={() => void run(item.completed ? '완료 취소' : '일정 완료',
              () => api.invoke('schedule.mark', item.id, item.date, item.completed ? 'pending' : 'complete'))}>{item.completed ? t('schedule:undoDone') : t('common:done')}</button>
            <button className="small" disabled={saving} onClick={() => void run('일정 수정 열기', async () =>
              setEditor({ item, settings: await api.invoke('schedule.settings') }))}>{t('common:edit')}</button>
          </>}
          <button className="small" disabled={saving} onClick={() => { setError(''); setRemoving(item) }}>{t('common:delete')}</button>
        </footer>
      </>}
      {(readError || error && !editor && !removing) && <p role="alert" className="error-text">{readError || error}</p>}
      {!item && !readError && <p role="status">{t('schedule:loading')}</p>}
    </main>
    {editor && <ScheduleEditor editing item={editor.item} date={editor.item.date} settings={editor.settings}
      busy={saving} error={error} onClose={() => { setEditor(undefined); setError('') }}
      onSave={input => void run('일정 수정', async () => {
        const next = await api.invoke('schedule.change', editor.item.id, editor.item.date, input)
        setTarget({ id: next.id, date: next.date })
        setEditor(undefined)
      })} />}
    {removing && <ScheduleRemoval item={removing} action="delete" busy={saving} error={error}
      onClose={() => { setRemoving(undefined); setError('') }}
      run={work => void run('일정 삭제', async () => {
        await work()
        setRemoving(undefined)
        await api.invoke('window.control', 'close')
      })} />}
  </div>
}
