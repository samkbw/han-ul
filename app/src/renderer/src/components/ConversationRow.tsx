import { t } from '../../../shared/i18n'
import { formatDate } from '../../../shared/i18n/format'
import { useState, type ReactNode } from 'react'
import type { Conversation } from '@shared/ipc-types'
import { api, errText } from '../api'
import { useMenuDismiss } from '../useMenuDismiss'
import { providerLabel } from '../team'
import { RoomRowContent, type RoomRowDetails } from '../messenger/RoomRowContent'
import { useBackdropDismiss } from '../useBackdropDismiss'

export function useConversationRowMenu(items: number) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const close = () => setMenu(null)
  useMenuDismiss(!!menu, close)
  const open = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX || rect.left
    const y = e.clientY || rect.bottom
    setMenu({ x: Math.max(0, Math.min(x, window.innerWidth - 170)), y: Math.max(0, Math.min(y, window.innerHeight - items * 30 - 12)) })
  }
  return { menu, open, close }
}

export function ConversationRow({ item, selected, onSelect, onUpdated, onDeleted, onError, roomAction, onNewWindow, leading, trailing, sessions, waitingPermission, transitioning, messenger }: {
  item: Conversation; selected: boolean; onSelect: () => void; onUpdated: (c: Conversation) => void; onDeleted?: () => void; onError: (text: string) => void
  roomAction?: { label: string; run: () => void }
  onNewWindow?: () => void
  leading?: ReactNode
  trailing?: ReactNode
  sessions?: { onOpenTab: () => void; onComplete: () => void }
  waitingPermission?: boolean
  transitioning?: boolean
  messenger?: RoomRowDetails
}) {
  const { menu, open, close } = useConversationRowMenu((sessions ? 4 : roomAction ? 3 : 2) + (onNewWindow ? 1 : 0))
  const [renaming, setRenaming] = useState(false)
  const remove = async () => {
    close()
    try { if (await api.invoke('conversations.delete', item.id)) onDeleted?.() } catch (e) { onError(errText(e)) }
  }
  const more = <button type="button" className="icon conversation-more" aria-label={t('common:menuFor', { name: item.title })} aria-haspopup="menu" aria-expanded={!!menu} title={t('chat:conversationMenu')} onClick={open}>⋯</button>
  return <>
    <div className={`project-row conversation-row ${selected ? 'active' : ''}`} onClick={onSelect} onContextMenu={open} title={messenger ? undefined : formatDate(item.updatedAt, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })}>
      {messenger ? <RoomRowContent title={item.title} icon={leading} details={messenger} menu={more} badges={trailing} onSelect={onSelect} selected={selected} /> : <>
      {leading}
      <span className="project-name" title={leading ? item.title : undefined}>{item.title}</span>
      {waitingPermission && <span className="conversation-permission-waiting">{t('chat:waitingPermission')}</span>}
      {sessions && item.archived && <span className="muted small">{t('common:done')}</span>}
      {transitioning && <span className="muted small">{t('chat:switching')}</span>}
      {item.provider && <span className="conversation-lead provider-mark" data-provider={item.provider}>{providerLabel(item.provider)}</span>}
      {more}
      {trailing}
      </>}
    </div>
    {menu && <div role="menu" className="tree-menu" style={{ left: menu.x, top: menu.y }}>
      {sessions && <>
        <button role="menuitem" onClick={() => { close(); onSelect() }}>{t('chat:open')}</button>
        <button role="menuitem" onClick={() => { close(); sessions.onOpenTab() }}>{t('chat:openInTab')}</button>
      </>}
      <button role="menuitem" onClick={() => { close(); setRenaming(true) }}>{t('chat:rename')}</button>
      {roomAction && <button role="menuitem" onClick={() => { close(); roomAction.run() }}>{roomAction.label}</button>}
      {onNewWindow && <button role="menuitem" onClick={() => { close(); onNewWindow() }}>{t('chat:openInWindow')}</button>}
      {sessions ? <button role="menuitem" onClick={() => { close(); sessions.onComplete() }}>{item.archived ? t('chat:reopen') : t('chat:markDone')}</button>
        : <button role="menuitem" onClick={() => void remove()}>{t('chat:remove')}</button>}
    </div>}
    {renaming && <ConversationRenameDialog item={item} onRenamed={title => onUpdated({ ...item, title })} onClose={() => setRenaming(false)} onError={onError} />}
  </>
}

export function ConversationRenameDialog({ item, onRenamed, onClose, onError }: {
  item: Conversation; onRenamed?: (title: string) => void; onClose: () => void; onError: (text: string) => void
}) {
  const [title, setTitle] = useState(item.title)
  const [busy, setBusy] = useState(false)
  const dismiss = useBackdropDismiss(onClose, { disabled: busy })
  const rename = async () => {
    const next = title.trim()
    if (!next || busy) return
    const started = performance.now()
    setBusy(true)
    console.info(`[대화] 이름 바꾸기 시작 id=${item.id}`)
    try {
      await api.invoke('conversations.rename', item.id, next)
      console.info(`[대화] 이름 바꾸기 완료 id=${item.id} ${Math.round(performance.now() - started)}ms`)
      onRenamed?.(next)
      onClose()
    } catch (e) {
      console.warn(`[대화] 이름 바꾸기 오류 id=${item.id} ${Math.round(performance.now() - started)}ms`, errText(e))
      onError(errText(e))
    } finally { setBusy(false) }
  }
  return <div className="modal-backdrop" {...dismiss.backdrop}><form className="modal" role="dialog" aria-label={t('chat:renameConversation')} onSubmit={e => { e.preventDefault(); void rename() }}>
    <h3>{t('chat:rename')}</h3><input aria-label={t('chat:conversationName')} autoFocus readOnly={busy} value={title} onChange={e => setTitle(e.target.value)} />
    <div className="modal-actions"><button type="button" disabled={busy} onClick={onClose}>{t('common:cancel')}</button><button disabled={busy || !title.trim()} type="submit">{t('chat:confirm')}</button></div>
  </form></div>
}
