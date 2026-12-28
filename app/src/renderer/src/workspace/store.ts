import type { AddonRunEvent } from '../../../shared/ipc-types'
import { useReducer } from 'react'
import { fileModelId, type CloseTarget, type GroupTarget, type Tab, type TabKind, type Layout, type WorkspaceState, type KindState, type LegacyWorkspaceState, type Placement, type SplitSide } from './types'
import { FILE_PREVIEW_ID, isLockedPreview, LOCKED_PREVIEW_PREFIX, samePreviewPath } from '../preview/files'
import { FOLLOW_DIFF_KEY, followFileComparison, isFollowDiffTab, pinnedFollowDiffKey, type PinnedFollowDiff } from '../follow/changes'
import { groupOrder, planPlacement, selectKindOuter, pruneLayout } from './layout'
import { activityKind, activityTabs } from './activityTabs'
import type { FollowKind } from '../follow/activityKinds'
export type { SplitSide } from './types'
export type OpenTab = Pick<Tab, 'kind' | 'key' | 'title' | 'state'>
type OpenOptions = { preview?: boolean; group?: string; background?: boolean }
type InnerAction =
  | { type: 'closeTabs'; ids: string[]; group?: GroupTarget }
  | { type: 'open'; tab: OpenTab; options?: OpenOptions; id: string }
  | { type: 'pin' | 'unpin' | 'togglePin' | 'markEdited'; id: string }
  | { type: 'activate'; id: string; background?: boolean }
  | { type: 'pinFollowFile'; id: string; newId: string; comparison: PinnedFollowDiff }
  | { type: 'split'; groupId: string; dir: 'row' | 'column'; tabId?: string; newGroup: string }
  | { type: 'moveTab'; id: string; toGroup: string; index: number }
  | { type: 'splitTo'; groupId: string; side: SplitSide; tabId?: string; newGroup: string }
  | { type: 'resize'; splitPath: number[]; sizes: number[] }
  | { type: 'focusGroup'; groupId: string }
  | { type: 'updateFile'; id: string; relPath: string; title: string }
  | { type: 'updateBrowser'; id: string; url?: string; title?: string; sourceUrl?: string }
  | { type: 'restore'; state: LegacyWorkspaceState }
function initialInner(): LegacyWorkspaceState {
  return { tabs: {}, groups: { root: { id: 'root', tabs: [] } }, layout: { type: 'group', group: 'root' }, focusedGroup: 'root' }
}
function owner(s: LegacyWorkspaceState, id: string) { return Object.values(s.groups).find(g => g.tabs.includes(id)) }
function replaceablePreview(tab: Tab) { return tab.preview && !isFollowDiffTab(tab) }
function pinnedFollowTab(id: string, comparison: PinnedFollowDiff): Tab {
  return { id, kind: 'diff', key: pinnedFollowDiffKey(comparison.path), title: comparison.path.split(/[\\/]/).at(-1)!, pinned: true, preview: false, state: comparison }
}
function clean(s: LegacyWorkspaceState, groupId?: string) {
  const order = groupOrder(s.layout)
  const keep = new Set(order.filter(id => (groupId !== undefined && id !== groupId) || s.groups[id].tabs.length))
  if (!keep.size) keep.add(order.at(-1)!)
  for (const id of order) if (!keep.has(id)) delete s.groups[id]
  s.layout = pruneLayout(s.layout, id => keep.has(id))!
  if (!s.groups[s.focusedGroup]) {
    const index = order.indexOf(s.focusedGroup)
    s.focusedGroup = order.slice(index + 1).find(id => s.groups[id])
      ?? order.slice(0, index).reverse().find(id => s.groups[id])!
  }
}
function detach(s: LegacyWorkspaceState, id: string) {
  const g = owner(s, id)
  if (!g) return
  const i = g.tabs.indexOf(id); g.tabs.splice(i, 1)
  if (g.active === id) g.active = g.tabs[Math.min(i, g.tabs.length - 1)]
}
type InnerPlacement = Exclude<NonNullable<ReturnType<typeof planPlacement>>, { type: 'beside' | 'outer' }>
type PlaceInner = { type: 'placeInner'; plan: InnerPlacement }
type LegacyPlacement = Extract<InnerAction, { type: 'split' | 'splitTo' | 'moveTab' }>
function innerReducer(state: LegacyWorkspaceState, a: Exclude<InnerAction, LegacyPlacement> | PlaceInner): LegacyWorkspaceState {
  if (a.type === 'restore') return structuredClone(a.state)
  const s = structuredClone(state)
  if (a.type === 'updateFile') {
    const tab = s.tabs[a.id]
    if (!tab || tab.kind !== 'file') return state
    tab.key = a.relPath
    tab.title = a.title
    tab.state = { ...tab.state as object, relPath: a.relPath }
  } else if (a.type === 'updateBrowser') {
    const tab = s.tabs[a.id]; if (!tab || (tab.kind !== 'browser' && tab.kind !== 'preview' && tab.kind !== 'activity')) return state
    if (tab.kind === 'activity' && (!a.sourceUrl || a.sourceUrl !== (tab.state as { sourceUrl?: string })?.sourceUrl)) return state
    if (a.url) {
      if (tab.kind === 'activity' && a.url !== tab.key) tab.title = a.url
      tab.key = a.url; tab.state = { ...tab.state as object, url: a.url }
    }
    if (a.title !== undefined) tab.title = a.title.trim() || tab.key
  } else if (a.type === 'focusGroup') {
    if (!s.groups[a.groupId]) return state
    s.focusedGroup = a.groupId
  } else if (a.type === 'closeTabs') {
    if (!a.ids.length && (!a.group || s.layout.type !== 'split' || s.groups[a.group.groupId]?.tabs.length !== 0)) return state
    for (const id of a.ids) {
      detach(s, id)
      delete s.tabs[id]
    }
    clean(s, a.group?.groupId)
  } else if (a.type === 'pinFollowFile') {
    const source = s.tabs[a.id]
    if (!source || !isFollowDiffTab(source)) return state
    const group = owner(s, a.id)!
    const { comparison } = a
    const key = pinnedFollowDiffKey(comparison.path)
    const existing = group.tabs.find(id => s.tabs[id].key === key)
    const id = existing ?? a.newId
    if (existing) detach(s, existing)
    s.tabs[id] = pinnedFollowTab(id, comparison)
    group.tabs.splice(group.tabs.indexOf(a.id) + 1, 0, id)
    group.active = id
    s.focusedGroup = group.id
  } else if (a.type === 'open') {
    const activity = activityKind(a.tab)
    const existingActivity = activity && Object.values(s.tabs).find(tab => activityKind(tab) === activity)
    if (existingActivity) {
      const group = owner(s, existingActivity.id)!
      const previous = existingActivity.state as { sourceUrl?: string } | undefined
      const incoming = a.tab.state as { sourceUrl?: string } | undefined
      const sameBrowser = activity === 'browser' && incoming?.sourceUrl && incoming.sourceUrl === previous?.sourceUrl
      // 같은 열린 webview는 다시 로드되지 않아 제목 이벤트도 다시 오지 않는다.
      s.tabs[existingActivity.id] = { ...existingActivity, ...a.tab,
        ...(sameBrowser ? { key: existingActivity.key, title: existingActivity.title, state: existingActivity.state } : {}) }
      group.active = existingActivity.id
      s.focusedGroup = group.id
      return s
    }
    const follow = isFollowDiffTab(a.tab)
    const preferred = s.groups[a.options?.group ?? s.focusedGroup]
    const current = preferred?.active ? s.tabs[preferred.active] : undefined
    const existing = current?.key === a.tab.key ? current : preferred?.tabs.map(id => s.tabs[id]).find(t => t.key === a.tab.key)
      ?? Object.values(s.tabs).find(t => t.key === a.tab.key)
    if (existing) {
      const g = owner(s, existing.id)!; g.active = existing.id; s.focusedGroup = g.id
      if (follow || a.options?.preview === false) { existing.pinned = !follow; existing.preview = follow }
      if (existing.kind === 'diff' && (a.tab.state as Partial<PinnedFollowDiff> | undefined)?.type === 'follow-file') existing.state = a.tab.state
      return s
    }
    const g = s.groups[a.options?.group ?? s.focusedGroup]
    if (!g) return state
    if (!follow && a.options?.preview) {
      const old = g.tabs.find(id => replaceablePreview(s.tabs[id]))
      if (old) { detach(s, old); delete s.tabs[old] }
    }
    const preview = follow || !!a.options?.preview
    s.tabs[a.id] = { ...a.tab, id: a.id, pinned: !preview, preview }
    g.tabs.push(a.id); g.active = a.id; s.focusedGroup = g.id
  } else if (a.type === 'resize') {
    let l = s.layout
    for (const i of a.splitPath) { if (l.type !== 'split' || !l.children[i]) return state; l = l.children[i] }
    if (l.type !== 'split' || a.sizes.length !== l.children.length || a.sizes.some(n => !Number.isFinite(n) || n <= 0)) return state
    l.sizes = a.sizes
  } else if (a.type === 'placeInner') {
    const { plan } = a
    s.layout = plan.layout
    if (plan.type === 'merge') {
      const group = s.groups[plan.group]
      const tabs = groupOrder(state.layout).flatMap(id => s.groups[id].tabs)
      const active = group.active ?? tabs[0]
      const preview = active && replaceablePreview(s.tabs[active]) ? active : tabs.find(id => replaceablePreview(s.tabs[id]))
      for (const id of tabs) if (id !== preview && replaceablePreview(s.tabs[id])) {
        s.tabs[id].preview = false
        s.tabs[id].pinned = true
      }
      s.groups = { [group.id]: { id: group.id, tabs, active } }
      s.focusedGroup = group.id
    } else if (plan.type === 'duplicate') {
      const tab = s.tabs[plan.id]
      s.tabs[plan.newTab] = plan.comparison ? pinnedFollowTab(plan.newTab, plan.comparison)
        : { ...tab, id: plan.newTab, ...(tab.kind === 'file' ? { modelId: fileModelId(tab) } : {}) }
      s.groups[plan.group] = { id: plan.group, tabs: [plan.newTab], active: plan.newTab }
      s.focusedGroup = plan.group
    } else if (plan.type === 'edge') {
      if (plan.id) detach(s, plan.id)
      if (plan.removed) delete s.groups[plan.removed]
      s.groups[plan.group] = { id: plan.group, tabs: plan.id ? [plan.id] : [], active: plan.id }
      s.focusedGroup = plan.group
    } else {
      const sameGroup = owner(s, plan.id)?.id === plan.group
      detach(s, plan.id)
      const g = s.groups[plan.group]
      const tab = s.tabs[plan.id]
      if (replaceablePreview(tab) && !sameGroup) { tab.preview = false; tab.pinned = true }
      g.tabs.splice(plan.index, 0, plan.id)
      g.active = plan.id
      s.focusedGroup = g.id
      for (const id of Object.keys(s.groups)) if (id !== g.id && !s.groups[id].tabs.length) delete s.groups[id]
    }
  } else {
    const t = s.tabs[a.id]
    if (!t) return state
    if (a.type === 'activate') { const g = owner(s, a.id)!; g.active = a.id; s.focusedGroup = g.id }
    else {
      if (isFollowDiffTab(t) || (a.type === 'markEdited' && !t.preview)) return state
      t.pinned = a.type === 'unpin' ? false : a.type === 'togglePin' ? !t.pinned : true
      t.preview = !t.pinned
      if (t.preview) {
        const g = owner(s, t.id)!
        for (const id of g.tabs) if (id !== t.id && replaceablePreview(s.tabs[id])) { s.tabs[id].preview = false; s.tabs[id].pinned = true }
      }
    }
  }
  return s
}
export type Action = Exclude<InnerAction, { type: 'restore' }> & { kind?: TabKind }
  | { type: 'finishAddonRun'; run: AddonRunEvent }
  | { type: 'refreshFollowFile'; comparison: PinnedFollowDiff; ids: string[] }
  | { type: 'restore'; state: WorkspaceState; pruneKinds?: TabKind[] }
  | { type: 'close'; id: string }
  | { type: 'expand'; target?: GroupTarget }
  | { type: 'selectKind'; kind: TabKind; inPane?: boolean }
  | { type: 'openBeside'; kind: TabKind; side?: SplitSide; anchor?: TabKind }
  | { type: 'place'; command: Placement }
  | { type: 'resizeOuter'; sizes: number[] }
  | { type: 'reorderActivity'; source: FollowKind; target: FollowKind; after: boolean }
  | { type: 'showPreview'; background?: boolean; tab: Omit<OpenTab, 'kind'>; beside?: 'file' | 'diff' | 'activity' }
  /** Preview 잠그기(일반 Preview → 잠근 탭) 또는 풀기(잠근 탭 → 일반 Preview, 있던 일반 Preview는 닫음) */
  | { type: 'lockPreview'; id: string; lockedId: string }

/** Preview 칸(묶음·배치)을 복사해 고친다 */
function withPreviewPane(state: WorkspaceState, edit: (pane: KindState) => void): WorkspaceState {
  const pane = structuredClone(state.kinds.preview)
  edit(pane)
  return { ...state, kinds: { ...state.kinds, preview: pane } }
}

/** Preview 칸의 탭 순서(잠근 탭과 일반 Preview) */
function previewTabs(state: WorkspaceState): string[] {
  return Object.values(state.kinds.preview.groups).flatMap(group => group.tabs).filter(id => state.tabs[id]?.kind === 'preview')
}

export function initialWorkspace(): WorkspaceState {
  const { tabs, ...file } = initialInner()
  return { tabs, kinds: { file, preview: structuredClone(file), browser: structuredClone(file), diff: structuredClone(file), addon: structuredClone(file), activity: structuredClone(file) }, outer: { active: 'file' } }
}

export function closeTargetIds(state: WorkspaceState, target: CloseTarget, isDirty: (id: string) => boolean = () => false): string[] {
  if ('kind' in target) return [...(state.kinds[target.kind].groups[target.groupId]?.tabs ?? [])]
  if (!('tabId' in target)) return Object.keys(state.tabs)
  const { tabId, scope } = target, tab = state.tabs[tabId]
  if (!tab) return []
  if (!scope) return [tabId]
  const group = Object.values(state.kinds[tab.kind].groups).find(group => group.tabs.includes(tabId))!
  if (scope === 'others') return group.tabs.filter(id => id !== tabId)
  if (scope === 'right') return group.tabs.slice(group.tabs.indexOf(tabId) + 1)
  return group.tabs.filter(id => !isDirty(id))
}

export function closingFileModels(state: WorkspaceState, ids: string[]): string[] {
  const closing = new Set(ids)
  const fileTabs = Object.values(state.tabs).filter(tab => tab.kind === 'file')
  const remaining = new Set(fileTabs.filter(tab => !closing.has(tab.id)).map(fileModelId))
  return [...new Set(fileTabs.filter(tab => closing.has(tab.id)).map(fileModelId))].filter(id => !remaining.has(id))
}

function clearExpansion(state: WorkspaceState) {
  if (!state.expanded) return state
  const { expanded: _, ...layout } = state
  return layout
}

export function expandedGroup(state: WorkspaceState) {
  const target = state.expanded
  if (!target || !kindVisible(state, target.kind)) return
  const pane = state.kinds[target.kind]
  return pane.groups[target.groupId] && (state.outer.split || pane.layout.type === 'split') ? target : undefined
}

export function kindVisible(state: WorkspaceState, kind: TabKind) {
  return state.outer.active === kind || !!state.outer.split?.order.includes(kind)
}

function openBeside(state: WorkspaceState, kind: TabKind, anchor?: TabKind, side?: SplitSide): WorkspaceState {
  return workspaceReducer(anchor === 'activity' ? clearExpansion(state) : state,
    { type: 'place', command: { type: 'beside', kind, anchor, side } })
}

type SavedOuter = WorkspaceState['outer'] & { previewOnly?: true }
type SavedWorkspace = Omit<WorkspaceState, 'kinds' | 'outer'> & {
  kinds: Omit<WorkspaceState['kinds'], 'diff' | 'preview'> & Partial<Pick<WorkspaceState['kinds'], 'diff' | 'preview'>>
  outer: SavedOuter
}

function migratePreview(state: WorkspaceState, previewOnly?: true): WorkspaceState {
  const tab = state.tabs[FILE_PREVIEW_ID]
  if (!tab || tab.kind === 'preview') return state
  const kind = tab.kind
  if (kind !== 'file' && kind !== 'browser') return state
  const inner = { ...state.kinds[kind], tabs: state.tabs }
  const group = owner(inner, tab.id)
  const wasActive = state.outer.active === kind && inner.groups[inner.focusedGroup]?.active === tab.id
  const editorBeside = kind === 'file' && group?.tabs.length === 1 && inner.layout.type === 'split'
    && Object.values(inner.groups).some(item => item.tabs.some(id => id !== tab.id))
  if (group) { detach(inner, tab.id); clean(inner, group.id) }
  const { tabs: _, ...pane } = inner
  state.kinds[kind] = pane
  state.tabs[tab.id] = { ...tab, kind: 'preview' }
  state.kinds.preview.groups.root = { id: 'root', tabs: [tab.id], active: tab.id }
  const { active, split } = state.outer
  const legacyFollowSplit = kind === 'file' && split?.order.includes('diff') && split.order.includes('file')
    && (previewOnly || Object.values(state.tabs).some(item => item.kind === 'diff' && item.key === FOLLOW_DIFF_KEY))
  if (split && legacyFollowSplit) {
    state.outer = { active: active === 'file' ? 'preview' : active, split: { ...split, order: split.order.map(item => item === 'file' ? 'preview' : item) } }
  } else if (split && wasActive) {
    state.outer = { active: 'preview', split: { ...split, order: split.order.map(item => item === kind ? 'preview' : item) } }
  } else if (!split && previewOnly && kind === 'file') {
    state.outer = { active: 'preview' }
  } else if (!split && editorBeside && active === 'file') {
    state = openBeside(state, 'preview', 'file')
    if (wasActive) state.outer.active = 'preview'
  } else if (wasActive) {
    state.outer = { active: 'preview' }
  }
  return state
}

export function migrateWorkspace(value: SavedWorkspace | LegacyWorkspaceState): WorkspaceState {
  if ('kinds' in value) {
    const { tabs, kinds, activityOrder, outer: { previewOnly, active, split } } = structuredClone(value)
    if (activityOrder && !activityOrder.includes('addon')) activityOrder.push('addon')
    const state: WorkspaceState = { tabs, ...(activityOrder && { activityOrder }), kinds: { ...initialWorkspace().kinds, ...kinds }, outer: { active } }
    if (split) {
      const order = split.order.length > 2 ? [active, split.order.find(kind => kind !== active)!] : split.order
      state.outer.split = { ...split, order, sizes: order.map(kind => split.sizes[split.order.indexOf(kind)]) }
    }
    return migratePreview(state, previewOnly)
  }
  const started = performance.now(), result = initialWorkspace()
  result.tabs = structuredClone(value.tabs)
  for (const kind of Object.keys(result.kinds) as TabKind[]) {
    const inner = structuredClone(value)
    inner.tabs = Object.fromEntries(Object.entries(inner.tabs).filter(([, t]) => t.kind === kind))
    for (const g of Object.values(inner.groups)) {
      g.tabs = g.tabs.filter(id => inner.tabs[id])
      if (!g.active || !g.tabs.includes(g.active)) g.active = g.tabs[0]
    }
    clean(inner)
    const { tabs: _, ...pane } = inner
    result.kinds[kind] = pane
  }
  const active = value.groups[value.focusedGroup]?.active
  if (active && value.tabs[active]) result.outer.active = value.tabs[active].kind
  console.info('[workspace] migrate', Object.keys(result.tabs).length, performance.now() - started, 'ms')
  return migratePreview(result)
}
export function workspaceReducer(state: WorkspaceState, a: Action): WorkspaceState {
  if (a.type === 'finishAddonRun') {
    const tab = Object.values(state.tabs).find(tab => activityKind(tab) === 'addon' && tab.key === a.run.runId)
    if (!tab) return state
    return { ...state, tabs: { ...state.tabs, [tab.id]: { ...tab, state: { view: 'addon', run: a.run } } } }
  }
  if (a.type === 'reorderActivity') {
    if (a.source === a.target) return state
    const order = (state.activityOrder ?? activityTabs.map(tab => tab.kind)).filter(kind => kind !== a.source)
    order.splice(order.indexOf(a.target) + Number(a.after), 0, a.source)
    return { ...state, activityOrder: order }
  }
  if (a.type === 'refreshFollowFile') {
    const key = pinnedFollowDiffKey(a.comparison.path)
    const tabs = { ...state.tabs }
    let changed = false
    for (const id of a.ids) {
      const tab = tabs[id]
      if (tab?.kind !== 'diff' || tab.key !== key || !tab.pinned) continue
      const previous = tab.state as PinnedFollowDiff
      if (previous.modified === a.comparison.modified) continue
      tabs[id] = { ...tab, state: a.comparison }
      changed = true
    }
    return changed ? { ...state, tabs } : state
  }
  if (a.type === 'restore') {
    const restored = structuredClone(a.state)
    if (!a.pruneKinds?.length) return restored
    const empty = a.pruneKinds.filter(kind => !Object.values(restored.tabs).some(tab => tab.kind === kind))
    const { active, split } = restored.outer
    const other = split?.order.find(kind => !empty.includes(kind))
    if (split?.order.some(kind => empty.includes(kind)) || empty.includes(active)) {
      restored.outer = { active: empty.includes(active)
        ? other ?? (['file', 'preview', 'diff', 'browser', 'addon'] as const).find(kind => Object.values(restored.tabs).some(tab => tab.kind === kind))
          ?? 'file'
        : active }
    }
    return restored
  }
  if (a.type === 'expand') {
    if (!a.target) return clearExpansion(state)
    const expanded = expandedGroup({ ...state, expanded: a.target })
    if (!expanded) return state
    const grouped = workspaceReducer(state, { type: 'focusGroup', kind: expanded.kind, groupId: expanded.groupId })
    return { ...grouped, expanded }
  }
  if (a.type === 'close') return workspaceReducer(state, { type: 'closeTabs', ids: [a.id] })
  if (a.type === 'closeTabs') {
    const kinds = { ...state.kinds }, tabs = { ...state.tabs }
    let changed = false
    for (const kind of Object.keys(kinds) as TabKind[]) {
      const ids = a.ids.filter(id => tabs[id]?.kind === kind)
      const group = a.group?.kind === kind ? a.group : undefined
      if (!ids.length && !group) continue
      const inner = { ...kinds[kind], tabs: Object.fromEntries(ids.map(id => [id, tabs[id]])) }
      const patched = innerReducer(inner, { type: 'closeTabs', ids, group })
      if (patched === inner) continue
      const { tabs: _, ...pane } = patched
      kinds[kind] = pane
      for (const id of ids) delete tabs[id]
      changed = true
    }
    if (!changed) return state
    const { split, active } = state.outer
    const populated = split?.order.filter(kind => kind === 'activity' || kinds[kind] === state.kinds[kind] || Object.values(tabs).some(tab => tab.kind === kind))
    const outer = populated && populated.length < split!.order.length
      ? { active: populated.includes(active) ? active : populated[0] ?? active }
      : state.outer
    const result = { ...state, tabs, kinds, outer }
    return expandedGroup(result) ? result : clearExpansion(result)
  }
  if (a.type === 'showPreview') {
    const existing = state.tabs[FILE_PREVIEW_ID]
    const oldUrl = (existing?.state as { sourceUrl?: string } | undefined)?.sourceUrl
    const newUrl = (a.tab.state as { sourceUrl?: string } | undefined)?.sourceUrl
    const same = existing && (newUrl ? oldUrl === newUrl : !oldUrl && samePreviewPath(existing.key, a.tab.key))
    if (same && a.beside && a.beside !== 'activity' && state.outer.split?.order.includes(a.beside) && state.outer.split.order.includes('preview')) {
      return workspaceReducer(state, { type: 'place', command: { type: 'keepKind', kind: a.beside } })
    }
    // 같은 파일을 잠근 탭이 있으면 그 탭을 보인다(새로 열지 않음)
    const locked = !newUrl && previewTabs(state).find(id => isLockedPreview(id) && samePreviewPath(state.tabs[id].key, a.tab.key) && !('source' in (state.tabs[id].state as object ?? {})))
    const next = locked ? withPreviewPane(state, pane => { const g = owner({ ...pane, tabs: state.tabs }, locked)!; g.active = locked; pane.focusedGroup = g.id })
      : newUrl && same ? state : withPreviewPane({
        ...state,
        tabs: { ...state.tabs, [FILE_PREVIEW_ID]: { ...a.tab, kind: 'preview' as const, id: FILE_PREVIEW_ID, pinned: true, preview: false } }
      }, pane => {
        // 일반 Preview는 있던 칸에서 바꾸고, 없으면 지금 고른 Preview 칸에 더한다
        const g = owner({ ...pane, tabs: {} }, FILE_PREVIEW_ID) ?? pane.groups[pane.focusedGroup] ?? Object.values(pane.groups)[0]
        if (!g.tabs.includes(FILE_PREVIEW_ID)) g.tabs.push(FILE_PREVIEW_ID)
        g.active = FILE_PREVIEW_ID; pane.focusedGroup = g.id
      })
    return a.background ? next : a.beside ? openBeside(next, 'preview', a.beside) : workspaceReducer(next, { type: 'selectKind', kind: 'preview', inPane: true })
  }
  if (a.type === 'lockPreview') {
    const tab = state.tabs[a.id]
    if (tab?.kind !== 'preview') return state
    const locking = a.id === FILE_PREVIEW_ID
    const nextId = locking ? `${LOCKED_PREVIEW_PREFIX}${a.lockedId}` : FILE_PREVIEW_ID
    const tabs = { ...state.tabs }
    delete tabs[a.id]
    tabs[nextId] = { ...tab, id: nextId }
    return withPreviewPane({ ...state, tabs }, pane => {
      // 풀 때는 있던 일반 Preview를 닫는다(일반 Preview는 하나)
      if (!locking && state.tabs[FILE_PREVIEW_ID]) { const inner = { ...pane, tabs: {} }; detach(inner, FILE_PREVIEW_ID); clean(inner); Object.assign(pane, inner); delete tabs[FILE_PREVIEW_ID] }
      const g = owner({ ...pane, tabs: {} }, a.id)!
      g.tabs[g.tabs.indexOf(a.id)] = nextId
      g.active = nextId; pane.focusedGroup = g.id
    })
  }
  if (a.type === 'selectKind') {
    if (state.outer.active === a.kind) return state
    return { ...(a.kind === state.expanded?.kind ? state : clearExpansion(state)),
      outer: selectKindOuter(state.outer, a.kind, a.inPane) }
  }
  if (a.type === 'openBeside') return openBeside(state, a.kind, a.anchor, a.side)
  if (a.type === 'resizeOuter') {
    if (!state.outer.split || a.sizes.length !== state.outer.split.order.length || a.sizes.some(n => !Number.isFinite(n) || n <= 0)) return state
    return { ...state, outer: { ...state.outer, split: { ...state.outer.split, sizes: a.sizes } } }
  }
  if (a.type === 'place' && (a.command.type === 'beside' || a.command.type === 'keepKind' || a.command.type === 'removeKind')) {
    const plan = planPlacement(state, a.command)
    return (plan?.type === 'beside' || plan?.type === 'outer') ? { ...clearExpansion(state), outer: plan.outer } : state
  }
  const kind = a.type === 'place' ? a.command.kind : a.type === 'open' ? a.tab.kind : 'id' in a ? state.tabs[a.id]?.kind : a.kind ?? state.outer.active
  if (!kind || !state.kinds[kind] || (a.type !== 'place' && a.kind && a.kind !== kind)) return state
  if (kind === 'preview' && ['open', 'pin', 'unpin', 'togglePin', 'markEdited'].includes(a.type)) return state
  if (a.type === 'split' || a.type === 'splitTo' || a.type === 'moveTab') {
    const command: Placement = a.type === 'moveTab'
      ? { type: 'insert', kind, group: a.toGroup, id: a.id, index: a.index }
      : { type: 'edge', kind, group: a.groupId, newGroup: a.newGroup, id: a.tabId,
          side: a.type === 'split' ? a.dir === 'row' ? 'right' : 'bottom' : a.side,
          source: a.type === 'split' ? 'legacy' : 'drop' }
    return workspaceReducer(state, { type: 'place', command })
  }
  const inner: LegacyWorkspaceState = { ...state.kinds[kind], tabs: Object.fromEntries(Object.entries(state.tabs).filter(([, t]) => t.kind === kind)) }
  let next: LegacyWorkspaceState
  if (a.type === 'place') {
    const { command } = a
    const plan = planPlacement(state, command)
    if (!plan || plan.type === 'beside' || plan.type === 'outer') return state
    next = innerReducer(inner, { type: 'placeInner', plan })
  } else next = innerReducer(inner, a)
  if (next === inner) return state
  const { tabs, ...updated } = next
  const remaining = Object.fromEntries(Object.entries(state.tabs).filter(([, t]) => t.kind !== kind))
  let outer = state.outer
  if ((a.type === 'open' && !a.options?.background) || a.type === 'pinFollowFile' || (a.type === 'activate' && !a.background) || a.type === 'focusGroup' || (a.type === 'place' && a.command.type === 'duplicate')) {
    outer = selectKindOuter(outer, kind, true)
  }
  const expanded = state.expanded
  const sameGroup = expanded && (kind !== expanded.kind || updated.focusedGroup === expanded.groupId)
  const backgroundActivity = kind === 'activity' && (a.type === 'open' ? a.options?.background : a.type === 'activate' && a.background)
  const base = backgroundActivity || (expanded?.kind === outer.active && sameGroup && (a.type !== 'place' || a.command.type === 'insert')) ? state : clearExpansion(state)
  return { ...base, tabs: { ...remaining, ...tabs }, kinds: { ...state.kinds, [kind]: updated }, outer }
}
export function useWorkspaceStore() {
  const [state, dispatch] = useReducer(workspaceReducer, undefined, initialWorkspace)
  const place = (command: Placement) => {
    dispatch({ type: 'place', command })
  }
  return { state, dispatch, place,
    selectKind: (kind: TabKind, inPane?: boolean) => { console.info('[workspace] selectKind', kind); dispatch({ type: 'selectKind', kind, inPane }) },
    openBeside: (kind: TabKind, side?: SplitSide, anchor?: TabKind) => { place({ type: 'beside', kind, side, anchor }) },
    resizeOuter: (sizes: number[]) => dispatch({ type: 'resizeOuter', sizes }),
    focusGroup: (groupId: string, kind?: TabKind) => dispatch({ type: 'focusGroup', groupId, kind }),
    open: (tab: OpenTab, options?: OpenOptions) => dispatch({ type: 'open', tab, options, id: crypto.randomUUID() }),
    pin: (id: string) => dispatch({ type: 'pin', id }), unpin: (id: string) => dispatch({ type: 'unpin', id }),
    pinFollowFile: (id: string, comparison: Omit<PinnedFollowDiff, 'type'>) => {
      dispatch({ type: 'pinFollowFile', id, newId: crypto.randomUUID(), comparison: followFileComparison(comparison) })
      console.info('[따라보기] 파일 고정', comparison.path)
    },
    togglePin: (id: string) => dispatch({ type: 'togglePin', id }), markEdited: (id: string) => { if (state.tabs[id]?.preview) console.info(`[작업 영역] pin edited ${id}`); dispatch({ type: 'markEdited', id }) },
    activate: (id: string) => dispatch({ type: 'activate', id }),
    splitTo: (groupId: string, side: SplitSide, tabId?: string, kind = state.outer.active) => {
      const newGroup = crypto.randomUUID()
      const command: Placement = { type: 'edge', kind, group: groupId, side, id: tabId, newGroup, source: 'drop' }
      if (!planPlacement(state, command)) return groupId
      place(command)
      return newGroup
    },
    moveTab: (id: string, toGroup: string, index: number, kind?: TabKind) => place({ type: 'insert', kind: kind ?? state.tabs[id]?.kind ?? state.outer.active, group: toGroup, id, index }),
    resize: (splitPath: number[], sizes: number[], kind?: TabKind) => dispatch({ type: 'resize', splitPath, sizes, kind }) }
}
