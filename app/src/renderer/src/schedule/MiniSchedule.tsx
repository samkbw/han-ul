import { t } from '../../../shared/i18n'
import { formatNumber, formatScheduleDate, formatScheduleTime } from '../../../shared/i18n/format'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { pendingScheduleNoticeCount, type Occurrence, type ScheduleView } from '../../../shared/schedule'
import type { Addon } from '@shared/addons'
import type { Provider } from '@shared/ipc-types'
import { api, errText } from '../api'
import { AddonsPanel } from '../addons/AddonsPanel'
import { scheduleRequest } from './requests'
import { SchedulePanel } from './SchedulePanel'
import { ScheduleNoticeLine } from './ScheduleNoticeLine'
import './schedule.css'

export type MiniToolPanel = 'schedule' | 'addons' | null
export const ScheduleNoticeTarget = createContext<{ key: string } | undefined>(undefined)

export function ScheduleTools({ panel, onPanel, onSuggest, onAddonInput, onOpenAddon, provider, projectId, accountId,
  sidebar, mini = false, visible = true, onPendingCount }: {
  panel: MiniToolPanel; onPanel?: (panel: MiniToolPanel) => void; onSuggest: (message: string) => void
  onAddonInput: (message: string, make?: boolean) => void; onOpenAddon?: (addon: Addon) => void; provider?: Provider; projectId?: string | null; accountId?: string
  sidebar?: boolean; mini?: boolean; visible?: boolean; onPendingCount?: (count: number) => void
}) {
  const open = visible && panel === 'schedule'
  const [snapshot, setSnapshot] = useState<{ view: ScheduleView; target?: { key: string } }>()
  const view = snapshot?.view
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [selectedNotice, setSelectedNotice] = useState<string>()
  const target = useContext(ScheduleNoticeTarget)
  const sidebarTarget = sidebar ? target : undefined
  const targetRow = useRef<HTMLElement>(null)
  const setTargetRow = useCallback((row: HTMLElement | null) => { targetRow.current = row }, [])
  const scrolledTarget = useRef<typeof target>(undefined)
  useLayoutEffect(() => { if (target) setSelectedNotice(target.key) }, [target])
  useEffect(() => {
    let active = true
    let latest = 0
    const refresh = () => {
      const request = ++latest
      void scheduleRequest('일정 목록 읽기', () => api.invoke('schedule.view')).then(value => {
        if (active && request === latest) {
          setSnapshot({ view: value, target: sidebarTarget })
          onPendingCount?.(pendingScheduleNoticeCount(value.pendingNotices))
        }
      }).catch(e => { if (active && request === latest) setError(errText(e)) })
    }
    const off = api.onScheduleChanged(refresh)
    refresh()
    return () => { active = false; off() }
  }, [onPendingCount, sidebarTarget])

  function run(label: string, work: () => Promise<unknown>, done?: () => void) {
    setBusy(true)
    setError('')
    void scheduleRequest(label, work).then(() => done?.()).catch(e => setError(errText(e))).finally(() => setBusy(false))
  }
  function mark(item: Occurrence, state: 'complete' | 'later' | 'deleted') {
    run('일정 회차 상태 저장', () => api.invoke('schedule.mark', item.id, item.date, state))
  }
  function dismiss(key: string) { run('알림 닫기', () => api.invoke('schedule.dismiss', key)) }
  function prepare(item: Occurrence) {
    return <button className="small" onClick={() => {
      setError('')
      try { onSuggest(t('schedule:preparePrompt', { date: formatScheduleDate(item.date), time: formatScheduleTime(item.time ?? ''), title: item.title })) }
      catch (e) { setError(errText(e)) }
    }}>{t('schedule:addToChat')}</button>
  }
  const notices = sidebar ? view?.pendingNotices : view?.notices
  const queue = notices ?? []
  const notice = queue.find(item => item.key === selectedNotice) ?? queue.at(-1)
  const targetVisible = !!target && notice?.key === target.key
  const targetMissing = sidebarTarget && snapshot?.target === sidebarTarget &&
    scrolledTarget.current !== sidebarTarget && !notices?.some(item => item.key === sidebarTarget.key)
  useLayoutEffect(() => {
    if (!open || !targetVisible || scrolledTarget.current === target || !targetRow.current) return
    targetRow.current.scrollIntoView({ block: 'nearest' })
    scrolledTarget.current = target
    console.info(`[일정] 알림 줄 표시 key=${target?.key}`)
  }, [open, target, targetVisible])
  return <div className={sidebar ? 'sidebar-schedule' : 'mini-schedule'}>
    {!sidebar && <div className="schedule-tools">
      <button className="small" aria-expanded={panel === 'addons'} onClick={() => onPanel?.(panel === 'addons' ? null : 'addons')}>{t('common:addons')}</button>
      <button className="small" aria-expanded={open} onClick={() => onPanel?.(open ? null : 'schedule')}>{t('schedule:schedule')}</button>
    </div>}
    {(!sidebar || open) && <>
      {targetMissing && <p className="muted" role="status">{t('schedule:expired')}</p>}
      <ScheduleNoticeLine key={notice?.key} notice={notice} count={queue.length} next={view?.next} busy={busy} onMark={mark}
        targetRef={target && target.key === notice?.key ? setTargetRow : undefined}
        onNext={() => setSelectedNotice(queue[(queue.findIndex(item => item.key === notice?.key) + 1) % queue.length]?.key)}
        onPrepare={prepare} onDismiss={dismiss} />
      {error && <p className="error-text" role="alert">{error}</p>}
    </>}
    {panel === 'addons' && <AddonsPanel onInput={onAddonInput} onOpenPage={onOpenAddon} provider={provider} projectId={projectId} accountId={accountId}
      preserveSkillSpacing={sidebar} onClose={!sidebar && onPanel ? () => onPanel(null) : undefined} />}
    {open && <SchedulePanel mini={mini || !sidebar} onClose={!sidebar && onPanel ? () => onPanel(null) : undefined} />}
  </div>
}

export { ScheduleTools as MiniSchedule }
