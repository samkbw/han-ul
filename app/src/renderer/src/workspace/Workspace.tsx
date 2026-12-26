import { useKeyHint, useKeyLabel, useShortcut } from '../shortcuts'
import { Fragment, useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { createPortal } from 'react-dom'
import { api, errText } from '../api'
import type { GroupTarget, Layout, Placement, SplitSide, Tab, TabKind } from './types'
import { workspaceKindVisible, type useFileWorkspace } from './useFileWorkspace'
import { closeTargetIds, expandedGroup, kindVisible } from './store'
import { dropSide, groupBounds, groupOrder, planPlacement, soloKind, SPLIT_HANDLE_SIZE, tabInsertion, type Bounds } from './layout'
import { ScrollTabs } from './ScrollTabs'
import { getTabKind, getTabKinds } from './registry'
import { gitKindOf } from '../gitColor'
import { useMenuDismiss } from '../useMenuDismiss'
import type { useFollow } from '../follow/useFollow'
import { useFollowDiff, workingDiffTab } from '../follow/diffTabs'
import { followFileComparison, isFollowDiffTab } from '../follow/changes'
import { editorPreviewFormat, FILE_PREVIEW_ID, isLockedPreview, previewTabTitle, samePreviewPath } from '../preview/files'
import './workspace.css'
import { BROWSER_DEVTOOLS_EVENT } from './BrowserTab'
import { EmptyBrowser } from './EmptyBrowser'
import { ActivityWorkspace } from './ActivityWorkspace'
import { activityTabs } from './activityTabs'
import { closeIcon, FollowIcon, followStatusTitle } from './tabIcons'

const TOP_TAB = 'application/x-hanul-outer-tab'
const TAB = 'application/x-hanul-tab', FILE = 'application/x-hanul-file', kindType = (kind: TabKind) => `application/x-hanul-kind-${kind}`
type FileDrag = { projectId: string; relPath: string }
type Drag = { type: 'beside'; kind: TabKind } | { type: 'tab'; kind: TabKind; id: string; newGroup: string } | { type: 'file'; file: FileDrag; newGroup: string }
type Drop = { bounds: Bounds; command?: Placement; file?: FileDrag; group?: string; side?: SplitSide; replaced?: TabKind; insertion?: true }
function setTabDragImage(e: DragEvent<HTMLElement>) {
  const rect = e.currentTarget.getBoundingClientRect()
  e.dataTransfer.setDragImage(e.currentTarget, e.clientX - rect.left, e.clientY - rect.top)
  e.dataTransfer.effectAllowed = 'move'
}
const icon = (d: string) => <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" /><path d={d} /></svg>
const rowIcon = icon('M8 2.5v11'), columnIcon = icon('M1.5 8h13')
const terminalIcon = icon('m4 5.5 2.5 2.5L4 10.5m4 0h4')
type Props = {
  t: ReturnType<typeof useFileWorkspace>; projectId: string | null; gitMarks?: ReadonlyMap<string, string>
  terminalOpen: boolean; onToggleTerminal?: () => void; follow: ReturnType<typeof useFollow>
}
export function Workspace({ t, projectId, gitMarks, terminalOpen, onToggleTerminal, follow }: Props) {
  const { workspace: w } = t
  const followDiff = useFollowDiff(projectId ?? '')
  type MenuTarget = { kind: TabKind } | GroupTarget | (GroupTarget & { tabId: string })
  const [menu, setMenu] = useState<({ top: number; left: number; upper?: boolean } & MenuTarget) | null>(null)
  useMenuDismiss(!!menu, () => setMenu(null), '.workspace-menu-trigger, .workspace-menu')
  const [followMenu, setFollowMenu] = useState<{ top: number; left: number } | null>(null)
  useMenuDismiss(!!followMenu, () => setFollowMenu(null), '.follow-menu')
  const captures = useRef(new Map<string, () => void>())
  const captureView = useCallback((id: string, capture: (() => void) | undefined) => {
    if (capture) captures.current.set(id, capture)
    else captures.current.delete(id)
  }, [])
  const [drag, setDrag] = useState<Drag | null>(null)
  const [hover, setHover] = useState<Drop | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const start = (e: globalThis.DragEvent) => {
      if (!e.dataTransfer?.types.includes(FILE)) return
      try {
        const file = JSON.parse(e.dataTransfer.getData(FILE))
        if (file?.projectId === projectId && file.relPath && !file.isDir) setDrag({ type: 'file', file, newGroup: crypto.randomUUID() })
      } catch (err) { console.error('[작업 영역] 파일 끌기 오류', err) }
    }
    const end = () => { setDrag(null); setHover(null) }
    window.addEventListener('dragstart', start); window.addEventListener('dragend', end); window.addEventListener('drop', end)
    return () => { window.removeEventListener('dragstart', start); window.removeEventListener('dragend', end); window.removeEventListener('drop', end) }
  }, [projectId])
  const kinds = getTabKinds()
  const split = w.state.outer.split
  const activeKind = w.state.outer.active
  const devToolsKey = useKeyLabel('devTools')
  const pane = w.state.kinds[activeKind]
  const activeGroup = { kind: activeKind, groupId: pane.focusedGroup }
  const zoom = expandedGroup(w.state)
  useEffect(() => { setMenu(null) }, [projectId])
  // Preview는 복제하지 않고 탭을 옆 칸으로 옮겨 나눈다(탭이 둘 이상일 때)
  const splitCommand = (target: GroupTarget, side: SplitSide, id?: string, newGroup = '', newTab = ''): Placement => {
    const source = id ?? w.state.kinds[target.kind].groups[target.groupId]?.active
    if (target.kind === 'preview') return { type: 'edge', kind: 'preview', group: target.groupId, side, newGroup, source: 'drop', id: source }
    const tab = source ? w.state.tabs[source] : undefined
    const comparison = tab && isFollowDiffTab(tab) && followDiff ? followFileComparison(followDiff) : undefined
    return { type: 'duplicate', ...target, side, newGroup, newTab, id: source, comparison }
  }
  const canSplit = (target: GroupTarget, id?: string) =>
    target.kind !== 'activity' && !!planPlacement(w.state, splitCommand(target, 'right', id))
  const runSplit = (target: GroupTarget, side: SplitSide, id?: string) => {
    const source = id ?? w.state.kinds[target.kind].groups[target.groupId]?.active
    if (target.kind === 'activity') return
    if (source) captures.current.get(source)?.()
    t.placeWorkspace(splitCommand(target, side, id, crypto.randomUUID(), crypto.randomUUID()))
  }
  const splitKey = useKeyLabel('split'), terminalHint = useKeyHint('terminal')
  useShortcut('split', () => {
    if (!canSplit(activeGroup) || t.pendingClose) return false
    runSplit(activeGroup, 'right')
  })
  const toggleExpand = (target: GroupTarget) => {
    console.info('[작업 영역]', zoom ? '칸 크기 복원' : '칸 확대', target)
    t.dispatchUser({ type: 'expand', target: zoom ? undefined : target })
  }
  const openMenu = (target: MenuTarget, x: number, y: number, upper?: boolean) =>
    setMenu({ ...target, upper, left: Math.max(8, Math.min(x, window.innerWidth - 278)), top: Math.max(8, Math.min(y, window.innerHeight - 420)) })
  const groupMenuButton = (target: GroupTarget, upper = false) => {
    const expanded = !!menu && 'groupId' in menu && !('tabId' in menu) &&
      menu.kind === target.kind && menu.groupId === target.groupId && !!menu.upper === upper
    return <button type="button" className="icon-btn workspace-menu-trigger" aria-label="그룹 메뉴"
      aria-haspopup="menu" aria-expanded={expanded} title="그룹 메뉴" onMouseDown={e => e.preventDefault()} onClick={e => {
        const rect = e.currentTarget.getBoundingClientRect()
        if (expanded) setMenu(null)
        else openMenu(target, rect.right - 270, rect.bottom + 5, upper)
      }}>⋯</button>
  }
  const outerDrop = (e: DragEvent): Drop | undefined => {
    if (zoom || drag?.type !== 'beside' || !e.dataTransfer.types.includes(TOP_TAB)) return
    const rect = e.currentTarget.getBoundingClientRect()
    const side = dropSide(rect, e.clientX, e.clientY)
    if (!side) return
    const command: Placement = { type: 'beside', kind: drag.kind, side }
    const plan = planPlacement(w.state, command)
    if (plan?.type !== 'beside') return
    const next = plan.outer.split
    const layout: Layout = { type: 'split', dir: next.dir, sizes: next.sizes, children: next.order.map(group => ({ type: 'group', group })) }
    const bounds = groupBounds(layout, drag.kind, rect)
    if (bounds) return { bounds, command, replaced: plan.replaced }
  }
  const groupDrop = (e: DragEvent, kind: TabKind, group: string, strip = false): Drop | undefined => {
    if (zoom || !drag || drag.type === 'beside') return
    if (drag.type === 'tab' ? drag.kind !== kind || !e.dataTransfer.types.includes(TAB) : kind !== 'file' || strip || !e.dataTransfer.types.includes(FILE)) return
    const rect = e.currentTarget.getBoundingClientRect()
    const side = strip ? undefined : dropSide(rect, e.clientX, e.clientY)
    const current = w.state.kinds[kind]
    const tabs = current.groups[group].tabs
    const file = drag.type === 'file' ? drag.file : undefined
    const id = drag.type === 'tab' ? drag.id : Object.values(w.state.tabs).find(tab => tab.kind === 'file' && samePreviewPath(tab.key, drag.file.relPath))?.id
    let insertion: Bounds | undefined
    let index = tabs.length
    if (strip) {
      const target = (e.target as Element).closest<HTMLElement>('[data-workspace-tab]')
      const last = e.currentTarget.querySelector<HTMLElement>('[data-workspace-tab]:last-of-type')
      const tabRect = (target ?? last)?.getBoundingClientRect()
      const after = !target || (!!tabRect && e.clientX >= tabRect.left + tabRect.width / 2)
      const at = tabInsertion(tabs, id!, target?.dataset.workspaceTab, after)
      if (at === undefined) return
      index = at
      const boundary = tabRect ? (after ? tabRect.right : tabRect.left) : rect.left
      insertion = { left: Math.min(rect.right - 2, Math.max(rect.left, boundary - 1)), top: rect.top, width: 2, height: rect.height }
    }
    if (!side && !id) return { bounds: rect, file, group }
    if (!side && !strip && id && tabs.at(-1) === id && current.focusedGroup === group && current.groups[group].active === id) return
    const command: Placement = side
      ? { type: 'edge', kind, group, side, newGroup: drag.newGroup, id, source: 'drop' }
      : { type: 'insert', kind, group, id: id!, index }
    const plan = planPlacement(w.state, command)
    if (!plan || plan.type === 'beside' || plan.type === 'outer') return
    const container = e.currentTarget.closest('.workspace-pane-body')?.getBoundingClientRect()
    const bounds = insertion ?? (container && groupBounds(plan.layout, plan.group, container))
    if (bounds) return { bounds, insertion: strip || undefined, command, file, group, side }
  }
  const dropEvents = (resolve: (e: DragEvent) => Drop | undefined) => ({
    onDragOver: (e: DragEvent) => {
      const drop = resolve(e)
      setHover(drop ?? null)
      if (!drop) return
      e.preventDefault()
      e.dataTransfer.dropEffect = drop.file ? 'copy' : 'move'
    },
    onDragLeave: (e: DragEvent) => {
      if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setHover(null)
    },
    onDrop: (e: DragEvent) => {
      const drop = resolve(e)
      setHover(null)
      setDrag(null)
      if (!drop) return
      e.preventDefault()
      if (drop.file && drop.group) {
        console.info('[작업 영역] drop file', drop.file.relPath, drop.side ?? 'center', drop.group)
        void t.open(drop.file.projectId, drop.file.relPath, false, false, { group: drop.group, side: drop.side })
      } else if (drop.command) t.placeWorkspace(drop.command)
    }
  })
  const preview = w.state.tabs[FILE_PREVIEW_ID]
  const previewBeside = (kind: TabKind) => !!split?.order.includes(kind) && split.order.includes('preview')
  const run = (action: () => void) => { setMenu(null); action() }
  const renderTab = (tab: Tab, kind: TabKind, group: string) => getTabKind(tab.kind)?.render(tab, {
    files: t, projectId: projectId ?? '', focused: kind === activeKind && group === pane.focusedGroup && (!zoom || zoom.kind === kind && zoom.groupId === group),
    onViewState: captureView, onViewChanged: t.scheduleSave,
    openFile: path => { if (kind === 'activity') t.openActivityFile(path); else if (projectId) void t.open(projectId, path) },
    updateBrowser: (id, url, title, sourceUrl) => w.dispatch({ type: 'updateBrowser', id, url, title, sourceUrl }),
    diffPreviewPath: previewBeside('diff') ? preview?.key : undefined,
    previewDiff: t.previewDiff
  }) ?? <div className="empty">이 탭 종류는 현재 사용할 수 없습니다.</div>
  const render = (kind: TabKind, layout: Layout, path: number[] = []): React.ReactNode => {
    if (kind === 'activity') return <ActivityWorkspace t={t} follow={follow} diff={followDiff} gitMarks={gitMarks}
      renderTab={tab => renderTab(tab, kind, w.state.kinds.activity.focusedGroup)} />
    if (layout.type === 'split') return <div className={`workspace-split ${layout.dir}`}>
      {layout.children.map((child, i) => {
        const hidden = !!zoom && zoom.kind === kind && !groupOrder(child).includes(zoom.groupId)
        return <Fragment key={child.type === 'group' ? child.group : `split-${i}`}>
          {i > 0 && !zoom && <SplitHandle layout={layout} index={i} onResize={sizes => w.resize(path, sizes, kind)} />}
          <div className={hidden ? 'workspace-keep hidden' : 'workspace-child'} aria-hidden={hidden} inert={hidden}
            style={{ flex: `${layout.sizes[i]} 1 0` }}>{render(kind, child, [...path, i])}</div>
        </Fragment>
      })}
    </div>
    const g = w.state.kinds[kind].groups[layout.group]
    const active = g.active
    const tab = active ? w.state.tabs[active] : undefined
    const file = tab?.kind === 'file' && t.getViewFile(tab.id)
    const focused = kind === activeKind && g.id === pane.focusedGroup
    const target = { kind, groupId: g.id }
    const insideSplit = w.state.kinds[kind].layout.type === 'split'
    const focus = (event: { target: EventTarget }) => {
      if (!focused && !(event.target as Element).closest('[data-workspace-control], [data-workspace-tab]')) w.focusGroup(g.id, kind)
    }
    return <section data-kind={kind} className={`workspace-group${focused ? ' focused' : ''}`}
      onPointerDown={e => { if (e.button === 0) focus(e) }} onFocusCapture={focus}>
      <div className="workspace-strip workspace-group-strip">
      <ScrollTabs className="workspace-file-tabs" active={active}
        items={g.tabs.map(id => ({ id, label: previewTabTitle(id, w.state.tabs[id].title), select: () => w.activate(id) }))} aria-label="작업 영역 탭" {...(drag?.type === 'tab' && drag.kind === kind ? dropEvents(e => groupDrop(e, kind, g.id, true)) : {})}>
        {g.tabs.map(id => { const item = w.state.tabs[id]; const isFollow = isFollowDiffTab(item); const pinLabel = isFollow ? '파일 고정' : item.pinned ? '고정 풀기' : '탭 고정'; return <div key={id} role="tab" tabIndex={0} aria-selected={active === id} data-workspace-tab={id} data-dragging={drag?.type === 'tab' && drag.id === id || undefined}
          className={`workspace-tab ${active === id ? 'active' : ''}`} data-kind={kind} title={item.key} draggable={!zoom}
          onDragStart={e => {
            e.dataTransfer.setData(TAB, id)
            setTabDragImage(e)
            setDrag({ type: 'tab', id, kind, newGroup: crypto.randomUUID() })
          }}
          onContextMenu={e => { e.preventDefault(); openMenu({ ...target, tabId: id }, e.clientX, e.clientY) }}
          onClick={() => w.activate(id)} onDoubleClick={() => {
            if (isFollow) { if (followDiff) w.pinFollowFile(id, followDiff); return }
            if (kind === 'preview') return
            w.pin(id); console.info(`[작업 영역] pin ${id}`)
          }}
          onKeyDown={e => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); w.activate(id) } }}>
          {getTabKind(item.kind)?.icon}{(() => { const file = t.getViewFile(id); const kind = gitKindOf(gitMarks, file?.relPath); return <span className={`${item.preview ? 'preview' : ''}${kind ? ` git-name git-${kind}` : ''}`}>{previewTabTitle(id, isFollow && followDiff ? followDiff.path.split('/').at(-1) ?? item.title : item.title)}</span> })()}
          {/* 브라우저 탭은 Chrome처럼 고정 개념이 없다 */}
          {kind === 'preview' && <button type="button" data-workspace-control className={`workspace-pin workspace-lock ${isLockedPreview(id) ? 'pinned' : ''}`} aria-pressed={isLockedPreview(id)}
            aria-label={isLockedPreview(id) ? 'Preview 잠금 풀기' : 'Preview 잠그기'} title={isLockedPreview(id) ? '잠금 풀기: 다시 다른 파일을 보여 줍니다' : '잠그기: 이 파일에 고정하고 다음 Preview는 새 탭으로 엽니다'}
            onMouseDown={e => e.preventDefault()} onClick={e => { e.stopPropagation(); console.info('[Preview]', isLockedPreview(id) ? '잠금 풀기' : '잠그기', item.key); w.dispatch({ type: 'lockPreview', id, lockedId: crypto.randomUUID() }) }}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="3" y="7" width="10" height="7" rx="1.2" fill={isLockedPreview(id) ? 'currentColor' : 'none'} /><path d={isLockedPreview(id) ? 'M5 7V5a3 3 0 0 1 6 0v2' : 'M5 7V5a3 3 0 0 1 5.8-1'} /></svg></button>}
          {(kind === 'file' || kind === 'diff' || isFollow) && <button className={`workspace-pin ${item.pinned ? 'pinned' : ''}`} aria-label={pinLabel} title={pinLabel} aria-pressed={item.pinned}
            disabled={isFollow && !followDiff} onClick={e => {
              e.stopPropagation()
              if (isFollow) { if (followDiff) w.pinFollowFile(id, followDiff); return }
              w.togglePin(id); console.info(`[작업 영역] pin ${id} ${!item.pinned}`)
            }}><svg width="12" height="12" viewBox="0 0 16 16" fill={item.pinned ? 'currentColor' : 'none'} stroke="currentColor"><path d="M5 1h6l-1 5 3 3H9v6H7V9H3l3-3z" /></svg></button>}
          <button data-workspace-control type="button" className="workspace-tab-close" data-dirty={t.getViewFile(id)?.dirty || undefined}
            aria-label={kind === 'preview' ? 'Preview 탭 닫기' : t.getViewFile(id)?.dirty ? '탭 닫기 (저장 안 됨)' : '탭 닫기'}
            title={kind === 'preview' ? 'Preview 탭 닫기' : '탭 닫기'} onMouseDown={e => e.preventDefault()}
            onClick={e => { e.stopPropagation(); void t.closeTabs({ tabId: id }) }}><span className="close-mark">×</span><span className="dirty-mark">●</span></button>
        </div> })}
        {kind === 'browser' && <button type="button" className="icon-btn workspace-new-tab" aria-label="새 탭" title="새 탭" onClick={e => { e.stopPropagation(); t.newBrowser(g.id) }}>+</button>}
      </ScrollTabs>
        {file && !file.outside && editorPreviewFormat(file.relPath) && <button type="button" className="small workspace-file-diff"
          aria-pressed={previewBeside('file') && !!preview && samePreviewPath(preview.key, file.relPath)} onClick={() => t.previewFile(file.id)}>Preview</button>}
        {file && !file.outside && <button type="button" className="small workspace-file-diff" onClick={() => w.open(workingDiffTab([file.relPath]))}>Diff</button>}
        <div className="workspace-tools" data-workspace-control>
          {focused && <button type="button" className="icon-btn" disabled={!canSplit(target)}
            aria-label="오른쪽으로 분할" title={canSplit(target) ? `오른쪽으로 분할 (${splitKey && `${splitKey}, `}Alt+클릭: 아래로 분할)` : '분할할 탭이 없습니다'}
            onClick={e => runSplit(target, e.altKey ? 'bottom' : 'right')}>{rowIcon}</button>}
          {(insideSplit || split) && <button type="button" className="icon-btn" aria-label={zoom ? '칸 크기 복원' : '이 칸 확대'}
            title={zoom ? '칸 크기 복원' : '이 칸 확대'} onMouseDown={e => e.preventDefault()}
            onClick={() => toggleExpand(target)}>{zoom ? '↙' : '↗'}</button>}
          {kind !== 'preview' && groupMenuButton(target)}
          {insideSplit && <button type="button" className="icon-btn" aria-label="이 그룹 닫기" title="이 그룹 닫기"
            onMouseDown={e => e.preventDefault()} onClick={() => void t.closeTabs(target)}>{closeIcon}</button>}
        </div>
      </div>
      <div className="workspace-content">{(drag?.type === 'tab' && drag.kind === kind || drag?.type === 'file' && kind === 'file') &&
        <div className="workspace-drop-layer" {...dropEvents(e => groupDrop(e, kind, g.id))} />}{kind === 'browser'
        // 브라우저 탭은 모두 그려 두고 안 보이는 탭만 숨긴다(탭을 바꿔도 페이지·로그인 유지)
        ? g.tabs.map(id => <div key={id} className={`workspace-keep${id === g.active ? '' : ' hidden'}`} aria-hidden={id !== g.active} inert={id !== g.active}>{renderTab(w.state.tabs[id], kind, g.id)}</div>)
        : tab && projectId && t.ready && renderTab(tab, kind, g.id)}
        {!tab && <div className="empty">{kind === 'file' ? '탐색기에서 파일을 누르면 여기에서 열립니다' : kind === 'diff' ? '파일이 바뀌면 여기에서 바뀐 내용을 비교합니다' : kind === 'preview' ? 'Preview를 열면 여기에 표시됩니다' : <EmptyBrowser onOpen={t.openBrowser} />}</div>}</div>
    </section>
  }
  const beside = split && !zoom ? split : undefined
  const chooseKind = (kind: TabKind) => t.selectWorkspaceKind(kind, !zoom)
  const kindLabel = (kind: TabKind) => `${getTabKind(kind)?.label} (${Object.values(w.state.tabs).filter(tab => tab.kind === kind).length})`
  /** shown: 이 줄 아래에 보이는 종류. 나란히 보면 줄이 칸마다 하나씩이다. */
  const kindStrip = (shown: TabKind, defs: typeof kinds, start: boolean, tools: boolean) => <div className={`workspace-strip workspace-kinds${start ? ' start' : ''}`}>
    <ScrollTabs className="workspace-kind-tabs" aria-label="작업 영역 종류" active={shown}
      items={defs.map(({ kind }) => ({ id: kind, label: kindLabel(kind), select: () => chooseKind(kind) }))}>
    {defs.map(def => <div className="workspace-kind" key={def.kind} data-beside={(split && activeKind === def.kind) || undefined}
      data-active={shown === def.kind || undefined} data-replaced={hover?.replaced === def.kind || undefined}>
      <button type="button" role="tab" data-kind={def.kind}
        data-dragging={drag?.type === 'beside' && drag.kind === def.kind || undefined} aria-selected={shown === def.kind} draggable={!zoom}
        onDragStart={e => {
          setMenu(null)
          e.dataTransfer.setData(TOP_TAB, def.kind)
          setTabDragImage(e)
          // 끌기 시작과 동시에 놓기 영역이 책갈피를 덮으면 끌기가 취소된다
          setTimeout(() => setDrag({ type: 'beside', kind: def.kind }))
        }}
        onContextMenu={e => { e.preventDefault(); openMenu({ kind: def.kind }, e.clientX, e.clientY) }}
        onClick={() => chooseKind(def.kind)}>{kindLabel(def.kind)}{def.kind === 'activity' && follow.unseen && <span className="follow-unseen" title="새 변경 있음"> ●</span>}</button>
      {(split?.order.includes(def.kind) || def.kind === 'activity' && shown === 'activity') && <button type="button" className="workspace-kind-close" aria-label={def.kind === 'activity' ? 'AI 작업 닫기' : '나란히 보기에서 빼기'}
        title={def.kind === 'activity' ? 'AI 작업 닫기' : '나란히 보기에서 빼기'} onMouseDown={e => e.preventDefault()}
        onClick={() => {
          if (split?.order.includes(def.kind)) t.placeWorkspace({ type: 'removeKind', kind: def.kind })
          else if (def.kind === 'activity') t.selectWorkspaceKind('file')
        }}>{closeIcon}</button>}
    </div>)}
    </ScrollTabs>
    {tools && <><button type="button" className="terminal-toggle" aria-pressed={terminalOpen} disabled={!onToggleTerminal} title={onToggleTerminal ? `터미널 보이기·숨기기${terminalHint}` : '프로젝트를 열면 터미널을 사용할 수 있습니다'} onClick={onToggleTerminal}>{terminalIcon}터미널</button>
    <button type="button" className="follow-toggle" title={`${followStatusTitle(follow.enabled)} (오른쪽 클릭: 보기 방식)`} aria-label="AI 작업 따라가기" aria-pressed={follow.enabled}
      disabled={!projectId || !follow.settingsReady} onClick={() => { setFollowMenu(null); follow.toggle() }} onContextMenu={e => {
        e.preventDefault()
        if (!projectId) return
        const rect = e.currentTarget.getBoundingClientRect()
        setFollowMenu({ top: rect.bottom + 5, left: Math.max(8, rect.right - 220) })
      }}><FollowIcon enabled={follow.enabled} /></button></>}
    {groupMenuButton({ kind: shown, groupId: w.state.kinds[shown].focusedGroup }, true)}
  </div>
  const paneStrip = (kind: TabKind) => {
    if (!beside) return null
    const solo = soloKind(beside)
    const first = beside.order[0] === kind
    return kindStrip(kind, kinds.filter(def => kind === solo ? def.kind === solo : def.kind !== solo), first, beside.dir === 'row' ? !first : first)
  }
  const followChecks = activityTabs.map(({ kind, label }) => <button key={kind} role="menuitemcheckbox"
    disabled={!projectId || !follow.settingsReady} aria-checked={follow.kinds[kind]} title={followStatusTitle(follow.kinds[kind])}
    onClick={() => follow.setKind(kind, !follow.kinds[kind])}><FollowIcon enabled={follow.kinds[kind]} />{label} 따라보기</button>)
  return <div className="workspace">{!beside && kindStrip(activeKind, kinds, true, true)}{t.opening && t.opening.projectId === projectId && <div className="notice" role="status">{t.opening.name} 여는 중…</div>}
{follow.paused && <div className="notice workspace-follow-paused" role="status">따라보기 멈춤 · <button type="button" onClick={follow.resume}>다시 따라보기</button></div>}
{followMenu && createPortal(<div role="menu" aria-label="따라보기 보기 방식" className="tree-menu follow-menu" style={{ top: followMenu.top, left: followMenu.left }}>
    {followChecks}
  </div>, document.body)}
{menu && createPortal(<div role="menu" aria-label={'tabId' in menu ? '탭 메뉴' : 'groupId' in menu ? '그룹 메뉴' : '상위 탭 메뉴'}
    className="tree-menu workspace-menu" style={{ top: menu.top, left: menu.left }}>
    {!('groupId' in menu) ? <>
      <button role="menuitem" disabled={!planPlacement(w.state, { type: 'beside', kind: menu.kind })}
        title={!planPlacement(w.state, { type: 'beside', kind: menu.kind }) ? '선택된 칸이거나 이미 나란히 보고 있습니다' : undefined}
        onClick={() => run(() => t.placeWorkspace({ type: 'beside', kind: menu.kind }))}>{rowIcon}옆에 열기</button>
      <button role="menuitem" disabled={!split} title={!split ? '나란히 보기 중에 사용할 수 있습니다' : undefined}
        onClick={() => run(() => t.placeWorkspace({ type: 'keepKind', kind: menu.kind }))}>{closeIcon}{getTabKind(menu.kind)?.label} 칸만 남기기</button>
    </> : menu.kind === 'activity' ? followChecks : <>
      {menu.upper && <>{followChecks}<div className="menu-sep" role="separator" /></>}
      {([['right', '오른쪽', rowIcon], ['left', '왼쪽', rowIcon], ['bottom', '아래', columnIcon], ['top', '위', columnIcon]] as const).map(([side, label, icon]) => {
        const id = 'tabId' in menu ? menu.tabId : undefined
        const enabled = canSplit(menu, id)
        return <button key={side} role="menuitem" disabled={!enabled} title={!enabled ? '이 그룹에 분할할 수 있는 탭이 없습니다' : undefined}
          onClick={() => run(() => runSplit(menu, side, id))}>{icon}{label}{side === 'top' || side === 'bottom' ? '로' : '으로'} 분할</button>
      })}
      <div className="menu-sep" role="separator" />
      {'tabId' in menu ? <>
        {([[undefined, '탭 닫기'], ['others', '다른 탭 닫기'], ['right', '오른쪽 탭 닫기'], ['saved', '저장된 탭 닫기']] as const).map(([scope, label]) => {
          const target = { tabId: menu.tabId, scope }
          const ids = closeTargetIds(w.state, target, t.isTabDirty)
          return <button key={label} role="menuitem" disabled={!ids.length} title={!ids.length ? '이 그룹에 닫을 탭이 없습니다' : undefined}
            onClick={() => run(() => void t.closeTabs(target))}>{label}</button>
        })}
      </> : <button role="menuitem" disabled={!planPlacement(w.state, { type: 'merge', kind: menu.kind, groupId: menu.groupId })}
        title={w.state.kinds[menu.kind].layout.type === 'group' ? '내부 분할 중에 사용할 수 있습니다' : undefined}
        onClick={() => run(() => t.placeWorkspace({ type: 'merge', kind: menu.kind, groupId: menu.groupId }))}>{closeIcon}모든 그룹 합치기</button>}
      <button role="menuitem" disabled={!closeTargetIds(w.state, menu).length}
        title={!closeTargetIds(w.state, menu).length ? '이 그룹에 닫을 탭이 없습니다' : undefined}
        onClick={() => run(() => void t.closeTabs({ kind: menu.kind, groupId: menu.groupId }))}>이 그룹 모두 닫기</button>
      {menu.kind === 'browser' && (() => {
        const tabId = 'tabId' in menu ? menu.tabId : w.state.kinds.browser.groups[menu.groupId]?.active
        const page = tabId ? w.state.tabs[tabId]?.state as { url?: string } | undefined : undefined
        return <><div className="menu-sep" role="separator" />
          <button role="menuitem" disabled={!page?.url} title={!page?.url ? '먼저 웹 주소를 열어 주세요' : undefined}
            onClick={() => run(() => window.dispatchEvent(new CustomEvent(BROWSER_DEVTOOLS_EVENT, { detail: tabId })))}>개발자 도구{devToolsKey && <kbd>{devToolsKey}</kbd>}</button></>
      })()}
    </>}
  </div>, document.body)}{t.unsupported && <div className="notice" role="alert">
    {t.unsupported.reason}
    <button onClick={() => { const f = t.unsupported!; void api.invoke('fs.openExternal', f.projectId, f.relPath, f.outside).catch(e => window.alert(errText(e))) }}>기본 프로그램으로 열기</button>
    <button onClick={() => { const f = t.unsupported!; const path = f.relPath.replaceAll('\\', '/'); void api.invoke('fs.openExternal', f.projectId, path.slice(0, path.lastIndexOf('/') + 1) || '.', f.outside).catch(e => window.alert(errText(e))) }}>폴더에서 보기</button>
    <button onClick={() => t.setUnsupported(null)}>닫기</button>
  </div>}<div ref={stage} className={`workspace-stage${split && !zoom ? ` workspace-split workspace-outer ${split.dir}` : ''}`}>
    {kinds.map(({ kind }) => {
      const visible = workspaceKindVisible(w.state, kind, zoom)
      const keep = (kind === 'preview' && Object.values(w.state.tabs).some(tab => tab.kind === 'preview')) || ((kind === 'browser' || kind === 'activity') && Object.values(w.state.tabs).some(tab => tab.kind === kind))
      if (!visible && !keep && !kindVisible(w.state, kind)) return null
      const index = split?.order.indexOf(kind) ?? 0
      return <div key={kind} className={visible ? 'workspace-child workspace-pane' : 'workspace-keep hidden'} aria-hidden={!visible} inert={!visible}
        data-replaced={hover?.replaced === kind || undefined}
        style={visible && split && !zoom ? { order: index * 2, flex: `${split.sizes[index]} 1 0` } : undefined}>
        {beside?.order.includes(kind) && paneStrip(kind)}
        <div className="workspace-pane-body">{render(kind, w.state.kinds[kind].layout)}</div>
      </div>
    })}
    {split && !zoom && <SplitHandle layout={{ type: 'split', dir: split.dir, sizes: split.sizes, children: [] }} index={1} onResize={w.resizeOuter} outer />}
    {drag?.type === 'beside' && <div className="workspace-drop-layer workspace-outer-drop" {...dropEvents(outerDrop)} />}
    {hover && stage.current && (() => {
      const rect = stage.current.getBoundingClientRect()
      const { left, top, width, height } = hover.bounds
      return <div className={`workspace-drop-preview${hover.insertion ? ' insertion' : ''}`}
        style={{ left: left - rect.left, top: top - rect.top, width, height }}>
        {hover.replaced && <span>{getTabKind(hover.replaced)?.label} 칸 대체</span>}
      </div>
    })()}
  </div></div>
}
function SplitHandle({ layout, index, onResize, outer }: { layout: Extract<Layout, { type: 'split' }>; index: number; onResize: (sizes: number[]) => void; outer?: true }) {
  const [dragging, setDragging] = useState(false)
  const sizes = layout.sizes, pair = sizes[index - 1] + sizes[index]
  const resize = (delta: number, extent: number) => {
    const next = [...sizes]
    const total = sizes.reduce((sum, size) => sum + size, 0)
    const min = Math.min(pair / 2, 120 * total / Math.max(1, extent))
    next[index - 1] = Math.max(min, Math.min(pair - min, sizes[index - 1] + delta))
    next[index] = pair - next[index - 1]
    onResize(next)
  }
  const horizontal = layout.dir === 'row'
  const splitExtent = (target: HTMLElement) => {
    const parent = target.parentElement!
    return (horizontal ? parent.clientWidth : parent.clientHeight) - (sizes.length - 1) * SPLIT_HANDLE_SIZE
  }
  return <div className={`workspace-handle ${layout.dir}${dragging ? ' dragging' : ''}`} role="separator" tabIndex={0}
    style={{ flexBasis: SPLIT_HANDLE_SIZE, order: outer ? 1 : undefined }} aria-label="영역 크기 조절" title="경계를 끌어 그룹 크기 조절" aria-orientation={horizontal ? 'vertical' : 'horizontal'}
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(sizes[index - 1] / pair * 100)}
    onKeyDown={e => {
      const keys = horizontal ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
      const direction = keys.indexOf(e.key)
      if (direction < 0) return
      e.preventDefault()
      resize(pair * (direction ? .05 : -.05), splitExtent(e.currentTarget))
    }}
    onPointerDown={e => {
    if (e.button !== 0) return
    e.preventDefault()
    const target = e.currentTarget
    const total = sizes.reduce((a, b) => a + b, 0)
    const extent = splitExtent(target)
    if (extent <= 0) return
    const start = horizontal ? e.clientX : e.clientY
    const started = performance.now()
    console.info('[작업 영역] 크기 조절 시작', layout.dir, index)
    target.setPointerCapture(e.pointerId)
    setDragging(true)
    const move = (ev: PointerEvent) => {
      resize(((horizontal ? ev.clientX : ev.clientY) - start) / extent * total, extent)
    }
    const up = () => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('lostpointercapture', up)
      setDragging(false)
      console.info('[작업 영역] 크기 조절 완료', Math.round(performance.now() - started), 'ms')
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('lostpointercapture', up)
  }} />
}
