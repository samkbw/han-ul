import { t } from '../../../shared/i18n'
import type { ReactNode } from 'react'
import { SidebarIcon, sidebarTabs as tabs } from './SidebarIcon'
import { useKeyHint } from '../shortcuts'

export type SidebarView = keyof typeof tabs
const views = Object.keys(tabs) as SidebarView[]
const viewKey = 'hanul.sidebarView'

export function readSidebarView(): SidebarView {
  try {
    const value = localStorage.getItem(viewKey)
    return views.find(view => view === value) ?? 'explorer'
  } catch (error) { console.error('[왼쪽 칸] 탭 읽기 실패', error); return 'explorer' }
}

export function saveSidebarView(view: SidebarView): void {
  try { localStorage.setItem(viewKey, view) }
  catch (error) { console.error('[왼쪽 칸] 탭 저장 실패', error) }
}

function Icon({ children }: { children: ReactNode }) {
  return <svg className="sidebar-icon" viewBox="0 0 20 20" aria-hidden="true">{children}</svg>
}

export function SidebarToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const label = open ? t('workspace:collapseSidebar') : t('workspace:openSidebar')
  const hint = useKeyHint('sidebar')
  return <button type="button" className="sidebar-toggle" aria-controls="advanced-side-panel" aria-expanded={open}
    aria-label={label} title={label + hint} onClick={onToggle}>
    <Icon><rect x="2" y="4" width="16" height="12" rx="2" /><path d={open ? 'M7 4v12m7-8-2 2 2 2' : 'M7 4v12m5-8 2 2-2 2'} /></Icon>
  </button>
}

export function SidebarTabs({ active, onSelect, workerRunning, changes, scheduleTotal = 0, scheduleRed }: {
  active: SidebarView; onSelect: (view: SidebarView) => void; workerRunning?: boolean; changes: number; scheduleTotal?: number; scheduleRed?: boolean
}) {
  const keys: Partial<Record<SidebarView, string>> = { explorer: useKeyHint('explorer'), search: useKeyHint('search'), git: useKeyHint('git') }
  return <div className="sidebar-tabs" role="tablist" aria-label={t('workspace:sidebarTools')}>
    {views.map((view, index) => {
      const { label } = tabs[view]
      const running = view === 'conversations' && workerRunning
      const count = view === 'git' ? changes : view === 'schedule' ? scheduleTotal : 0
      const hint = running ? t('workspace:chatTeamRunning') : !count ? label
        : view === 'schedule' ? t('schedule:workCount', { count }) : t('workspace:gitChangeCount', { total: count })
      return <button key={view} type="button" role="tab" id={`sidebar-tab-${view}`} aria-label={label} title={hint + (keys[view] ?? '')}
        aria-description={hint === label ? undefined : hint} aria-selected={active === view} tabIndex={active === view ? 0 : -1}
        aria-controls="sidebar-view" onClick={() => onSelect(view)}
        onKeyDown={event => {
          const last = views.length - 1
          const target = { ArrowLeft: (index + last) % views.length, ArrowRight: (index + 1) % views.length, Home: 0, End: last }[event.key]
          if (target === undefined) return
          event.preventDefault()
          onSelect(views[target])
          document.getElementById(`sidebar-tab-${views[target]}`)?.focus()
        }}>
        <SidebarIcon name={view} />
        {count > 0 && <span data-red={view === 'schedule' && scheduleRed || undefined} className={view === 'schedule' ? 'sidebar-schedule-badge' : 'sidebar-git-badge'} aria-hidden="true">{count}</span>}
        {running && <span className="sidebar-worker-dot" aria-hidden="true" />}
      </button>
    })}
  </div>
}
