import { t } from '../../../shared/i18n'
import { useEffect, useState, type ReactNode } from 'react'
import { useDarkTheme } from '../theme'
import { renderMermaid } from './mermaid'
import './preview.css'

export function MermaidView({ source, code, onEnlarge }: { source: string; code?: ReactNode; onEnlarge?: () => void }) {
  const dark = useDarkTheme()
  const [showCode, setShowCode] = useState(false)
  const [result, setResult] = useState<{ source: string; dark: boolean; url?: string }>()

  useEffect(() => {
    let alive = true
    void renderMermaid(source, dark).then(url => {
      if (alive) setResult({ source, dark, url })
    }, () => { if (alive) setResult({ source, dark }) })
    return () => { alive = false }
  }, [source, dark])

  const current = result?.source === source && result.dark === dark ? result : undefined
  const original = code ?? <pre><code>{source}</code></pre>
  if (current && !current.url) return <div className="mermaid-view">
    <p role="alert">{t('workspace:mermaidFailed')}</p>{original}
  </div>
  return <div className="mermaid-view">
    {code && <div className="preview-code-actions">
      {onEnlarge && <button type="button" className="small" onClick={onEnlarge}>{t('workspace:enlarge')}</button>}
      <button type="button" className="small" aria-pressed={showCode} onClick={() => setShowCode(value => !value)}>
        {showCode ? t('workspace:viewDiagram') : t('workspace:viewCode')}
      </button>
    </div>}
    {showCode || !current?.url ? original : <img className="mermaid-diagram" alt={t('workspace:mermaidDiagram')} src={current.url} />}
  </div>
}
