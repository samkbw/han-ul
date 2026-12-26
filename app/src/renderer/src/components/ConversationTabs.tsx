import { useLayoutEffect, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { workActivityLabel, type Conversation } from '@shared/ipc-types'
import type { ChatTab } from '@shared/chatTabs'
import { useConversationRowMenu } from './ConversationRow'
import { useListedConversation } from './SessionPicker'
import { useLeadTransitions } from '../leadTransitions'
import './conversationTabs.css'

export type ConversationTab = ChatTab

export function ConversationTabActions({ conversation, onRename, onComplete, onClose, closeMenu, context }: {
  conversation: Conversation | null
  onRename: (conversation: Conversation) => void
  onComplete?: (conversation: Conversation) => void
  onClose: () => void
  closeMenu: () => void
  context?: boolean
}) {
  const role = context ? 'menuitem' : undefined
  return <>
    {conversation && <>
      <button type="button" role={role} className="ghost small" onClick={() => { closeMenu(); onRename(conversation) }}>이름 바꾸기</button>
      {onComplete && <button type="button" role={role} className="ghost small" onClick={() => { closeMenu(); onComplete(conversation) }}>{conversation.archived ? '다시 열기' : '완료 처리'}</button>}
    </>}
    <button type="button" role={role} className="ghost small" onClick={() => { closeMenu(); onClose() }}>탭 닫기</button>
  </>
}

export function ConversationTabs({ tabs, selectedTabId, waitingPermissions, onSelectTab, onNewTab, onCloseTab, onRename, onComplete }: {
  tabs: readonly ConversationTab[]
  selectedTabId: string
  waitingPermissions: ReadonlySet<string>
  onSelectTab: (id: string) => void
  onNewTab: () => void
  onCloseTab: (id: string) => void
  onRename: (conversation: Conversation) => void
  onComplete: (conversation: Conversation) => void
}) {
  const transitions = useLeadTransitions()
  const { menu, open, close } = useConversationRowMenu(3)
  const [menuTabId, setMenuTabId] = useState<string>()
  const menuTab = tabs.find(tab => tab.id === menuTabId)
  const current = menuTab?.conversation
  const listed = useListedConversation(current?.projectId, current?.id, current?.leadAccountId)
  const activeTab = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [selectedTabId])
  return <div className="conversation-tabs">
    <div className="worker-tabs conversation-tabs-strip" role="tablist" aria-label="대화 탭" onWheel={e => {
      if (!e.deltaX && !e.shiftKey) e.currentTarget.scrollLeft += e.deltaY
    }}>
      {tabs.map(tab => <ConversationTabButton key={tab.id} tab={tab} selected={tab.id === selectedTabId}
        transitioning={!!tab.conversation && transitions.has(tab.conversation.id)}
        waitingPermission={!!tab.conversation && waitingPermissions.has(tab.conversation.id)}
        tabRef={tab.id === selectedTabId ? activeTab : undefined} onSelect={() => onSelectTab(tab.id)}
        onClose={() => onCloseTab(tab.id)}
        onMenu={event => { setMenuTabId(tab.id); open(event) }} />)}
    </div>
    <button type="button" className="icon-btn conversation-tab-add" aria-label="새 대화 새 탭" title="새 대화 새 탭" onClick={onNewTab}>+</button>
    {menu && menuTab && createPortal(<div role="menu" className="tree-menu" style={{ left: menu.x, top: menu.y }}>
      <ConversationTabActions conversation={listed ?? current ?? null} onRename={onRename} onComplete={onComplete}
        onClose={() => onCloseTab(menuTab.id)} closeMenu={close} context />
    </div>, document.body)}
  </div>
}

function ConversationTabButton({ tab, selected, waitingPermission, transitioning, tabRef, onSelect, onClose, onMenu }: {
  tab: ConversationTab; selected: boolean; waitingPermission: boolean; transitioning: boolean
  tabRef?: Ref<HTMLDivElement>; onSelect: () => void; onClose: () => void; onMenu: (event: React.MouseEvent) => void
}) {
  const conversation = tab.conversation
  const listed = useListedConversation(conversation?.projectId, conversation?.id, conversation?.leadAccountId)
  const title = listed?.title ?? conversation?.title ?? '새 대화'
  const activity = workActivityLabel(tab.workActivity) ?? '리드 작업 중'
  return <div className="worker-tab" ref={tabRef} onContextMenu={onMenu}
    onMouseDown={event => { if (event.button === 1) event.preventDefault() }}
    onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onClose() } }}>
    <button type="button" role="tab" aria-selected={selected} title={title} onClick={onSelect}>
      <span className="worker-tab-title">{title}</span>
      {waitingPermission && <span className="conversation-permission-waiting">권한 기다림</span>}
      {transitioning && <span className="muted small">전환 중</span>}
      {tab.active && !transitioning && <span className="worker-tab-status" data-status="running" title={activity} aria-label={activity}>
        <span className="dots" aria-hidden="true"><i /><i /><i /></span>
      </span>}
      {tab.unread > 0 && <span className="conversation-tab-unread" aria-label={`읽지 않은 알림 ${tab.unread}개`}>{tab.unread}</span>}
    </button>
    <button type="button" className="workspace-tab-close" aria-label={`${title} 탭 닫기`} title="탭 닫기" onClick={onClose}><span className="close-mark">×</span></button>
  </div>
}
