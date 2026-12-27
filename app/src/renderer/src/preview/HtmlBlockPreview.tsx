import { t } from '../../../shared/i18n'
import { createContext, useEffect, useState } from 'react'
import { api, errText } from '../api'
import type { CodePreview } from './files'
import './preview.css'

export const OpenCodePreview = createContext<((preview: CodePreview) => void) | null | false | undefined>(undefined)

export function HtmlBlockPreview({ source }: { source: string }) {
  const [result, setResult] = useState<{ source: string; url?: string; error?: string }>()
  useEffect(() => {
    let active = true
    let opened: string | undefined
    const close = (url: string) => { void api.invoke('browser.closePreview', url).catch(e => console.error('[Preview] HTML 코드 닫기 오류', e)) }
    void api.invoke('browser.previewHtml', source).then(url => {
      if (!active) { close(url); return }
      opened = url
      setResult({ source, url })
    }).catch(e => { if (active) setResult({ source, error: errText(e) }) })
    return () => { active = false; if (opened) close(opened) }
  }, [source])

  if (result?.source === source && result.error) return <div className="notice" role="alert">{result.error}</div>
  if (result?.source !== source || !result.url) return <div className="notice" role="status">{t('workspace:openingPreview')}</div>
  return <iframe className="html-block-frame" title="HTML Preview" sandbox="allow-scripts" src={result.url} />
}
