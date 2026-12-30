import { t as translate } from '../../../shared/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { api, errText } from '../api'
import { useShortcut } from '../shortcuts'
import { confirmModels } from './workingCopies'
import { useTabShortcuts } from './useTabShortcuts'
import type { useFileModels } from './fileModels'
import { closingFileModels, closeTargetIds, expandedGroup, initialWorkspace, kindVisible, useWorkspaceStore, workspaceReducer, type Action, type SplitSide } from './store'
import { fileModelId, type Tab, type CloseTarget, type Placement, type TabKind, type WorkspaceState } from './types'
import { planPlacement, selectKindOuter, pruneLayout, groupOrder } from './layout'
import type { CloseChoice, Tab as FileTab } from './fileModels'
import { visibleEditorTab } from './activeFile'
import { browserTabByContents, reloadBrowserView, webTab } from './browserViews'
import { activityTab } from './activityTabs'
import { tabPlace } from './tabPlace'
import { confirmDialog } from '../confirm'
import { FOLLOW_DIFF_KEY } from '../follow/changes'
import type { FollowKind } from '../follow/activityKinds'
import { editorPreviewFormat, FILE_PREVIEW_ID, samePreviewPath, type CodePreview, type FilePreviewState, type PreviewFormat } from '../preview/files'
import type { OpenResultRequest } from '@shared/ipc-types'

/** 탐색기에서 끌어 놓은 자리: 대상 편집기 칸과(없으면 칸 안) 방향 */
export type Place = { group: string; side?: SplitSide }
type WorkspacePreviewState = FilePreviewState & { outside?: boolean }
type WorkspaceInteraction = { canFollow: (kind: FollowKind) => boolean; enabled?: boolean }
export function workspaceKindVisible(state: WorkspaceState, kind: TabKind, zoom = expandedGroup(state)) {
  return kindVisible(state, kind) && (!zoom || zoom.kind === kind)
}

export function useFileWorkspace(projectId: string | null, onError: (s: string) => void, files: ReturnType<typeof useFileModels>, revealResult?: () => void, interaction?: { current: WorkspaceInteraction | null }, restoreCopies?: typeof files.restore) {
  const store = useWorkspaceStore()
  const [ready, setReady] = useState<string | null>(null)
  const workspaceProjectId = ready === projectId ? ready : null
  const [results, setResults] = useState<OpenResultRequest[]>([])
  const appliedResult = useRef<{ id: string; activity: boolean } | null>(null)
  const browserRequest = useRef(0)
  const current = useRef({ files, store, projectId, revealResult, workspaceProjectId })
  current.current = { files, store, projectId, revealResult, workspaceProjectId }

  const dispatchAll = useCallback((...actions: Action[]) => actions.forEach(current.current.store.dispatch), [])
  const workspace = {
    ...store,
    open: (tab: Parameters<typeof store.open>[0], options?: Parameters<typeof store.open>[1]) =>
      options?.background ? store.open(tab, options) : dispatchAll({ type: 'open', tab, options, id: crypto.randomUUID() }),
    activate: (id: string) => dispatchAll({ type: 'activate', id }),
    focusGroup: (groupId: string, kind?: TabKind) => dispatchAll({ type: 'focusGroup', groupId, kind })
  }
  const activityBeside = (kind: 'file' | 'preview' | 'diff' | 'browser' | 'addon'): Action =>
    ({ type: 'openBeside', kind, anchor: 'activity' })
  const openFromActivity = (tab: Parameters<typeof store.open>[0] & { kind: 'browser' | 'diff' | 'addon' }) => {
    console.info('[AI 작업] 옆에 열기', tab.kind, tab.key)
    dispatchAll({ type: 'open', id: crypto.randomUUID(), tab, options: { background: true, preview: false } }, activityBeside(tab.kind))
  }
  const selectWorkspaceKind = (kind: TabKind, inPane = false) => {
    console.info('[workspace] selectKind', kind)
    dispatchAll({ type: 'selectKind', kind, inPane })
  }
  const newBrowserTab = (url: string) => ({ kind: 'browser' as const, key: url, title: url, state: { url } })
  const previewAddress = (url: string) => {
    if (!/^file:/i.test(url)) return false
    if (projectId) void api.invoke('browser.preparePreview', projectId, url).then(target => {
      if (current.current.projectId === projectId) showFilePreview(target.path, target, 'user')
    }).catch(e => onError(errText(e)))
    return true
  }
  const openBrowser = (url: string) => { if (!previewAddress(url)) workspace.open(newBrowserTab(url)) }
  const placeWorkspace = useCallback((command: Placement) => {
    const ws = current.current.store
    const started = performance.now()
    const plan = planPlacement(ws.state, command)
    if (!plan) return
    if (plan.type === 'duplicate' && ws.state.tabs[plan.id].kind === 'file') {
      const { viewStates } = current.current.files
      const view = viewStates.current.get(plan.id)
      if (view) viewStates.current.set(plan.newTab, view)
    }
    const operation = plan.type === 'duplicate' && plan.comparison ? 'AI 작업 분할' : command.type
    console.info('[작업 영역] 배치 시작', operation, command.kind)
    dispatchAll({ type: 'place', command })
    console.info('[작업 영역] 배치 완료', operation, Math.round(performance.now() - started), 'ms')
  }, [dispatchAll])
  const showPreview = useCallback((tab: Extract<Action, { type: 'showPreview' }>['tab'], source: 'user' | 'ai', beside?: 'file' | 'diff' | 'activity') => {
    const ws = current.current.store
    const { state } = ws
    const preview = state.tabs[FILE_PREVIEW_ID]
    const pair = state.outer.split?.order
    const closing = source === 'user' && beside && beside !== 'activity' && pair?.includes(beside) && pair.includes('preview') && preview && samePreviewPath(preview.key, tab.key)
    if (closing) { placeWorkspace({ type: 'keepKind', kind: beside }); return }
    console.info('[Preview] 열기', tab.key, beside)
    const action = { type: 'showPreview' as const, beside, tab }
    if (source === 'user') dispatchAll(action)
    else ws.dispatch({ ...action, background: !!interaction?.current?.enabled })
  }, [placeWorkspace, dispatchAll, interaction])
  const showFilePreview = useCallback((relPath: string, info: WorkspacePreviewState, source: 'user' | 'ai', beside?: 'file' | 'diff' | 'activity') => {
    const title = relPath.split('/').at(-1) ?? relPath
    showPreview({ key: relPath, title: `Preview · ${title}`, state: info }, source, beside)
  }, [showPreview])
  const previewFile = (id: string) => {
    const tab = current.current.files.getTab(id)
    if (!tab || tab.outside || tab.projectId !== projectId) return
    const format = editorPreviewFormat(tab.relPath)
    if (format) showFilePreview(tab.relPath, { format, sourceId: id }, 'user', 'file')
  }
  const previewDiff = (relPath: string, format: PreviewFormat) => {
    if (!projectId || ready !== projectId) return
    const source = files.tabs.find(tab => tab.projectId === projectId && !tab.outside && workspace.state.tabs[tab.id] && samePreviewPath(tab.relPath, relPath))
    showFilePreview(relPath, { format, sourceId: source?.id }, 'user', 'diff')
  }
  const previewCode = useCallback((preview: CodePreview) => {
    if (!projectId || ready !== projectId) return
    const ws = current.current.store
    const previous = ws.state.tabs[FILE_PREVIEW_ID]
    const info = previous?.kind === 'preview' ? previous.state as FilePreviewState : undefined
    if (info && 'source' in info && info.source === preview.source && info.format === preview.format) {
      dispatchAll({ type: 'activate', id: FILE_PREVIEW_ID })
      return
    }
    showFilePreview(translate('workspace:codePreview', { format: preview.format === 'html' ? 'HTML' : 'Mermaid' }), preview, 'user')
  }, [projectId, ready, dispatchAll, showFilePreview])
  useEffect(() => {
    const off = api.onBrowser(e => {
    if (e.type === 'open') {
      openBrowser(e.url)
    } else if (e.type === 'openResult') setResults(events => [...events, e])
    else if (e.type === 'viewTab') {
      const ws = current.current.store
      const tab = e.projectId === projectId && ready === projectId ? webTab(ws.state, e.tabId) : undefined
      // 본체는 답을 받자마자 화면을 찍으므로, 탭이 실제로 앞에 나온 뒤에 답한다
      if (tab && (tab.kind === 'activity' ? e.use : e.use || !interaction?.current?.enabled)) {
        flushSync(() => { ws.activate(tab.id); current.current.revealResult?.() })
      }
      void (tab ? tabPlace(tab) : Promise.resolve(null)).then(place => api.invoke('browser.tabReady', e.requestId, place))
        .catch(error => console.error('[브라우저] AI 보기 응답 오류', error))
    } else if (e.type === 'followBrowser' && e.projectId === projectId && ready === projectId && interaction?.current?.canFollow('browser')) {
      const source = browserTabByContents(e.contentsId)
      const tab = source ? current.current.store.state.tabs[source] : undefined
      const request = ++browserRequest.current
      if (tab?.kind === 'activity') {
        current.current.store.dispatch({ type: 'activate', id: tab.id, background: true })
        return
      }
      if (tab?.kind !== 'browser') return
      void api.invoke('browser.followFrame', e.contentsId).then(frame => {
        const w = current.current.store
        if (!frame || browserRequest.current !== request || current.current.projectId !== projectId ||
          !w.state.tabs[tab.id] || !interaction?.current?.canFollow('browser')) return
        const key = `browser-view:${tab.id}`
        w.open({ kind: 'activity', key, title: frame.title || frame.url,
          state: { view: 'browser', sourceId: tab.id, ...frame } }, { background: true })
      }).catch(error => console.info('[따라보기] 브라우저 화면 읽기 오류', errText(error)))
    }
    })
    return () => { browserRequest.current++; off() }
  }, [projectId, ready, interaction])
  useEffect(() => {
    const event = results[0]
    if (!event) return
    const reply = (id: string | null) => {
      appliedResult.current = null
      setResults(events => events.slice(1))
      void api.invoke('browser.resultOpened', event.requestId, id).catch(e => console.error('[작업 영역] 결과 열기 응답 오류', e))
    }
    if (event.projectId !== projectId || event.expiresAt <= Date.now()) { reply(null); return }
    if (ready !== projectId) return
    const { target, source } = event
    if (appliedResult.current?.id !== event.requestId) {
      const activity = source === 'ai' && interaction?.current?.canFollow(target.kind) === true
      appliedResult.current = { id: event.requestId, activity }
      if (activity) {
        const w = current.current.store
        if (target.kind === 'browser') {
          browserRequest.current++
          w.open({ kind: 'activity', key: target.url, title: target.url,
            state: { view: 'browser', url: target.url, sourceUrl: target.url } }, { background: true })
        }
        else w.open({ kind: 'activity', key: target.path, title: target.path.split('/').at(-1) ?? target.path,
          state: { view: 'preview', format: target.format, outside: target.outside } }, { background: true })
      } else {
        const background = source === 'ai' && !!interaction?.current?.enabled
        if (target.kind === 'browser') workspace.open(newBrowserTab(target.url), { preview: false, background })
        else showFilePreview(target.path, { format: target.format, outside: target.outside }, source)
        if (!background) current.current.revealResult?.()
      }
      return
    }
    // reducer가 같은 주소의 탭을 재사용할 수 있어 화면 상태의 ID로 응답한다.
    const tab = appliedResult.current.activity
      ? activityTab(workspace.state, target.kind)
      : target.kind === 'browser' ? Object.values(workspace.state.tabs).find(t => t.kind === 'browser' && t.key === target.url)
        : workspace.state.tabs[FILE_PREVIEW_ID]
    const matches = target.kind === 'browser'
      ? (tab?.kind === 'activity' ? (tab.state as { sourceUrl?: string }).sourceUrl : tab?.key) === target.url
      : tab?.key === target.path
    reply(tab && matches ? tab.id : null)
  }, [results, projectId, ready, workspace.state, showFilePreview])
  useEffect(() => api.onAddonRun(run => {
    const { store, workspaceProjectId } = current.current
    if (workspaceProjectId !== run.projectId) return
    if (run.result) store.dispatch({ type: 'finishAddonRun', run })
    else if (interaction?.current?.canFollow('addon')) {
      store.open({ kind: 'activity', key: run.runId, title: run.name, state: { view: 'addon', run } }, { background: true })
    }
  }), [interaction])

  const showSavedAddon = ({ id, name }: { id: string; name: string }) => {
    const { store, workspaceProjectId, revealResult } = current.current
    if (!projectId || workspaceProjectId !== projectId) return
    if (interaction?.current?.canFollow('addon')) {
      store.open({ kind: 'activity', key: id, title: name, state: { view: 'addon' } }, { background: true })
    } else {
      const background = !!interaction?.current?.enabled
      store.open({ kind: 'addon', key: id, title: name }, { preview: false, background })
      if (!background) revealResult?.()
    }
  }

  const refreshActivityBrowser = async (tab: Tab) => {
    const { sourceId, url } = tab.state as { sourceId?: string; url: string }
    const request = ++browserRequest.current
    const started = performance.now()
    console.info('[AI 작업] 브라우저 새로고침 시작', tab.id)
    try {
      const id = await reloadBrowserView(sourceId ?? tab.id, !!sourceId)
      if (!sourceId) return
      const frame = id === undefined ? undefined : await api.invoke('browser.followFrame', id)
      const { store: w, projectId: currentProject } = current.current
      if (browserRequest.current !== request || currentProject !== projectId || !w.state.tabs[tab.id]) return
      if (frame) w.open({ kind: 'activity', key: tab.key, title: frame.title || frame.url,
        state: { view: 'browser', sourceId, ...frame } }, { background: true })
      else if (id === undefined) w.open({ kind: 'activity', key: url, title: url,
        state: { view: 'browser', url, sourceUrl: url } }, { background: true })
    } catch (error) {
      console.error('[AI 작업] 브라우저 새로고침 오류', error)
      onError(errText(error))
    } finally {
      console.info('[AI 작업] 브라우저 새로고침 종료', Math.round(performance.now() - started), 'ms')
    }
  }
  /** 빈 새 탭(주소창에 입력해 연다). 같은 주소 탭 찾기에 걸리지 않게 따로 key를 준다. */
  const newBrowser = (group?: string, url = '') => { if (previewAddress(url)) return; console.info('[작업 영역] browser new tab'); workspace.open({ kind: 'browser', key: `new:${crypto.randomUUID()}`, title: url || translate('workspace:newTab'), state: { url } }, { preview: false, group }) }
  const openSequence = useRef(0)
  const pendingOpen = useRef<{ pid: string; path: string; outside: boolean; preview: boolean; place?: Place }[]>([])
  const snapshot = useRef<{ project: string; state: WorkspaceState } | null>(null)
  const saving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const save = (project: string, state: WorkspaceState) => {
    const tabs = { ...state.tabs }
    for (const tab of Object.values(tabs)) {
      if (tab.kind !== 'file') continue
      const view = current.current.files.viewStates.current.get(tab.id)
      if (view) tabs[tab.id] = { ...tab, editorView: { cursorState: view.cursorState, viewState: view.viewState } }
    }
    const activity = initialWorkspace().kinds.activity
    for (const tab of Object.values(tabs)) if (tab.kind === 'activity') delete tabs[tab.id]
    void api.invoke('workspace.setState', project, { ...state, tabs, kinds: { ...state.kinds, activity }, expanded: undefined })
      .catch(e => { console.error('[작업 영역] 탭 저장 오류', e); onError(translate('workspace:tabSaveFailed')) })
  }
  const scheduleSave = () => {
    clearTimeout(saving.current)
    saving.current = setTimeout(() => {
      if (snapshot.current) save(snapshot.current.project, snapshot.current.state)
    }, 300)
  }
  useEffect(() => {
    let alive = true
    openSequence.current++
    pendingOpen.current = []
    clearTimeout(saving.current)
    if (snapshot.current) save(snapshot.current.project, snapshot.current.state)
    snapshot.current = null
    current.current.files.viewStates.current.clear()
    setReady(null)
    current.current.files.setUnsupported(null)
    current.current.store.dispatch({ type: 'restore', state: initialWorkspace() })
    if (projectId) {
      const started = performance.now()
      void (async () => {
        const { recovered, skipped } = restoreCopies ? await restoreCopies(projectId, () => alive) : { recovered: [] }
        if (!alive) return
        const saved = await api.invoke('workspace.state', projectId, recovered.map(t => t.relPath))
        if (!alive) return
        const state = saved ?? initialWorkspace()
        const ids = new Map<string, string>()
        for (const tab of Object.values(state.tabs)) {
          if (!alive) return
          if (tab.kind !== 'file') continue
          const info = tab.state as { relPath?: string; outside?: boolean } | undefined
          const modelId = fileModelId(tab)
          const matching = recovered.find(t => t.id === modelId) ?? recovered.find(t => t.relPath === tab.key)
          if (!matching && skipped?.has(info?.relPath ?? tab.key)) continue
          const id = matching?.id ?? await current.current.files.open(projectId, info?.relPath ?? tab.key, info?.outside, () => alive, modelId)
          if (!alive) return
          if (id) ids.set(tab.id, id)
        }
        const restored: WorkspaceState = { ...state, tabs: {}, kinds: structuredClone(state.kinds) }
        const pruneKinds = new Set<WorkspaceState['outer']['active']>()
        for (const tab of Object.values(state.tabs)) {
          // 따라 보기 비교 내용은 메모리에만 있어 다시 켜면 만들 수 없으므로 탭을 되살리지 않는다(다음 변경 때 열림).
          if (tab.kind === 'activity') continue
          if (tab.kind === 'diff' && tab.key === FOLLOW_DIFF_KEY) { pruneKinds.add('diff'); continue }
          const modelId = tab.kind === 'file' ? ids.get(tab.id) : undefined
          if (tab.kind !== 'file') restored.tabs[tab.id] = tab
          else if (modelId) {
            restored.tabs[tab.id] = { ...tab, modelId: modelId === tab.id ? undefined : modelId }
            if (tab.editorView) current.current.files.viewStates.current.set(tab.id, { ...tab.editorView, contributionsState: {} })
          }
          else pruneKinds.add('file')
        }
        for (const pane of Object.values(restored.kinds)) {
          const order = groupOrder(pane.layout)
          for (const g of Object.values(pane.groups)) {
            g.tabs = g.tabs.filter(id => restored.tabs[id])
            if (!g.tabs.includes(g.active!)) g.active = g.tabs[0]
          }
          const keep = new Set(order.filter(id => pane.groups[id].tabs.length))
          if (!keep.size) keep.add(pane.focusedGroup)
          pane.layout = pruneLayout(pane.layout, id => keep.has(id))!
          for (const id of order) if (!keep.has(id)) delete pane.groups[id]
          if (!keep.has(pane.focusedGroup)) pane.focusedGroup = [...keep][0]
        }
        let result = workspaceReducer(restored, { type: 'restore', state: restored, pruneKinds: [...pruneKinds] })
        const linked = new Set(ids.values())
        for (const file of recovered) {
          if (linked.has(file.id)) continue
          const tab = { kind: 'file' as const, key: file.relPath, title: file.name, state: { relPath: file.relPath, outside: file.outside } }
          const duplicate = Object.values(result.tabs).some(t => t.kind === 'file' && t.key === file.relPath)
          if (duplicate) {
            const pane = result.kinds.file
            pane.groups[pane.focusedGroup].tabs.push(file.id)
            result.tabs[file.id] = { ...tab, id: file.id, pinned: true, preview: false }
          } else result = workspaceReducer(result, { type: 'open', tab, id: file.id, options: { preview: false } })
        }
        current.current.store.dispatch({ type: 'restore', state: result })
        setReady(projectId)
        console.info(`[작업 영역] restore ${projectId} ${Math.round(performance.now() - started)}ms`)
      })().catch(e => { if (alive) { onError(errText(e)); setReady(projectId) } })
    }
    return () => { alive = false }
  }, [projectId])
  useEffect(() => {
    if (!projectId || ready !== projectId) return
    // 코드 블록·프로젝트 밖 파일 Preview(일반·잠근 탭)는 다시 켤 때 같은 화면을 만들 수 없어 저장하지 않는다
    const unsaved = Object.values(workspace.state.tabs).filter(tab => {
      const info = tab.kind === 'preview' ? tab.state as WorkspacePreviewState | undefined : undefined
      return tab.kind === 'activity' || !!info && ('source' in info || !!info.outside)
    }).map(tab => tab.id)
    const state = unsaved.length ? workspaceReducer(workspace.state, { type: 'closeTabs', ids: unsaved }) : workspace.state
    snapshot.current = { project: projectId, state }
    scheduleSave()
  }, [workspace.state, projectId, ready])
  useEffect(() => {
    const flush = () => { if (snapshot.current) save(snapshot.current.project, snapshot.current.state) }
    window.addEventListener('beforeunload', flush)
    return () => { window.removeEventListener('beforeunload', flush); clearTimeout(saving.current); flush() }
  }, [])
  useEffect(() => {
    if (ready !== projectId || !ready) return
    const existingModels = new Set(Object.values(workspace.state.tabs).filter(tab => tab.kind === 'file').map(fileModelId))
    for (const file of files.tabs) {
      if (file.projectId !== projectId) continue
      if (!existingModels.has(file.id) && !file.dirty) files.dispose(file.id)
    }
    for (const id of files.viewStates.current.keys()) if (!workspace.state.tabs[id]) files.viewStates.current.delete(id)
    const pane = workspace.state.kinds.file
    const active = pane.groups[pane.focusedGroup]?.active
    const tab = active ? workspace.state.tabs[active] : undefined
    files.setActiveId(tab ? fileModelId(tab) : null)
  }, [workspace.state, ready, projectId])
  useEffect(() => {
    if (ready !== projectId || !ready) return
    for (const wt of Object.values(workspace.state.tabs)) {
      if (wt.kind !== 'file') continue
      const tab = files.getTab(fileModelId(wt))
      if (!tab) continue
      if (tab.dirty && wt.preview) workspace.markEdited(wt.id)
      if (wt.key !== tab.relPath || wt.title !== tab.name) {
        workspace.dispatch({ type: 'updateFile', id: wt.id, relPath: tab.relPath, title: tab.name })
      }
    }
  }, [files.tabs, ready, projectId])
  useShortcut('save', () => {
    if (closing.current) return
    const tab = visibleEditorTab(current.current.store.state)
    if (tab) void current.current.files.save(fileModelId(tab))
  }, !!ready && ready === projectId)

  const open = async (pid: string, path: string, outside = false, preview = false, place?: Place, fromActivity = false) => {
    if (pid !== projectId) return
    if (ready !== pid) { pendingOpen.current.push({ pid, path, outside, preview, place }); console.info(`[작업 영역] open queued ${path} (${pendingOpen.current.length})`); return }
    const started = performance.now(), sequence = ++openSequence.current
    const isCurrent = () => current.current.projectId === pid && sequence === openSequence.current
    try {
      const resolved = await api.invoke('fs.resolve', pid, path)
      if (!isCurrent()) return
      if (resolved.outside && !outside && !(await confirmDialog({ title: translate('workspace:openOutsideFile'), message: translate('workspace:confirmOutsideFile', { path: resolved.absolutePath }), confirmLabel: translate('workspace:open') }))) return
      const file = await api.invoke('browser.file', pid, resolved.outside ? resolved.absolutePath : resolved.relPath, resolved.outside)
      if (!isCurrent()) return
      if (/^(image\/|video\/|application\/pdf$)/.test(file.mime)) {
        const target = resolved.outside ? await api.invoke('browser.preparePreview', pid, resolved.absolutePath) : undefined
        if (!isCurrent()) return
        showFilePreview(target?.path ?? resolved.relPath, { format: 'web', outside: target?.outside }, 'user', fromActivity ? 'activity' : undefined)
        return FILE_PREVIEW_ID
      }
      const id = await current.current.files.open(pid, path, resolved.outside, isCurrent)
      if (!id || !isCurrent()) return
      const ws = current.current.store
      const pane = ws.state.kinds.file
      const groupId = place?.group ?? pane.focusedGroup
      const views = Object.values(ws.state.tabs).filter(tab => tab.kind === 'file' && fileModelId(tab) === id)
      const existing = views.find(tab => pane.groups[groupId]?.tabs.includes(tab.id)) ?? views[0]
      if (place && !ws.state.kinds.file.groups[place.group]) place = undefined
      if (existing) {
        if (place?.side) ws.splitTo(place.group, place.side, existing.id, 'file')
        else if (place) ws.moveTab(existing.id, place.group, ws.state.kinds.file.groups[place.group].tabs.length, 'file')
        const activate: Action = { type: 'activate', id: existing.id, background: fromActivity }
        dispatchAll(activate, ...(fromActivity ? [activityBeside('file')] : []))
        if (!preview) current.current.store.pin(existing.id)
        console.info(`[작업 영역] open focus ${existing.key} ${Math.round(performance.now() - started)}ms`)
        return id
      }
      const tab = current.current.files.getTab(id)
      if (!tab) return
      const target = place?.side ? ws.splitTo(place.group, place.side, undefined, 'file') : place?.group
      const group = pane.groups[place?.group ?? target ?? pane.focusedGroup]
      for (const old of group.tabs) if (current.current.files.dirtyVersion(fileModelId(ws.state.tabs[old])) !== undefined) ws.markEdited(old)
      const action: Action = { type: 'open', id, tab: { kind: 'file', key: tab.relPath, title: tab.name, state: { relPath: tab.relPath, outside: tab.outside } },
        options: { preview, group: target, background: fromActivity } }
      dispatchAll(action, ...(fromActivity ? [activityBeside('file')] : []))
      console.info(`[작업 영역] open ${tab.relPath}${place ? ` ${place.side ?? 'into'} ${place.group}` : ''} ${Math.round(performance.now() - started)}ms`)
      return id
    } catch (e) { if (isCurrent()) { console.error('[작업 영역] 파일 열기 오류', path, e); onError(translate('workspace:fileOpenFailed', { error: errText(e) })) } }
  }
  useEffect(() => {
    if (!projectId || ready !== projectId || !pendingOpen.current.length) return
    const pending = pendingOpen.current.filter(item => item.pid === projectId)
    pendingOpen.current = []
    console.info(`[작업 영역] open queued run ${pending.length}`)
    void (async () => {
      for (const item of pending) {
        if (current.current.projectId !== projectId) return
        await open(item.pid, item.path, item.outside, item.preview, item.place)
      }
    })()
  }, [ready, projectId])
  const [pendingClose, setPendingClose] = useState<FileTab | null>(null)
  const closePrompt = useRef<((choice: CloseChoice) => void) | null>(null)
  const closing = useRef<symbol | null>(null)
  const closed = useRef<Tab[]>([])
  const resolveClose = (choice: CloseChoice) => {
    const reply = closePrompt.current
    closePrompt.current = null
    setPendingClose(null)
    reply?.(choice)
  }
  useEffect(() => () => {
    closePrompt.current?.('cancel')
    closePrompt.current = null
    closing.current = null
  }, [projectId])
  useEffect(() => { setPendingClose(null) }, [projectId])

  const getViewFile = (id: string) => {
    const tab = workspace.state.tabs[id]
    return tab?.kind === 'file' ? files.getTab(fileModelId(tab)) : undefined
  }
  // 저장 안 된 탭 판단은 닫기와 '저장된 탭 닫기' 메뉴가 함께 쓴다
  const isTabDirty = (id: string) => !!getViewFile(id) && files.dirtyVersion(fileModelId(workspace.state.tabs[id])) !== undefined
  const confirm = async (modelIds: string[], isCurrent: () => boolean) => {
    const discarded = await confirmModels(modelIds, files.dirtyVersion, id => new Promise<CloseChoice>(resolve => {
      closePrompt.current = resolve
      setPendingClose(files.getTab(id)!)
    }), files.save, isCurrent, () => onError(translate('workspace:changedWhileClosing')))
    if (!discarded) return
    if (modelIds.some(id => files.dirtyVersion(id) !== discarded.get(id))) {
      onError(translate('workspace:changedWhileClosing'))
      return
    }
    return discarded
  }

  const closeTabs = async (target: CloseTarget) => {
    if (closing.current) return
    const ids = closeTargetIds(workspace.state, target, isTabDirty)
    if (!ids.length && (!('kind' in target) || workspace.state.kinds[target.kind].layout.type !== 'split')) return
    const started = performance.now()
    const transaction = Symbol()
    closing.current = transaction
    const isCurrent = () => closing.current === transaction && current.current.projectId === projectId
    console.info('[작업 영역] 닫기 시작', target, ids.length)
    try {
      const modelIds = closingFileModels(workspace.state, ids)
      const discarded = await confirm(modelIds, isCurrent)
      if (!discarded || !isCurrent()) return
      const ws = current.current.store
      const lastViews = closingFileModels(ws.state, ids)
      if (lastViews.some(id => {
        const version = files.dirtyVersion(id)
        return version !== undefined && version !== discarded.get(id)
      })) {
        onError(translate('workspace:changedWhileClosing'))
        return
      }
      if (lastViews.length) await files.discardModels(lastViews)
      if (!isCurrent() || lastViews.some(id => files.dirtyVersion(id) !== discarded.get(id))) {
        for (const id of lastViews) files.models.current.get(id)?.tracker.change()
        return
      }
      closed.current.push(...ids.map(id => ws.state.tabs[id]).filter(tab => tab && tab.kind !== 'preview' && tab.kind !== 'activity'))
      const browser = activityTab(ws.state, 'browser')
      if (browser && ids.includes(browser.id)) browserRequest.current++
      dispatchAll({ type: 'closeTabs', ids, group: 'kind' in target ? target : undefined })
      lastViews.forEach(files.dispose)
      console.info('[작업 영역] 닫기 완료', ids.length, Math.round(performance.now() - started), 'ms')
    } catch (error) {
      console.error('[작업 영역] 닫기 오류', error)
      onError(errText(error))
    } finally {
      if (closing.current === transaction) closing.current = null
    }
  }
  const removeFiles = (modelIds: string[]) => {
    const ws = current.current.store
    const ids = Object.values(ws.state.tabs).filter(tab => tab.kind === 'file' && modelIds.includes(fileModelId(tab))).map(tab => tab.id)
    ws.dispatch({ type: 'closeTabs', ids })
    modelIds.forEach(files.dispose)
  }
  useTabShortcuts({
    enabled: !!ready && ready === projectId, projectId, workspace, closed,
    close: id => void closeTabs({ tabId: id }),
    reopen: tab => {
      if (tab.kind === 'file' && projectId) {
        const state = tab.state as { relPath: string; outside?: boolean }
        void open(projectId, state.relPath, state.outside)
        return
      }
      workspace.open({ kind: tab.kind, key: tab.key, title: tab.title, state: tab.state }, { preview: false })
    }
  })
  const trash = (projectId: string, rel: string | string[]) => files.trash(projectId, rel, removeFiles)
  return { ...files, closing, confirm, getViewFile, isTabDirty, open, openBrowser, newBrowser, closeTabs, resolveClose, pendingClose, removeFiles, trash,
    workspace, dispatchAll, placeWorkspace, selectWorkspaceKind, scheduleSave, previewFile, previewDiff, previewCode, workspaceProjectId, ready: !!workspaceProjectId,
    showSavedAddon, openFromActivity, openActivityFile: (path: string, outside?: boolean) => projectId && void open(projectId, path, outside, false, undefined, true),
    openActivityPreview: (path: string, state: WorkspacePreviewState) => showFilePreview(path, state, 'user', 'activity'),
    openActivityBrowser: (url: string) => { if (!previewAddress(url)) openFromActivity(newBrowserTab(url)) }, refreshActivityBrowser }
}
