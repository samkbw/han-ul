// AI가 웹 페이지에 입력하는 동안 표시하고, 입력이 끝나면 원래 포커스로 돌아간다.
import { t } from '../../../shared/i18n'
import { useEffect, useState, type RefObject } from 'react'
import type { WebviewTag } from 'electron'
import { api } from '../api'

export function AiUseBar({ view }: { view: RefObject<WebviewTag | null> }) {
  const [conversation, setConversation] = useState<string>()
  useEffect(() => {
    let typing: HTMLElement | undefined
    const restore = () => {
      const back = typing
      typing = undefined
      const active = document.activeElement
      if (back?.isConnected && (active === view.current || active === document.body)) back.focus({ preventScroll: true })
    }
    const off = api.onBrowser(e => {
      if (e.type !== 'aiUse') return
      const webview = view.current
      let id: number | undefined
      try { id = webview?.getWebContentsId() } catch { /* 아직 안 붙음 */ }
      if (!webview || id !== e.contentsId) return
      if (e.phase !== 'start') {
        setConversation(undefined)
        if (e.phase === 'finish') restore()
        return
      }
      setConversation(e.conversationId)
      // 조작하는 동안 포커스가 이 탭으로 오므로, 사용자가 치던 칸을 기억해 둔다
      const { activeElement } = document
      if (activeElement instanceof HTMLElement && activeElement !== webview && activeElement !== document.body) typing = activeElement
    })
    return () => { off(); restore() }
  }, [view])
  if (!conversation) return null
  const stop = () => {
    void api.invoke('browser.stopAi', conversation).catch(error => console.error('[브라우저] AI 멈춤 오류', error))
  }
  return <div className="browser-ai" role="status">
    <span>{t('workspace:aiUsingTab')}</span>
    <button type="button" className="small" onMouseDown={event => event.preventDefault()} onClick={stop}>{t('workspace:stop')}</button>
  </div>
}
