import { t } from '../../../shared/i18n'
import { comparisonLabel } from '../follow/comparisonLabel'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { monaco } from '../monaco-setup'
import { gitDiffLabel, type GitDiffRequest, type GitDiffResult } from '@shared/ipc-types'
import { api, errText } from '../api'
import { gitStatusUpdates } from '../gitColor'
import { currentTheme, monacoTheme, useMonacoTheme } from '../theme'
import { currentCodeFont, useCodeFont } from '../settings/codeFont'
import type { Tab } from './types'
import { useFollowDiff, type FileDiffList, type FollowDiff } from '../follow/diffTabs'
import { FOLLOW_DIFF_KEY, createDiffEditorCache, firstChangedLine, type PinnedFollowDiff } from '../follow/changes'
import { resolveDiffPreview, samePreviewPath, type PreviewFormat } from '../preview/files'

const diffEditors = createDiffEditorCache<monaco.editor.IStandaloneDiffEditor>()

type DiffPreview = { previewPath?: string; onPreview: (path: string, format: PreviewFormat) => void; onOpenFile: (path: string) => void }
type ComparisonProps = DiffPreview & { projectId: string }

export function DiffTab({ tab, ...props }: ComparisonProps & { tab: Tab }) {
  if (tab.key === FOLLOW_DIFF_KEY) return <FollowComparison {...props} />
  const state = tab.state as GitDiffRequest | FileDiffList | PinnedFollowDiff | undefined
  if (state && 'type' in state && state.type === 'follow-file') return <section className="editor-area git-diff" aria-label={t('workspace:fileDiff')}>
    <div className="follow-diff-head">
      <p className="git-diff-path" title={state.path}>{state.path} · {comparisonLabel(state.label)}</p>
      <OpenFileButton path={state.path} onOpenFile={props.onOpenFile} />
      <DiffPreviewButton path={state.path} {...props} />
    </div>
    <ComparisonEditor path={state.path} result={state} />
  </section>
  if (state && 'type' in state && state.type === 'files') return <WorkingFile key={state.paths[0]} {...props} path={state.paths[0]} />
  return <GitComparison {...props} request={state as GitDiffRequest | undefined} />
}

function DiffPreviewButton({ projectId, path, previewPath, onPreview }: ComparisonProps & { path: string }) {
  const [target, setTarget] = useState<Awaited<ReturnType<typeof resolveDiffPreview>>>()
  useEffect(() => {
    let alive = true
    void resolveDiffPreview(api.invoke, projectId, path).then(file => { if (alive) setTarget(file) })
      .catch(e => { if (alive) console.info('[Preview] Diff 파일 경로 확인 오류', path, errText(e)) })
    return () => { alive = false }
  }, [projectId, path])
  if (!target) return null
  return <button type="button" className="small" aria-pressed={!!previewPath && samePreviewPath(previewPath, target.path)}
    onClick={() => onPreview(target.path, target.format)}>Preview</button>
}

// Diff 탭에서 같은 파일을 편집기 탭으로 연다(VS Code의 '파일 열기'와 같은 역할)
function OpenFileButton({ path, onOpenFile }: { path: string; onOpenFile: (path: string) => void }) {
  return <button type="button" className="small" title={t('workspace:openPathInEditor', { path })} onClick={() => {
    console.info('[Diff] 파일 열기', path)
    onOpenFile(path)
  }}>{t('main:openFile')}</button>
}

function FollowComparison({ projectId }: ComparisonProps) {
  const diff = useFollowDiff(projectId)
  return <section className="editor-area git-diff follow-inline-diff" aria-label={t('workspace:aiTaskDiff')}>
    {diff ? <ComparisonEditor path={diff.path} result={diff} follow={diff} />
      : <p className="empty" role="status">{t('workspace:diffEmpty')}</p>}
  </section>
}

function WorkingFile({ projectId, path, ...preview }: ComparisonProps & { path: string }) {
  const [request, setRequest] = useState<GitDiffRequest | null>()
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    void api.invoke('git.diffFile', projectId, path).then(value => { if (alive) setRequest(value) })
      .catch(e => { if (alive) setError(errText(e)) })
    return () => { alive = false }
  }, [projectId, path])
  if (!request) return <div className="follow-diff-status">
    <p className="git-diff-path">{path}</p>
    <p className="empty" role={error ? 'alert' : 'status'}>{error || (request === null ? t('workspace:noDiffRepository') : t('workspace:loadingDiff'))}</p>
  </div>
  return <GitComparison projectId={projectId} request={request} working {...preview} />
}

function GitComparison({ projectId, request, working = false, onOpenFile, ...preview }: ComparisonProps & { request?: GitDiffRequest; working?: boolean }) {
  const [result, setResult] = useState<GitDiffResult>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!request) return
    let sequence = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const projectPath = request.repo === '.' ? request.path : `${request.repo}/${request.path}`
    const reload = () => {
      const current = ++sequence
      void api.invoke('git.diff', projectId, request).then(diff => {
        if (current !== sequence) return
        setResult(diff)
        setError('')
      }).catch(e => { if (current === sequence) setError(errText(e)) })
    }
    reload()
    const off = api.onFsChanged(event => {
      if (event.projectId !== projectId || event.relPath !== projectPath) return
      clearTimeout(timer)
      timer = setTimeout(reload, 220)
    })
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === projectId) {
        clearTimeout(timer)
        reload()
      }
    }
    gitStatusUpdates.addEventListener('changed', changed)
    return () => {
      sequence++
      clearTimeout(timer)
      off()
      gitStatusUpdates.removeEventListener('changed', changed)
    }
  }, [projectId, request?.repo, request?.path, request?.staged, request?.indexOnly])

  if (!request || typeof request.path !== 'string') return <p className="empty">{t('workspace:diffFailed')}</p>
  const path = request.repo === '.' ? request.path : `${request.repo}/${request.path}`
  return <section className="editor-area git-diff" aria-label={t('workspace:gitDiff')}>
    <div className="follow-diff-head">
      <p className="git-diff-path">{path} · {gitDiffLabel(request)}</p>
      <OpenFileButton path={path} onOpenFile={onOpenFile} />
      <DiffPreviewButton key={`${projectId}:${path}`} projectId={projectId} path={path} onOpenFile={onOpenFile} {...preview} />
    </div>
    {error ? <pre role="alert" className="git-panel-error">{error}</pre>
      : !result ? <p className="empty" role="status">{t('workspace:loadingDiff')}</p>
      : working && result.original === result.modified ? <p className="empty">{t('workspace:noWorktreeChanges')}</p>
      : <ComparisonEditor key={path} path={path} result={result} />}
  </section>
}

export function ComparisonEditor({ path, result: { original, modified }, follow }: { path: string; result: GitDiffResult; follow?: FollowDiff }) {
  const theme = useMonacoTheme()
  const codeFont = useCodeFont()
  const host = useRef<HTMLDivElement>(null)
  const instance = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const clear = useRef<(() => void) | undefined>(undefined)
  const jumped = useRef(false)
  const view = useRef<monaco.editor.IDiffEditorViewState | null>(null)
  const [error, setError] = useState('')
  const inline = !!follow

  useLayoutEffect(() => {
    const parent = host.current!
    const diff = diffEditors.acquire(() => {
      const container = document.createElement('div')
      parent.append(container)
      return monaco.editor.createDiffEditor(container, {
        automaticLayout: true, readOnly: true, originalEditable: false, renderSideBySide: !inline,
        minimap: { enabled: false }, fontSize: currentCodeFont().size, fontFamily: currentCodeFont().family, theme: monacoTheme(currentTheme())
      })
    })
    const container = diff.getContainerDomNode()
    if (container.parentElement !== parent) parent.append(container)
    diff.updateOptions({ renderSideBySide: !inline })
    diff.layout()
    instance.current = diff
    return () => {
      clear.current?.()
      instance.current = null
      container.remove()
      diffEditors.release(diff)
    }
  }, [inline])

  useLayoutEffect(() => { monaco.editor.setTheme(theme) }, [theme])
  useLayoutEffect(() => { instance.current?.updateOptions({ fontSize: codeFont.size, fontFamily: codeFont.family }) }, [codeFont])

  useLayoutEffect(() => {
    const diff = instance.current!
    let subscription: monaco.IDisposable | undefined
    let viewModel: monaco.editor.IDiffEditorViewModel | undefined
    let firstModel: monaco.editor.ITextModel | undefined
    let secondModel: monaco.editor.ITextModel | undefined
    const detach = () => {
      subscription?.dispose()
      if (diff.getModel()) {
        if (!inline) view.current = diff.saveViewState()
        diff.setModel(null)
      }
      // 텍스트 모델을 해제하기 전에 진행 중인 비교를 취소한다.
      viewModel?.dispose()
      firstModel?.dispose()
      secondModel?.dispose()
      clear.current = undefined
    }
    clear.current = detach
    try {
      setError('')
      const id = crypto.randomUUID()
      const language = undefined // 파일 경로(uri)로 Monaco가 언어를 정한다(글자 색)
      firstModel = monaco.editor.createModel(original, language, monaco.Uri.from({ scheme: 'hanul-diff', path: `/${id}/original/${path}` }))
      const modifiedModel = secondModel = monaco.editor.createModel(modified, language, monaco.Uri.from({ scheme: 'hanul-diff', path: `/${id}/modified/${path}` }))
      subscription = diff.onDidUpdateDiff(() => {
        const changes = diff.getLineChanges()
        if (!changes) return
        const first = changes[0]
        if (first && (inline || !jumped.current)) {
          jumped.current = true
          const lineNumber = firstChangedLine(first, modifiedModel.getLineCount())
          diff.getModifiedEditor().setPosition({ lineNumber, column: 1 })
          diff.getModifiedEditor().revealLineInCenter(lineNumber)
        }
        if (inline || first || jumped.current) subscription?.dispose()
        if (follow) {
          console.info('[따라보기] 인라인 비교 표시 완료', path, Math.round(performance.now() - follow.started), 'ms')
          follow.onPresented(true)
        }
      })
      viewModel = diff.createViewModel({ original: firstModel, modified: modifiedModel })
      diff.setModel(viewModel)
      if (!inline && view.current) diff.restoreViewState(view.current)
    } catch (e) {
      detach()
      setError(errText(e))
      if (follow) {
        console.info('[따라보기] 인라인 비교 표시 오류', path, errText(e))
        follow.onPresented(false)
      }
    }
    return () => { if (clear.current === detach) detach() }
  }, [path, original, modified, follow, inline])

  return <div className="editor-host">
    {error && <pre role="alert" className="git-panel-error">{error}</pre>}
    <div className="diff-editor-frame" ref={host} hidden={!!error} />
  </div>
}
