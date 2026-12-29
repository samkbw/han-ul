// 메신저(미니 모드) 목록 화면: 위 탭 [대화][애드온][일정], 메신저 방 목록(진행 중·완료), 방 머리줄(2026-12-13 결정).
import { t } from '../../../shared/i18n'
import { formatNumber } from '../../../shared/i18n/format'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Conversation, Provider } from '@shared/ipc-types'
import { roomOpenTarget, type MessengerRoom } from '@shared/messenger'
import { api, errText } from '../api'
import { useRoomWindows } from './useRoomWindows'
import { ConversationRow, useConversationRowMenu } from '../components/ConversationRow'
import { SidebarIcon } from '../components/SidebarIcon'
import { useSchedulePanel } from '../schedule/useSchedulePanel'
import { ScheduleTools } from '../schedule/MiniSchedule'
import { useMessengerConversations, useMessengerRooms } from './useMessenger'
import { openRoomWindow, roomCompletionAction } from './roomActions'
import { RoomRowContent, type RoomRowDetails } from './RoomRowContent'
import './messenger.css'

export type MessengerTab = 'chat' | 'addons' | 'schedule'
export type MessengerView = 'list' | 'chat'

const recent = (a: MessengerRoom, b: MessengerRoom) => b.lastActiveAt - a.lastActiveAt

export function MessengerList({ tab, onTab, projectId, currentRoom, onOpen, onNew, onSend, onDeleted, onError, tools }: {
  tab: MessengerTab; onTab: (tab: MessengerTab) => void; projectId: string | null; currentRoom: string | null
  onOpen: (room: MessengerRoom, conversation: Conversation | null) => void; onNew: () => void; onSend: (text: string) => void; onDeleted: (id: string) => void; onError: (m: string) => void
  tools: { onSuggest: (m: string) => void; onAddonInput: (m: string, make?: boolean) => void; provider?: Provider; accountId?: string }
}) {
  const rooms = useMessengerRooms(tab === 'chat' ? projectId : null, onError)
  const { items, complete, setItems } = useMessengerConversations(tab === 'chat' ? projectId : null, rooms, onError)
  const [opening, setOpening] = useState<string | null>(null)
  const openRequest = useRef(0)
  const started = useRef(performance.now())
  useEffect(() => () => { openRequest.current++ }, [projectId, tab])
  useEffect(() => {
    if (rooms !== null) console.info(`[화면] 메신저 방 목록 표시 ${rooms.length}개 ${Math.round(performance.now() - started.current)}ms`)
  }, [rooms])
  const [doneOpen, setDoneOpen] = useState(false)
  const [text, setText] = useState('')
  const send = () => { const message = text.trim(); if (!message || !projectId) return; openRequest.current++; console.info('[메신저] 목록 입력창에서 새 대화 보내기'); setText(''); onSend(message) }
  const { data: schedule } = useSchedulePanel()
  const pick = (next: MessengerTab) => { openRequest.current++; setOpening(null); console.info(`[메신저] ${next} 탭`); onTab(next) }
  const inWindows = useRoomWindows()
  // 따로 창으로 열린 방은 그 창을 앞으로, 아니면 이 창에서 연다
  const openRoom = (room: MessengerRoom, conversation: Conversation | null) => {
    const request = ++openRequest.current
    setOpening(null)
    if (roomOpenTarget(room.id, inWindows) === 'here') {
      if (!room.conversationId) { onOpen(room, conversation); return }
      setOpening(room.id)
      const started = performance.now()
      void api.invoke('messenger.room', room.id).then(({ room: target, conversation: found }) => {
        if (request !== openRequest.current) return
        if (!found && target.kind === 'chat') throw new Error(t('messenger:chatMissing'))
        onOpen(target, found)
        console.info(`[메신저] 방 공식 확인 완료 ${Math.round(performance.now() - started)}ms`)
      }).catch(e => { if (request === openRequest.current) onError(errText(e)) }).finally(() => { if (request === openRequest.current) setOpening(null) })
      return
    }
    console.info(`[메신저] 방 창 앞으로 room=${room.id}`)
    void openRoomWindow(room.id).catch(e => onError(errText(e)))
  }
  const windowMark = (room: MessengerRoom) => inWindows.includes(room.id) ? { 'data-in-window': '', title: t('messenger:openElsewhere') } : {}
  const conversationOf = (room: MessengerRoom) => room.conversationId ? items?.find(c => c.id === room.conversationId) ?? null : null
  // 대화 방은 공식 목록에 있는 대화만(보관한 대화는 빠진다)
  const shown = rooms?.filter(room => {
    if (room.kind !== 'chat') return true
    const conversation = conversationOf(room)
    return conversation ? !conversation.archived : !complete
  }) ?? null
  const open = shown?.filter(room => room.completedAt === null).sort(recent) ?? null
  const done = shown?.filter(room => room.completedAt !== null).sort(recent) ?? []
  const row = (room: MessengerRoom) => {
    const conversation = conversationOf(room)
    const resolving = !!room.conversationId && opening === room.id
    const trailing = <>
      {resolving && <span role="status">{t('messenger:preparing')}</span>}
      {room.autoDone && <span className="badge messenger-auto" title={t('messenger:archivedHint')}>{t('messenger:autoTidy')}</span>}
      {room.supersededBy && <span className="badge messenger-auto">{t('messenger:refreshed')}</span>}
      {room.unread > 0 && <span className="badge messenger-unread" title={t('common:unread', { count: room.unread })}>{room.unread > 99 ? '99+' : formatNumber(room.unread)}</span>}
    </>
    const action = roomCompletionAction(room)
    const roomAction = { label: action.label, run: () => void action.run().catch(e => onError(errText(e))) }
    const onSelect = () => openRoom(room, conversation)
    const onNewWindow = () => {
      openRequest.current++
      setOpening(null)
      void openRoomWindow(room.id).catch(e => onError(errText(e)))
    }
    const selected = room.id === currentRoom
    const details = { lastActiveAt: room.lastActiveAt, preview: room.kind === 'chat'
      ? room.progress ?? room.preview : room.preview }
    return <div key={room.id} className="messenger-room-row" {...windowMark(room)}>
      {room.kind === 'chat' && conversation
        ? <ConversationRow item={conversation} selected={selected} onSelect={onSelect} onError={onError} roomAction={roomAction} onNewWindow={onNewWindow} leading={<SidebarIcon name="conversations" />} trailing={trailing} messenger={details}
          onUpdated={next => setItems(xs => xs.map(x => x.id === next.id ? next : x))}
          onDeleted={() => { setItems(xs => xs.filter(x => x.id !== conversation.id)); onDeleted(conversation.id) }} />
        : <RoomMenuRow kind={room.kind === 'chat' ? 'conversations' : room.kind} title={room.kind === 'chat' ? t('messenger:checking') : room.title ?? t('common:scheduleAlert')} details={details} selected={selected} onSelect={onSelect}
          roomAction={room.kind === 'chat' || room.supersededBy ? undefined : roomAction} onNewWindow={onNewWindow} trailing={trailing} />}
    </div>
  }
  return <div className="messenger">
    <div className="messenger-tabs" role="tablist">
      <button role="tab" aria-selected={tab === 'chat'} onClick={() => pick('chat')}>{t('common:chat')}</button>
      <button role="tab" aria-selected={tab === 'schedule'} onClick={() => pick('schedule')}><SidebarIcon name="schedule" />{t('common:schedule')}
        {!!schedule?.total && <span className="schedule-count" data-red={schedule.red}>{schedule.total}</span>}</button>
      <button role="tab" aria-selected={tab === 'addons'} onClick={() => pick('addons')}><SidebarIcon name="addons" />{t('common:addons')}</button>
    </div>
    <div className="messenger-page">
      <div className="messenger-body" role="tabpanel">
        {tab === 'chat' && <>
          <button className="messenger-new" disabled={!projectId} onClick={() => { openRequest.current++; onNew() }}>{t('messenger:newChat')}</button>
          {open === null && <div className="skeleton-lines"><span /><span /><span /></div>}
          {open?.length === 0 && <div className="tree-info">{t('messenger:noActive')}</div>}
          {open?.map(row)}
          {done.length > 0 && <>
            <button className="section-head messenger-done" aria-expanded={doneOpen} onClick={() => { console.info(`[메신저] 완료 칸 ${doneOpen ? '접기' : '펼치기'}`); setDoneOpen(o => !o) }}><span>{doneOpen ? '▾' : '▸'} {t('messenger:completedCount', { count: done.length })}</span></button>
            {doneOpen && done.map(row)}
          </>}
        </>}
        {tab !== 'chat' && <ScheduleTools sidebar mini panel={tab === 'addons' ? 'addons' : 'schedule'} {...tools} projectId={projectId} />}
      </div>
      {tab === 'chat' && <form className="messenger-input" onSubmit={e => { e.preventDefault(); send() }}>
        <textarea rows={2} value={text} placeholder={t('messenger:compose')} disabled={!projectId}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} />
        <button type="submit" className="primary" aria-label={t('messenger:send')} disabled={!projectId || !text.trim()}>↑</button>
      </form>}
    </div>
  </div>
}

function RoomMenuRow({ kind, title, details, selected, onSelect, roomAction, onNewWindow, trailing }: {
  kind: 'conversations' | 'schedule' | 'summary'; title: string; details: RoomRowDetails; selected: boolean; onSelect: () => void; roomAction?: { label: string; run: () => void }
  onNewWindow: () => void; trailing: ReactNode
}) {
  const { menu, open, close } = useConversationRowMenu(roomAction ? 2 : 1)
  return <>
    <div className={`project-row messenger-schedule-row ${selected ? 'active' : ''}`} onClick={onSelect} onContextMenu={open}>
      <RoomRowContent title={title} icon={<SidebarIcon name={kind} />} details={details} onSelect={onSelect} selected={selected} badges={trailing}
        menu={<button type="button" className="icon conversation-more" aria-label={t('common:menuFor', { name: title })} aria-haspopup="menu" aria-expanded={!!menu} title={t('messenger:roomMenu')} onClick={open}>⋯</button>} />
    </div>
    {menu && <div role="menu" className="tree-menu" style={{ left: menu.x, top: menu.y }}>
      {roomAction && <button role="menuitem" onClick={() => { close(); roomAction.run() }}>{roomAction.label}</button>}
      <button role="menuitem" onClick={() => { close(); onNewWindow() }}>{t('messenger:openWindow')}</button>
    </div>}
  </>
}

/** 방 안: ← 목록, 제목, 리드, 완료, 새 창으로 열기 */
export function MessengerRoomHead({ title, backDisabled, onBack, onComplete, onReopen, onNewWindow, lead }: { title: string; backDisabled?: boolean; onBack: () => void; onComplete?: () => void; onReopen?: () => void
  /** 이 방만 따로 작은 창으로(방 창 안에서는 없음) */ onNewWindow?: () => void; lead?: ReactNode }) {
  return <div className="messenger-room-head">
    <button className="icon-btn" title={t('messenger:list')} aria-label={t('messenger:back')} disabled={backDisabled} onClick={onBack}>←</button>
    <strong title={title}>{title}</strong>
    {lead}
    {(onReopen || onComplete) && <button type="button" className={onReopen ? 'primary small' : 'small'}
      title={onReopen ? t('messenger:reopenHint') : t('messenger:completeHint')}
      aria-label={onReopen ? t('messenger:reopenChat') : t('messenger:completeChat')} onClick={onReopen ?? onComplete}>{t('common:done')}</button>}
    {onNewWindow && <button type="button" className="icon-btn" aria-label={t('messenger:openWindow')} title={t('messenger:openWindow')} onClick={onNewWindow}>↗</button>}
  </div>
}
