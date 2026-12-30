// 가운데: 탭 + Monaco 편집기 + 디스크 변경 알림
import { t as translate } from '../../../shared/i18n'
import Editor from '@monaco-editor/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { monaco } from '../monaco-setup'
import type { useEditorTabs } from '../useEditorTabs'
import { useMonacoTheme } from '../theme'
import { api } from '../api'
import { useCodeFont } from '../settings/codeFont'
import { FOCUS_EDITOR_EVENT } from './Explorer'
import { ComparisonEditor } from '../workspace/DiffTab'
import type { GitDiffResult } from '@shared/ipc-types'

export type EditorAreaTabs = Pick<ReturnType<typeof useEditorTabs>,
  'activeId' | 'tabs' | 'models' | 'viewStates' | 'setActiveId' | 'close' | 'opening' | 'reload' | 'dismissNotice' | 'save' | 'readComparison'>

export function EditorArea({ t, tabId, viewId, hideTabs = false, focusActive = true, onUserEdit, onViewState, onViewChanged }: {
  t: EditorAreaTabs; tabId?: string; viewId?: string; hideTabs?: boolean; focusActive?: boolean
  onUserEdit?: () => void
  onViewChanged?: () => void
  onViewState?: (viewId: string, capture: (() => void) | undefined) => void
}) {
  const monacoTheme = useMonacoTheme()
  const codeFont = useCodeFont()
  const activeId = tabId ?? t.activeId
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const shownId = useRef<string | null>(null)
  const active = t.tabs.find((x) => x.id === activeId) ?? null
  const [comparison, setComparison] = useState<{ id: string; result: GitDiffResult } | null>(null)
  const conflicted = active?.notice === 'changed' && active.dirty && !active.readOnly
  const compared = conflicted && comparison?.id === active.id ? comparison.result : null
  const [comparing, setComparing] = useState<string | null>(null)
  useEffect(() => { if (!conflicted) setComparing(null) }, [conflicted, activeId])
  // 보고 있는 동안 디스크나 다른 칸의 편집 내용이 바뀌면 비교도 새로 읽는다
  const comparedId = conflicted && comparing === active.id ? comparing : null
  useEffect(() => {
    if (!comparedId || !active) return
    const { projectId, relPath } = active
    let sequence = 0
    const refresh = () => {
      const current = ++sequence
      void t.readComparison(comparedId).then(result => { if (current === sequence && result) setComparison({ id: comparedId, result }) })
    }
    refresh()
    const off = api.onFsChanged(event => { if (event.projectId === projectId && event.relPath === relPath) refresh() })
    const edits = t.models.current.get(comparedId)?.model.onDidChangeContent(refresh)
    return () => { sequence++; off(); edits?.dispose(); setComparison(null) }
  }, [comparedId, active?.projectId, active?.relPath, t.readComparison])
  const large = (active?.size ?? 0) > 5 * 1024 * 1024

  const shownView = useRef<string | undefined>(undefined)
  const switching = useRef(false)
  const changed = useRef(onViewChanged)
  changed.current = onViewChanged
  const edit = useRef(onUserEdit)
  edit.current = onUserEdit
  const saveView = () => {
    const ed = editorRef.current
    const id = shownId.current
    const info = id ? t.models.current.get(id) : undefined
    if (!ed || !info || info.model.isDisposed() || ed.getModel() !== info.model) return
    const state = ed.saveViewState()
    if (shownView.current && state) t.viewStates.current.set(shownView.current, state)
    else if (!shownView.current) info.viewState = state
  }
  const showActive = (): void => {
    const ed = editorRef.current
    const info = activeId ? t.models.current.get(activeId) : undefined
    if (!ed || (shownId.current === activeId && shownView.current === viewId && ed.getModel() === (info?.model ?? null))) return
    saveView()
    switching.current = true
    ed.setModel(info?.model ?? null)
    const state = viewId ? t.viewStates.current.get(viewId) : info?.viewState
    if (state) ed.restoreViewState(state)
    switching.current = false
    shownId.current = activeId
    shownView.current = viewId
    // 탐색기에서 한 번 눌러 보는 동안은 커서를 탐색기에 둔다(VS Code와 같게)
    if (info && focusActive && !document.activeElement?.closest('.advanced-explorer-row')) ed.focus()
  }

  useLayoutEffect(showActive, [activeId, t.tabs.length, viewId])
  useLayoutEffect(() => () => saveView(), [])
  useEffect(() => {
    if (!focusActive) return
    const focus = () => editorRef.current?.focus()
    window.addEventListener(FOCUS_EDITOR_EVENT, focus)
    return () => window.removeEventListener(FOCUS_EDITOR_EVENT, focus)
  }, [focusActive])
  useLayoutEffect(() => {
    if (!viewId || !onViewState) return
    onViewState(viewId, saveView)
    return () => onViewState(viewId, undefined)
  }, [viewId, onViewState])

  return (
    <section className="editor-area">
      {!hideTabs && <div className="tabs" role="tablist">
        {t.tabs.map((tab) => (
          <div
            key={tab.id}
            role="tab"
            aria-selected={tab.id === activeId}
            className={`tab ${tab.id === activeId ? 'active' : ''}`}
            title={tab.relPath}
            onClick={() => t.setActiveId(tab.id)}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault()
                t.close(tab.id)
              }
            }}
          >
            <span className="tab-name">{tab.name}</span>
            <button
              className="tab-close"
              title={tab.dirty ? translate('workspace:unsavedClose') : translate('common:close')}
              onClick={(e) => {
                e.stopPropagation()
                t.close(tab.id)
              }}
            >
              <span className="when-clean">×</span>
              {tab.dirty && <span className="dirty-dot">●</span>}
            </button>
          </div>
        ))}
      </div>}

      {!hideTabs && t.opening && <div className="notice" role="status">{translate('workspace:openingFile', { name: t.opening.name })}</div>}
      {active?.readOnly && <div className="notice">{translate('workspace:binaryReadOnly')}</div>}
      {active?.notice === 'changed' && (
        <div className="notice">
          {translate('workspace:fileChanged')}{active.dirty && translate('workspace:hasUnsavedChanges')}
          {conflicted && <>
            <button aria-pressed={!!comparedId} onClick={() => setComparing(comparedId ? null : active.id)}>{translate('workspace:compare')}</button>
            <button onClick={() => void t.save(active.id, true)}>{translate('workspace:overwrite')}</button>
          </>}
          <button onClick={() => void t.reload(active.id)}>{translate('workspace:reloadFromDisk')}</button>
          <button onClick={() => t.dismissNotice(active.id)}>{translate('workspace:ignore')}</button>
        </div>
      )}
      {active?.notice === 'deleted' && (
        <div className="notice">
          {translate('workspace:fileDeleted')}{!active.readOnly && translate('workspace:saveRecreates')}
          <button onClick={() => t.dismissNotice(active.id)}>{translate('common:close')}</button>
        </div>
      )}

      {compared && active && <>
        <p className="git-diff-path">{active.name} · {translate('workspace:diskComparison')}</p>
        <ComparisonEditor key={active.id} path={active.relPath} result={compared} />
      </>}
      <div className="editor-host" style={{ display: compared ? 'none' : undefined }}>
        {!active && <div className="empty">{translate('workspace:editorEmpty')}</div>}
        <div className="editor-frame" style={{ visibility: active ? 'visible' : 'hidden' }}>
          <Editor
            keepCurrentModel
            theme={monacoTheme}
            options={{
              automaticLayout: true, minimap: { enabled: false }, fontSize: codeFont.size, fontFamily: codeFont.family,
              largeFileOptimizations: true, readOnly: active?.readOnly ?? false,
              wordBasedSuggestions: large ? 'off' : 'matchingDocuments',
              occurrencesHighlight: large ? 'off' : 'singleFile'
            }}
            onMount={(ed) => {
              const initial = ed.getModel()
              editorRef.current = ed
              ed.onDidChangeModelContent(event => {
                if (!event.isFlush && ed.hasTextFocus()) edit.current?.()
              })
              const onPositionChanged = () => {
                if (!shownView.current || switching.current) return
                saveView()
                changed.current?.()
              }
              ed.onDidChangeCursorSelection(onPositionChanged)
              ed.onDidScrollChange(onPositionChanged)
              showActive()
              if (initial && initial !== ed.getModel()) initial.dispose()
            }}
          />
        </div>
      </div>
    </section>
  )
}
