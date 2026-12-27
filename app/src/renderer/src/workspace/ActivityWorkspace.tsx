import { useContext, useEffect, useState, type ReactNode } from 'react'
import { activityContentName, activityTab, activityTabs } from './activityTabs'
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
      aria-label={`${group.title} 목록 보기`} onClick={() => showTurnList(group.id)}>
      {group.team ? '팀원 작업 목록' : '리드 작업 목록'}
    </button>
  </div>
  return <section className="workspace-group" data-kind="activity">
    {!tabs.length && group && <div className="workspace-strip workspace-kinds">{workList}</div>}
    {!tabs.length && <div className="empty">AI 작업에서 파일 변경, Preview 또는 브라우저가 열리면 여기에 표시됩니다.</div>}
    <div className="activity-panes">
      {tabs.map(({ kind, label, content, name }, index) => {
        const selected = content.id === active
        const following = follow.kinds[kind]
        const title = `${label} · ${name}`
        const select = () => activate(content.id)
        return <section className="activity-pane" key={kind}
          onPointerDown={e => { if (e.button === 0 && !(e.target as Element).closest('button')) select() }}>
          <div className="workspace-strip workspace-kinds">
            <div className="workspace-kind-tabs" role="tablist" aria-label="AI 작업 하위 탭">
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
                <ActivityKindIcon kind={kind} />
                <button type="button" role="tab" aria-selected={selected} aria-label={title} draggable
                  data-dragging={moving === kind || undefined}
                  onDragStart={e => { e.dataTransfer.setData(dragType, kind); e.dataTransfer.effectAllowed = 'move'; setMoving(kind) }}
                  onDragEnd={() => setMoving(null)}
                  onClick={select}>{name}</button>
                <div className="activity-tab-actions">
                  <button type="button" className="workspace-kind-close" aria-label={`${label} 따라보기`} title={followStatusTitle(following)}
                    disabled={!t.ready || !follow.settingsReady} aria-pressed={following}
                    onClick={() => follow.setKind(kind, !following)}><FollowIcon enabled={following} /></button>
                  <button type="button" className="workspace-kind-close" title={`${label} 내용 닫기`} aria-label={`${label} 내용 닫기`}
                    onMouseDown={e => e.preventDefault()}
                    onClick={() => void t.closeTabs({ tabId: content.id })}>
                    {closeIcon}
                  </button>
                </div>
              </div>
            </div>
            {index === tabs.length - 1 && workList}
          </div>
          <ActivityFileBar kind={kind} tab={content} t={t} diff={diff} gitMarks={gitMarks} />
          <div className="activity-content">{renderTab(content)}</div>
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
  if (kind === 'browser') {
    const { url } = tab.state as { url: string }
    return <div className="activity-file-bar">
      <span title={url}>{url}</span>
      <button type="button" className="small" onClick={() => t.openActivityBrowser(url)}>브라우저 탭에서 열기</button>
      <button type="button" className="small" onClick={() => void t.refreshActivityBrowser(tab)}>새로고침</button>
    </div>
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
  return <div className="activity-file-bar">
    <span title={path}>{path}</span>
    <button type="button" className="small" onClick={() => t.openActivityFile(path, preview?.outside)}>파일 열기</button>
    {preview && <button type="button" className="small" onClick={() => t.openActivityPreview(path, preview)}>Preview 열기</button>}
    {(kind === 'diff' || changed) && <button type="button" className="small" onClick={openDiff}>Diff 열기</button>}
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
