import { Trans } from 'react-i18next'
import { t } from '../../../shared/i18n'
// Claude 사용자 메시지의 되돌리기(VS Code 확장과 같음): 메시지 작업 메뉴 → 대화 분기 / 코드 되돌리기(미리 보기 창) / 둘 다
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMenuDismiss } from '../useMenuDismiss'
import type { Conversation, Message, RewindMode, RewindOutcome, RewindPreview } from '@shared/ipc-types'
import { api, errText } from '../api'
import { hideRewind, rewindActions, rewindReady, rewindSummary, setPrefill } from '../rewind'

export function RewindMenu({ disabled = false, conversationId, message, onOpen, onNew, onError }: {
  disabled?: boolean; conversationId: string; message: Message; onOpen?: (c: Conversation) => void; onNew?: () => void; onError: (text: string) => void
}) {
  const [menu, setMenu] = useState(false)
  const [dialog, setDialog] = useState<RewindMode | null>(null)
  const [busy, setBusy] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const [pos, setPos] = useState<{ right: number; top?: number; bottom?: number }>({ right: 8, top: 0 })
  // 다른 메뉴와 같게: 바깥 클릭·Esc·사용자 스크롤로 닫는다
  useMenuDismiss(menu, () => setMenu(false), '.rewind-button, .rewind-popup')
  // 메시지(content-visibility)·대화 스크롤 칸에 잘리지 않도록 body로 띄우고 fixed로 놓는다(컨텍스트 표시와 같은 방식)
  const toggle = () => {
    if (!menu && button.current) {
      const b = button.current.getBoundingClientRect()
      const right = Math.max(8, window.innerWidth - b.right)
      // 아래 공간이 모자라면 위로 연다
      setPos(window.innerHeight - b.bottom < 120 ? { right, bottom: window.innerHeight - b.top + 4 } : { right, top: b.bottom + 4 })
    }
    setMenu(v => !v)
  }
  const run = async (mode: RewindMode): Promise<boolean> => {
    setBusy(true); onError('')
    const started = performance.now()
    console.info(`[되돌리기] ${mode} 시작 ${message.id}`)
    try {
      const outcome: RewindOutcome = await api.invoke('chat.rewind', conversationId, message.id, mode)
      console.info(`[되돌리기] ${mode} 완료 ${Math.round(performance.now() - started)}ms`)
      if (outcome.unsupported) { hideRewind(outcome.unsupported); return true }
      if (mode === 'code') return true
      if (outcome.conversation) {
        if (outcome.prompt) setPrefill(outcome.conversation.id, outcome.prompt)
        onOpen?.(outcome.conversation)
      } else {
        if (outcome.prompt) setPrefill(null, outcome.prompt)
        onNew?.()
      }
      return true
    } catch (e) {
      console.warn(`[되돌리기] ${mode} 오류 ${Math.round(performance.now() - started)}ms`, errText(e))
      onError(errText(e)); return false
    } finally { setBusy(false) }
  }
  const pick = (mode: RewindMode) => {
    setMenu(false)
    // 대화 분기는 바로(VS Code와 같음), 코드 되돌리기는 미리 보기 창에서 확인한 뒤
    if (mode === 'conversation') void run(mode)
    else setDialog(mode)
  }
  return <div className="rewind-menu">
    <button ref={button} type="button" className="ghost small rewind-button" title={t('chat:messageActions')} aria-label={t('chat:messageActions')} aria-expanded={menu} disabled={busy || disabled} onClick={toggle}>↶</button>
    {menu && createPortal(<div className="rewind-popup" role="menu" style={pos}>
      {rewindActions().map(a => <button type="button" role="menuitem" disabled={busy || disabled} key={a.mode} onClick={() => pick(a.mode)}>{a.label}</button>)}
    </div>, document.body)}
    {dialog && <RewindDialog conversationId={conversationId} messageId={message.id} willFork={dialog === 'both'} busy={busy}
      onClose={() => setDialog(null)} onConfirm={() => { void run(dialog).then(ok => { if (ok) setDialog(null) }) }} />}
  </div>
}

function RewindDialog({ conversationId, messageId, willFork, busy, onClose, onConfirm }: {
  conversationId: string; messageId: string; willFork: boolean; busy: boolean; onClose: () => void; onConfirm: () => void
}) {
  const [preview, setPreview] = useState<RewindPreview | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    const started = performance.now()
    console.info('[되돌리기] 미리 보기 시작')
    void api.invoke('chat.rewindPreview', conversationId, messageId).then(p => {
      console.info(`[되돌리기] 미리 보기 완료 ${Math.round(performance.now() - started)}ms`)
      if (!alive) return
      if (!p.supported) { hideRewind('code'); onClose(); return }
      setPreview(p)
    }).catch(e => { console.warn('[되돌리기] 미리 보기 오류', errText(e)); if (alive) setError(errText(e)) })
    return () => { alive = false }
  }, [conversationId, messageId])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [busy, onClose])
  const loading = !preview && !error
  const result = preview?.supported ? preview : null
  const summary = result ? rewindSummary(result) : null
  return <div className="modal-backdrop">
    <div className="modal rewind-dialog" role="dialog" aria-modal="true" aria-label={willFork ? t('chat:forkRewindTitle') : t('chat:rewindCode')}>
      <h3>{willFork ? t('chat:forkRewindTitle') : t('chat:rewindCode')}</h3>
      {willFork && <p className="muted">{t('chat:forkNotice')}</p>}
      {loading && <p className="muted" role="status">{t('chat:checkingChanges')}</p>}
      {error && <p role="alert" className="error-text">{error}</p>}
      {result && !result.canRewind && result.error && <p role="alert" className="error-text">{result.error}</p>}
      {result?.canRewind && <>
        {summary ? <><p>{summary}</p><ul className="rewind-files">{result.filesChanged!.map(f => <li key={f}>{f}</li>)}</ul></>
          : <p><Trans ns="chat" i18nKey="noCodeChanges" components={{ strong: <strong /> }} /></p>}
        <p className="muted rewind-warning">⚠ {t('chat:rewindWarning')}</p>
      </>}
      <div className="modal-buttons">
        <button className="primary" disabled={busy || !rewindReady(preview, willFork)} onClick={onConfirm}>{willFork ? t('chat:continue') : t('chat:rewind')}</button>
        <button disabled={busy} onClick={onClose}>{t('common:cancel')}</button>
      </div>
    </div>
  </div>
}
