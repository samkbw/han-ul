import { t } from '../../../shared/i18n'
import { useCallback, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import type { GitBranch, IpcChannels } from '@shared/ipc-types'
import { api, errText } from '../api'
import { SidebarTabs, SidebarToggle, type SidebarView } from './SidebarTabs'
import { Explorer } from './Explorer'
import { gitChanges } from '../gitColor'
import { GitPanel, type OpenGitDiff } from './GitPanel'
import { useSchedulePanel } from '../schedule/useSchedulePanel'
import { ScheduleTools } from '../schedule/MiniSchedule'
import './sidePanel.css'

export function SidePanel({ view, open, onToggle, onView, workerRunning, explorer, explorerFallback,
  conversations, notice, onClone, children, onOpenDiff, scheduleTools }: {
  view: SidebarView
  open: boolean
  onToggle: () => void
  onView: (view: SidebarView) => void
  workerRunning?: boolean
  explorer?: Omit<ComponentProps<typeof Explorer>, 'visible'>
  explorerFallback?: ReactNode
  conversations?: ReactNode
  notice?: ReactNode
  onClone: () => void
  children?: ReactNode
  gitError?: string
  gitBranch?: GitBranch
  onOpenDiff?: OpenGitDiff
  scheduleTools?: Omit<ComponentProps<typeof ScheduleTools>, 'panel' | 'sidebar' | 'visible'>
}) {
  const projectKey = explorer ? `${explorer.projectId}:${explorer.path}` : ''
  const [badge, setBadge] = useState<{ project: string; count?: number }>()
  const onCount = useCallback((count: number | undefined) => setBadge({ project: projectKey, count }), [projectKey])
  const fallbackCount = explorer?.gitMarks ? gitChanges(explorer.gitMarks).length : 0
  const count = badge?.project === projectKey ? badge.count ?? fallbackCount : fallbackCount
  const { data: schedule } = useSchedulePanel()
  const toolPanel = view === 'schedule' || view === 'addons' ? view : null
  return <aside id="advanced-side-panel" className="advanced-side-panel" aria-label={t('workspace:sidebar')} hidden={!open}>
    <div className="sidebar-head">
      <SidebarTabs active={view} onSelect={onView} workerRunning={workerRunning} changes={count} scheduleTotal={schedule?.total} scheduleRed={schedule?.red} />
      <SidebarToggle open onToggle={onToggle} />
    </div>
    {notice}
    <div className="sidebar-view" id="sidebar-view" role="tabpanel" aria-labelledby={`sidebar-tab-${view}`}>
      {explorer && <div className="advanced-side-explorer" hidden={view !== 'explorer'}>
        <Explorer {...explorer} visible={open && view === 'explorer'} />
      </div>}
      <div className="advanced-side-content" hidden={view !== 'git'}>
        <GitPanel key={projectKey} visible={open && view === 'git'} projectId={explorer?.projectId} onClone={onClone} onOpenFile={explorer?.onOpenFile}
          activePath={explorer?.activePath}
          onOpenDiff={onOpenDiff} onCount={onCount} onChanged={explorer?.onRefreshGit} />
      </div>
      {scheduleTools && <div className="advanced-side-content" hidden={!toolPanel}>
        <ScheduleTools {...scheduleTools} panel={toolPanel} sidebar visible={open} />
      </div>}
      {!toolPanel && view !== 'git' && (view !== 'explorer' || !explorer) && <div className="advanced-side-content">
        {view === 'explorer' && explorerFallback}
        {view === 'search' && (explorer
          ? <FileSearch key={`${explorer.projectId}:${explorer.path}`} projectId={explorer.projectId} onOpen={explorer.onOpenFile} />
          : <p className="advanced-side-note">{t('workspace:searchNeedsFolder')}</p>)}
        {view === 'conversations' && (conversations ?? <p className="advanced-side-note">{t('workspace:noChatList')}</p>)}
      </div>}
    </div>
    {children}
  </aside>
}

function FileSearch({ projectId, onOpen }: { projectId: string; onOpen: (rel: string, preview?: boolean) => void }) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{ query: string; files: ReturnType<IpcChannels['fs.mentions']>; error?: string }>()
  const needle = query.trim()
  useEffect(() => {
    if (!needle) return
    let active = true
    const timer = setTimeout(() => {
      void api.invoke('fs.mentions', projectId, needle).then(entries => {
        if (active) setResult({ query: needle, files: entries.filter(entry => entry.type === 'file') })
      }).catch(error => {
        if (active) setResult({ query: needle, files: [], error: errText(error) })
      })
    }, 180)
    return () => { active = false; clearTimeout(timer) }
  }, [projectId, needle])

  const current = result?.query === needle ? result : undefined
  return <><div className="advanced-side-head"><h2>{t('main:search')}</h2></div><div className="advanced-side-search">
    <input type="search" aria-label={t('workspace:searchFileNames')} placeholder={t('workspace:searchFileNames')} value={query} onChange={event => {
      const value = event.target.value
      if (value.trim() !== needle) setResult(undefined)
      setQuery(value)
    }} />
    {needle && (current?.error ? <p className="advanced-side-note error" role="alert">{current.error}</p>
      : !current ? <p className="advanced-side-note" role="status">{t('workspace:searching')}</p>
        : current.files.length ? current.files.map(file => <button type="button" key={file.path} title={file.path}
          onClick={() => onOpen(file.path, false)}><span>{file.name}</span><span>{file.path}</span></button>)
          : <p className="advanced-side-note" role="status">{t('workspace:noMatchingFiles')}</p>)}
  </div></>
}
