import { t } from '../../../shared/i18n'
// 선택한 프로젝트의 대화 목록 (일반 모드 왼쪽)
import { useState } from 'react'
import { listedSessionKey, sameListedSession, useConversations } from './SessionPicker'
import type { Conversation } from '@shared/ipc-types'
import { useLeadTransitions } from '../leadTransitions'
import { ConversationRow } from './ConversationRow'
import { NewConversationDialog } from './NewConversationDialog'
import { SidebarIcon } from './SidebarIcon'

interface Props {
  projectId: string
  selectedId: string | null
  selectedAccountId?: string | null
  waitingPermissions: ReadonlySet<string>
  onSelect: (c: Conversation | null) => void
  onOpenTab: (c: Conversation) => void
  onComplete: (c: Conversation) => void
  onError: (msg: string) => void
}

export function ConversationList({ projectId, selectedId, selectedAccountId, waitingPermissions, onSelect, onOpenTab, onComplete, onError }: Props) {
  const transitions = useLeadTransitions()
  const [items, setItems] = useConversations(projectId, true, onError, true)
  const [choosing, setChoosing] = useState(false)

  return (
    <div className="section">
      <div className="advanced-side-head">
        <h2>{t('chat:conversations')}</h2>
        <button className="side-add" onClick={() => setChoosing(true)}><SidebarIcon name="add" />{t('ai:newChat')}</button>
      </div>
      {items === null && <div className="skeleton-lines"><span /><span /><span /></div>}
      {items?.length === 0 && <div className="tree-info">{t('chat:noConversations')}</div>}
      {items?.map(c => <ConversationRow key={listedSessionKey(c)} item={c}
        selected={c.id === selectedId && (selectedAccountId === undefined || c.leadAccountId === selectedAccountId)} onSelect={() => onSelect(c)} onError={onError}
        transitioning={transitions.has(c.id)}
        waitingPermission={waitingPermissions.has(c.id)}
        sessions={{ onOpenTab: () => onOpenTab(c), onComplete: () => onComplete(c) }}
        onUpdated={next => setItems(xs => xs?.map(x => sameListedSession(x, c) ? next : x) ?? [])} />)}
      {choosing && <NewConversationDialog projectId={projectId} onError={onError} onClose={() => setChoosing(false)}
        onCreated={c => { setItems(xs => [c, ...(xs ?? [])]); onSelect(c) }} />}
    </div>
  )
}
