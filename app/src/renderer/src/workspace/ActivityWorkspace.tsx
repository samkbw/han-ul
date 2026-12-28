import { createPortal } from 'react-dom'
import { useMenuDismiss } from '../useMenuDismiss'
import { foldRow } from './foldRow'
import { t as translate } from '../../../shared/i18n'
import { useContext, useEffect, useId, useState, type ReactNode } from 'react'
import { activityContentName, activityTab, activityTabs } from './activityTabs'
import { BrowserTabIcon } from './BrowserTab'
import { ActivityKindIcon, closeIcon, FollowIcon, followStatusTitle } from './tabIcons'
import { FollowGit, showTurnList } from '../follow/gitLink'
import { followFileComparison, pinnedFollowDiffKey } from '../follow/changes'
import type { FollowKind } from '../follow/activityKinds'
import { workingDiffTab, type FollowDiff } from '../follow/diffTabs'
import type { useFollow } from '../follow/useFollow'
import { samePreviewPath, type PreviewFormat } from '../preview/files'
import { api, baseName, errText } from '../api'
import { gitKindOf, gitStatusUpdates } from '../gitColor'
import type { Tab } from './types'
import type { useFileWorkspace } from './useFileWorkspace'

const dragType = 'application/x-hanul-activity-tab'

type Props = {
  t: ReturnType<typeof useFileWorkspace>
  follow: ReturnType<typeof useFollow>
  diff?: FollowDiff
  gitMarks?: ReadonlyMap<string, string>
  renderTab: (tab: Tab) => ReactNode
}

export function ActivityWorkspace({ t, follow, diff, gitMarks, renderTab }: Props) {
  const { state, activate, dispatch } = t.workspace
  const active = state.kinds.activity.groups[state.kinds.activity.focusedGroup]?.active
  const order = state.activityOrder ?? activityTabs.map(tab => tab.kind)
  const tabs = order.flatMap(kind => {
    const definition = activityTabs.find(tab => tab.kind === kind)!
    const content = activityTab(state, kind)
    const browser = kind === 'browser' ? content?.state as { sourceId?: string; url?: string } | undefined : undefined
    const source = browser?.sourceId ? state.tabs[browser.sourceId] : undefined
    const name = activityContentName(kind, source && source.key === browser?.url && source.title !== source.key ? source : content, diff?.path)
    return content && name ? [{ ...definition, content, name }] : []
  })
  const groups = useContext(FollowGit)?.groups
  const group = groups?.find(group => group.id === diff?.groupId) ?? groups?.[0]
  const [moving, setMoving] = useState<FollowKind | null>(null)
  const workList = group && <div className="workspace-tools activity-work-list">
    <button type="button" className="small" title={group.title}
      aria-label={translate('workspace:showTaskList', { title: group.title })} onClick={() => showTurnList(group.id)}>
      {group.team ? translate('workspace:teamTaskList') : translate('workspace:leadTaskList')}
    </button>
  </div>
  return <section className="workspace-group" data-kind="activity">
    {!tabs.length && group && <div className="workspace-strip workspace-kinds">{workList}</div>}
    {!tabs.length && <div className="empty">{translate('workspace:aiTaskEmpty')}</div>}
    <div className="activity-panes">
      {tabs.map(({ kind, label, content, name }, index) => {
        const selected = content.id === active
        const following = follow.kinds[kind]
        const title = `${label} · ${name}`
        const select = () => activate(content.id)
        return <section className="activity-pane" key={kind}
          onPointerDown={e => { if (e.button === 0 && !(e.target as Element).closest('button')) select() }}>
          <div className="workspace-strip workspace-kinds">
            <div className="workspace-kind-tabs" role="tablist" aria-label={translate('workspace:aiTaskTabs')}>
              <div className="workspace-kind activity-kind-tab" data-active={selected || undefined} title={title}
                onDragOver={e => {
                  if (!moving || !e.dataTransfer.types.includes(dragType)) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                }}
                onDrop={e => {
                  if (!moving || !e.dataTransfer.types.includes(dragType)) return
                  e.preventDefault()
                  setMoving(null)
                  const rect = e.currentTarget.getBoundingClientRect()
                  dispatch({ type: 'reorderActivity', source: moving, target: kind, after: e.clientX >= rect.left + rect.width / 2 })
                }}>
                <BrowserTabIcon id={content.id}><ActivityKindIcon kind={kind} /></BrowserTabIcon>
                <button type="button" role="tab" aria-selected={selected} aria-label={title} draggable
                  data-dragging={moving === kind || undefined}
                  onDragStart={e => { e.dataTransfer.setData(dragType, kind); e.dataTransfer.effectAllowed = 'move'; setMoving(kind) }}
                  onDragEnd={() => setMoving(null)}
                  onClick={select}>{name}</button>
                <div className="activity-tab-actions">
                  <button type="button" className="workspace-kind-close" aria-label={translate('workspace:followKind', { label })} title={followStatusTitle(following)}
                    disabled={!t.ready || !follow.settingsReady} aria-pressed={following}
                    onClick={() => follow.setKind(kind, !following)}><FollowIcon enabled={following} /></button>
                  <button type="button" className="workspace-kind-close" title={translate('workspace:closeContent', { label })} aria-label={translate('workspace:closeContent', { label })}
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => void t.closeTabs({ tabId: content.id })}>
                    {closeIcon}
                  </button>
                </div>
              </div>
            </div>
            {index === tabs.length - 1 && workList}
          </div>
          <div className="activity-page">
            <ActivityFileBar kind={kind} tab={content} t={t} diff={diff} gitMarks={gitMarks} />
            <div className="activity-content">{renderTab(content)}</div>
          </div>
        </section>
      })}
    </div>
  </section>
}

function ActivityFileBar({ kind, tab, t, diff, gitMarks }: Pick<Props, 't' | 'diff' | 'gitMarks'> & { kind: FollowKind; tab: Tab }) {
  const preview = kind === 'preview' ? tab.state as { format: PreviewFormat; outside?: boolean } : undefined
  const gitKind = preview ? gitKindOf(gitMarks, tab.key) : undefined
  const knownChange = gitKind === 'modified' || gitKind === 'added' || gitKind === 'deleted'
  const gitChanged = usePreviewGitChange(t.workspaceProjectId, preview && !preview.outside && !gitKind ? tab.key : undefined)
  if (kind === 'addon' && (tab.state as { run?: unknown }).run) return null
  if (kind === 'addon') return <ActivityActions name={tab.title} actions={[
    { label: translate('workspace:openInAddons'), act: () => t.openFromActivity({ kind: 'addon', key: tab.key, title: tab.title }) }
  ]} />
  if (kind === 'browser') {
    const { url } = tab.state as { url: string }
    return <ActivityActions name={url} actions={[
      { label: translate('workspace:openInBrowserTab'), act: () => t.openActivityBrowser(url) },
      { label: translate('workspace:reloadPage'), act: () => void t.refreshActivityBrowser(tab) }
    ]} />
  }
  if (kind === 'diff' && !diff) return null
  const path = kind === 'diff' ? diff!.path : tab.key
  const comparison = diff && samePreviewPath(diff.path, path) ? diff : undefined
  const comparisonChanged = !!comparison && comparison.original !== comparison.modified
  const changed = !preview?.outside && (gitKind ? knownChange : gitChanged === true || (gitChanged === null && comparisonChanged))
  const openDiff = () => {
    if (!comparison || (kind === 'preview' && !comparisonChanged)) {
      t.openFromActivity(workingDiffTab([path]))
      return
    }
    t.openFromActivity({ kind: 'diff', key: pinnedFollowDiffKey(path), title: baseName(path), state: followFileComparison(comparison) })
  }
  const actions: ActivityAction[] = [{ label: translate('main:openFile'), act: () => t.openActivityFile(path, preview?.outside) }]
  if (preview) actions.push({ label: translate('workspace:openPreview'), act: () => t.openActivityPreview(path, preview) })
  if (kind === 'diff' || changed) actions.push({ label: translate('workspace:openDiff'), act: openDiff })
  return <ActivityActions name={path} actions={actions} />
}

type ActivityAction = { label: string; act: () => void }

function ActivityActions({ name, actions }: { name: string; actions: ActivityAction[] }) {
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null)
  const id = useId()
  useMenuDismiss(!!menu, () => setMenu(null), `[data-activity-menu="${id}"]`)
  const label = translate('workspace:groupMenu')
  return <div className="activity-file-bar" ref={foldRow}>
    <span data-fold-name title={name}>{name}</span>
    {actions.map(a => <button key={a.label} type="button" data-fold className="small" onClick={a.act}>{a.label}</button>)}
    <button type="button" className="small folded-only" data-activity-menu={id} aria-label={label} title={label}
      aria-haspopup="menu" aria-expanded={!!menu} onMouseDown={e => e.preventDefault()} onClick={e => {
        const rect = e.currentTarget.getBoundingClientRect()
        setMenu(menu ? null : { left: Math.max(8, rect.right - 270), top: Math.max(8, Math.min(rect.bottom + 5, window.innerHeight - 130)) })
      }}>⋯</button>
    {menu && createPortal(<div role="menu" aria-label={label} data-activity-menu={id} className="tree-menu workspace-menu" style={menu}>
      {actions.map(a => <button key={a.label} role="menuitem" onClick={() => { setMenu(null); a.act() }}>{a.label}</button>)}
    </div>, document.body)}
  </div>
}

function usePreviewGitChange(project: string | null, path?: string) {
  const [changed, setChanged] = useState<{ project: string; path: string; value: boolean | null }>()
  useEffect(() => {
    if (!project || !path) { setChanged(undefined); return }
    let sequence = 0
    const refresh = async () => {
      const request = ++sequence
      try {
        const target = await api.invoke('git.diffFile', project, path)
        if (sequence !== request) return
        const status = target && await api.invoke('git.repoStatus', project, target.repo)
        if (sequence === request) setChanged({ project, path, value: target && status ? status.marks.some(([file, mark]) => file === target.path && mark !== '!!') : null })
      } catch (error) {
        if (sequence !== request) return
        setChanged(undefined)
        console.info('[AI 작업] Preview 변경 확인 오류', path, errText(error))
      }
    }
    const update = () => { void refresh() }
    const off = api.onFsChanged(event => {
      if (event.projectId === project && samePreviewPath(event.relPath, path)) update()
    })
    gitStatusUpdates.addEventListener('changed', update)
    update()
    return () => {
      sequence++
      off()
      gitStatusUpdates.removeEventListener('changed', update)
    }
  }, [project, path])
  return changed && changed.project === project && changed.path === path ? changed.value : undefined
}
