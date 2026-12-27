import { t } from '../../../shared/i18n'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api'
import type { ModAction, ModRender, ModSnapshot } from '../../../shared/claudePlugins'
import type { ModTree } from '../../../shared/modTree'
import { ClaudeModTree } from './ClaudeModTree'
import './claudeMods.css'
/** 공식 확장 webview/index.js의 상수(rKt=12, poe=12) */
const INLINE_ROWS = 12, ABOVE_PROMPT_ROWS = 12
function Drawing({ sessionId, component, instanceId, title, revision, state, isWorking, docked = false }: { sessionId: string; component: 'Pane' | 'AbovePrompt'; instanceId: string; title?: string; revision: number; state: ModSnapshot; isWorking: boolean; docked?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const [tree, setTree] = useState<ModTree>(null), [change, setChange] = useState(0)
  const previousScroll = useRef(0)
  const appliedScroll = useRef<unknown>(null)
  const measured = useRef<number | undefined>(undefined)
  const [columns, setColumns] = useState<number>(), [rows, setRows] = useState(9)
  useEffect(() => {
    const element = root.current
    if (!element) return
    const measure = () => {
      const nextColumns = Math.floor(element.clientWidth / 8)
      if (nextColumns <= 1) return
      // 진단: 칸 수가 바뀔 때 스크롤바 유무(내용 높이 > 보이는 높이)를 같이 남긴다
      if (nextColumns !== measured.current) {
        const scroller = docked ? element : element.closest('.claude-mods')
        console.info(`[진단] mod size ${component} cols ${measured.current ?? '-'}->${nextColumns} width=${element.clientWidth} scroll=${scroller ? scroller.scrollHeight > scroller.clientHeight : '-'}`)
        measured.current = nextColumns
      }
      setColumns(nextColumns)
      const line = parseFloat(getComputedStyle(element).lineHeight) || 20
      // 공식 확장과 같게: 옆에 붙은 칸은 그 칸 높이, 입력창 위(AbovePrompt)는 창(body) 높이를 줄 수로 잰다
      if (docked) setRows(Math.max(1, Math.floor(element.clientHeight / line)))
      else if (component === 'AbovePrompt') setRows(Math.max(1, Math.floor(document.body.clientHeight / line)))
    }
    const observer = new ResizeObserver(measure); observer.observe(element); if (component === 'AbovePrompt') observer.observe(document.body); measure()
    return () => observer.disconnect()
  }, [docked, component])
  useEffect(() => {
    if (!columns) return
    let alive = true
    // 공식 확장(webview/index.js)과 같게: 옆에 붙은(dock) 칸은 잰 높이, 대화 안(inline) 칸은 12줄, AbovePrompt 화면 크기는 잰 창 높이(내용 줄 수 maxRows는 12)
    const viewport = { columns, rows: component === 'Pane' && !docked ? INLINE_ROWS : rows, isFullscreen: docked }
    const request: ModRender = { component, instanceId, viewport, props: component === 'Pane' ? { title: title ?? '', isFocused: state.focusedId === instanceId, bodyColumns: viewport.columns, placement: docked ? 'dock' : 'inline', scroll: { offset: previousScroll.current, bodyRows: viewport.rows }, view: {} } : { hasSurvey: false, isCollapsed: false, isWorking, maxRows: ABOVE_PROMPT_ROWS, bodyColumns: viewport.columns, scroll: { offset: 0, bodyRows: ABOVE_PROMPT_ROWS }, view: {} } }
    console.info(`[진단] mod render ${component} ${instanceId} cols=${viewport.columns} rows=${viewport.rows} rev=${revision} change=${change} working=${isWorking}`)
    void api.invoke('plugins.render', sessionId, request).then(value => { if (alive) setTree(value as ModTree) }).catch(() => { if (alive) setTree(null) })
    return () => { alive = false }
  }, [sessionId, component, instanceId, title, revision, change, columns, rows, docked, state.focusedId, isWorking])
  useEffect(() => {
    if (state.focus?.component === component && state.focus.instanceId === instanceId) {
      const target = [...root.current?.querySelectorAll<HTMLElement>('[data-mod-key]') ?? []].find(el => el.dataset.modPlugin === state.focus?.plugin && el.dataset.modKey === state.focus?.key)
      target?.focus()
    }
    // 패널이 옮긴 스크롤: 끝 따라가기는 내용이 바뀔 때마다, 특정 위치는 새로 받았을 때 한 번만 적용한다(다시 그릴 때마다 되돌리면 사용자가 내린 스크롤이 위로 튄다)
    const scroll = state.scroll
    if (scroll?.component === component && scroll.instanceId === instanceId && root.current && (scroll.followEnd || appliedScroll.current !== scroll)) {
      appliedScroll.current = scroll
      root.current.scrollTop = scroll.followEnd ? root.current.scrollHeight : scroll.offset * parseFloat(getComputedStyle(root.current).lineHeight || '20')
    }
  }, [state.focus, state.scroll, component, instanceId, tree])
  useEffect(() => { if (state.focusRequestedId === instanceId) root.current?.focus() }, [state.focusRequestedId, instanceId])
  const action = (r: ModAction) => { void api.invoke('plugins.modAction', sessionId, r).then(() => setChange(v => v + 1)).catch(() => undefined) }
  return <div ref={root} tabIndex={-1} className={docked ? 'claude-mod-drawing docked' : 'claude-mod-drawing'} data-engine-site={component} onScroll={e => {
    const el = e.currentTarget, line = parseFloat(getComputedStyle(el).lineHeight) || 20, offset = Math.floor(el.scrollTop / line), by = offset - previousScroll.current
    if (!by) return
    previousScroll.current = offset
    action({ action: 'scroll', component, instanceId, offset, by, bodyRows: Math.floor(el.clientHeight / line), contentRows: Math.ceil(el.scrollHeight / line) })
  }} onFocus={e => { const el = e.target as HTMLElement; const plugin = el.dataset.modPlugin, key = el.dataset.modKey; action({ action: 'element-focus', component, instanceId, isHeld: true, element: plugin && key ? { plugin, key } : null }) }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) action({ action: 'element-focus', component, instanceId, isHeld: false, element: null }) }}><ClaudeModTree tree={tree} action={action} component={component} instanceId={instanceId} /></div>
}
/** dock: 대화창이 넓을 때(공식 확장 기준 800px 이상) 패널을 붙일 오른쪽 칸. 없으면 대화 안(inline)에 그린다 */
// 채팅 입력 등으로 대화 화면이 다시 그려져도 mod 영역은 자기 상태가 바뀔 때만 다시 그린다(memo)
export const ClaudeMods = memo(ClaudeModsView)
function ClaudeModsView({ sessionId, isWorking, dock }: { sessionId: string; isWorking: boolean; dock?: HTMLElement | null }) {
  const [state, setState] = useState<ModSnapshot | null>(null)
  const snapshotKey = useRef<string | null>(null)
  const updateState = useCallback((next: ModSnapshot | null) => {
    // Toast expiry and hook counts can change without incrementing the revision.
    const key = next && JSON.stringify(next)
    if (snapshotKey.current === key) return
    snapshotKey.current = key
    setState(next)
  }, [])
  const liveSession = useRef<string | null>(null)
  useEffect(() => {
    let alive = true, pending = false
    liveSession.current = sessionId
    updateState(null)
    const refresh = async () => { if (pending) return; pending = true; try { const s = await api.invoke('plugins.mods', sessionId); if (alive) updateState(s) } catch { if (alive) updateState(null) } finally { pending = false } }
    // 본체가 mod 상태 변화를 알릴 때만 다시 읽는다(Claude 공식 ui_* 알림 기반). 알림이 바쁜 순간 겹쳐 와도 읽기는 한 번에 하나
    let again = false
    const pull = async () => { if (pending) { again = true; return } await refresh(); if (again && alive) { again = false; void pull() } }
    void pull()
    const unsubscribe = api.onClaudeModsChanged(id => { if (id === sessionId) void pull() })
    return () => { alive = false; liveSession.current = null; unsubscribe(); void api.invoke('plugins.modAction', sessionId, { action: 'detach' }).catch(() => undefined) }
  }, [sessionId, updateState])
  // 알림(toast)은 시간이 지나면 사라져야 하므로, 가장 먼저 끝나는 알림 시각에 한 번 다시 읽는다
  useEffect(() => {
    const next = state?.toasts.reduce((min, t) => Math.min(min, t.expires), Infinity) ?? Infinity
    if (!Number.isFinite(next)) return
    const timer = setTimeout(() => { void api.invoke('plugins.mods', sessionId).then(s => { if (liveSession.current === sessionId) updateState(s) }).catch(() => undefined) }, Math.max(0, next - Date.now()) + 50)
    return () => clearTimeout(timer)
  }, [state, sessionId, updateState])
  if (!state) return null
  const pane = state.panes.find(p => p.id === state.shownId)
  const action = (r: ModAction) => { void api.invoke('plugins.modAction', sessionId, r).then(() => liveSession.current === sessionId ? api.invoke('plugins.mods', sessionId) : null).then(s => { if (s && liveSession.current === sessionId) updateState(s) }).catch(() => undefined) }
  const tabs = !!state.panes.length && state.available && <nav aria-label={t('settings:pluginPanels')} className="card-row">{state.panes.map(p => <button type="button" aria-pressed={pane?.id === p.id} key={p.id} onClick={() => action({ action: 'show', id: p.id })}>{p.title}</button>)}{pane && <button type="button" aria-label={t('settings:closePluginPanel')} onClick={() => action({ action: 'close', id: pane.id })}>×</button>}</nav>
  const docked = !!dock && !!pane && state.available
  return <div className="claude-mods">
    {docked ? createPortal(<>{tabs}<section aria-label={pane.title} className="claude-mod-pane docked" tabIndex={-1} style={{ backgroundColor: pane.backgroundColor }} onKeyDown={e => { if (e.key === 'Escape' && pane.closeOnEscape) { e.stopPropagation(); action({ action: 'close', id: pane.id }) } }} onFocus={() => action({ action: 'focus', id: pane.id })} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) action({ action: 'focus', id: null }) }}><Drawing sessionId={sessionId} component="Pane" instanceId={pane.id} title={pane.title} revision={state.revision} state={state} isWorking={isWorking} docked /></section></>, dock) : tabs}
    {!docked && pane && state.available && <section aria-label={pane.title} className="claude-mod-pane" tabIndex={-1} style={{ backgroundColor: pane.backgroundColor }} onKeyDown={e => { if (e.key === 'Escape' && pane.closeOnEscape) { e.stopPropagation(); action({ action: 'close', id: pane.id }) } }} onFocus={() => action({ action: 'focus', id: pane.id })} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) action({ action: 'focus', id: null }) }}><Drawing sessionId={sessionId} component="Pane" instanceId={pane.id} title={pane.title} revision={state.revision} state={state} isWorking={isWorking} /></section>}
    {state.available && <Drawing sessionId={sessionId} component="AbovePrompt" instanceId="above-prompt" revision={state.revision} state={state} isWorking={isWorking} />}
    {!!state.startupHooks && <p role="status"><span className="spinner" /> {t('settings:startupHooks')}</p>}
    {!state.startupHooks && !!state.promptHooks && <p role="status"><span className="spinner" /> {t('settings:promptHooks')}</p>}
    {Object.entries(state.statuses).map(([plugin, text]) => <p className="claude-mod-status" role="status" key={plugin} title={plugin}>{text}</p>)}
    <div className="claude-mod-toasts" aria-live="polite">{(pane?.holdToasts ? [] : state.toasts).map(t => <div className="claude-mod-toast" key={t.id} title={t.plugin}>{t.text}</div>)}</div>
  </div>
}
