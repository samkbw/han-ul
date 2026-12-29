import { t } from '../../../shared/i18n'
import { useEffect, useRef, useState } from 'react'
import { api, errText } from '../api'
import { BrowserTab } from '../workspace/BrowserTab'
import type { Tab } from '../workspace/types'
import { previewFileEvent, samePreviewPath, sameResourceFolder, type FilePreviewState } from './files'
import { MarkdownPreview } from './MarkdownPreview'
import { HtmlBlockPreview } from './HtmlBlockPreview'
import { MermaidView } from './MermaidView'
import { BrowserIcon } from '../workspace/browserIcons'

export function FilePreview({ tab, projectId, onFile }: { tab: Tab; projectId: string; onFile: (path: string) => void }) {
  const state = tab.state as FilePreviewState
  if ('source' in state) return <div className="code-preview-tab" data-preview-pane={tab.id}>
    {state.format === 'html' ? <HtmlBlockPreview source={state.source} /> : <MermaidView source={state.source} />}
  </div>
  return <WatchedFilePreview tab={tab} projectId={projectId} onFile={onFile} format={state.format} />
}

function WatchedFilePreview({ tab, projectId, onFile, format }: Parameters<typeof FilePreview>[0] & { format: Exclude<FilePreviewState, { source: string }>['format'] }) {
  const [revision, setRevision] = useState(0)
  const [retry, setRetry] = useState(0)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const resources = useRef(new Set<string>())
  const path = tab.key

  useEffect(() => {
    if (format !== 'web') return
    let alive = true, opened = ''
    const close = (address: string) => {
      void api.invoke('browser.closePreview', address).catch(e => console.error('[미리보기] 닫기 오류', e))
    }
    console.info('[미리보기] 파일 열기 시작', path)
    void api.invoke('browser.previewFile', projectId, path).then(address => {
      if (!alive) { close(address); return }
      opened = address
      setUrl(address)
      setError('')
    }).catch(e => {
      if (alive) { setError(errText(e)); console.error('[미리보기] 파일 열기 오류', path, e) }
    })
    return () => { alive = false; if (opened) close(opened) }
  }, [projectId, path, format, retry])

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const changed = new Set<string>()
    const refresh = async () => {
      const paths = [...changed]
      changed.clear()
      try {
        const direct = paths.some(file => samePreviewPath(file, path))
        const dependent = format === 'markdown'
          ? paths.some(file => [...resources.current].some(resource => samePreviewPath(file, resource)))
          : format === 'web' && !!url && await api.invoke('browser.previewAffected', url, paths)
        if (alive && (direct || dependent)) {
          console.info('[미리보기] 파일 변경 반영', path)
          if (format === 'web' && !url && error) setRetry(value => value + 1)
          else setRevision(value => value + 1)
        }
      } catch (e) { if (alive) console.error('[미리보기] 변경 확인 오류', path, e) }
    }
    const off = api.onFsChanged(event => {
      if (!previewFileEvent(projectId, path, event)) return
      if (format === 'markdown' && !sameResourceFolder(path, event.relPath)) return
      if (format === 'mermaid' && !samePreviewPath(path, event.relPath)) return
      changed.add(event.relPath)
      if (!timer) timer = setTimeout(() => { timer = undefined; void refresh() }, 250)
    })
    return () => { alive = false; clearTimeout(timer); off() }
  }, [projectId, path, format, url, error])

  const openOutside = (what: 'app' | 'web') => {
    console.info('[미리보기] 외부 열기 시작', what, path)
    void (what === 'app' ? api.invoke('fs.openExternal', projectId, path) : api.invoke('links.openWeb', url))
      .then(() => console.info('[미리보기] 외부 열기 완료', what, path))
      .catch(e => { console.error('[미리보기] 외부 열기 오류', what, path, e); window.alert(errText(e)) })
  }
  const head = <div className="preview-head">
    <button type="button" className="icon-btn" aria-label={t('workspace:openInDefaultApp')} title={t('workspace:openInDefaultApp')} onClick={() => openOutside('app')}><BrowserIcon name="openFile" /></button>
    {format === 'web' && url && <button type="button" className="icon-btn" aria-label={t('workspace:openInExternalBrowser')} title={t('workspace:openInExternalBrowser')} onClick={() => openOutside('web')}><BrowserIcon name="external" /></button>}
  </div>
  if (format !== 'web') return <div className="preview-with-head" data-preview-pane={tab.id}>{head}<MarkdownPreview format={format} projectId={projectId} path={path} revision={revision} resources={resources} onFile={onFile} /></div>
  if (error) return <div className="preview-with-head">{head}<div className="notice" role="alert">{error}</div></div>
  return <div className="preview-with-head">{head}{url ? <BrowserTab key={url} tab={{ ...tab, state: { url } }} local={{ revision }} />
    : <div className="notice" role="status">{t('workspace:openingPreview')}</div>}</div>
}
