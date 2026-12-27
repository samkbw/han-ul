import { t } from '../../../shared/i18n'
import { formatDate } from '../../../shared/i18n/format'
// 대화 목록 = 공식 세션 목록(프로젝트·계정별) 하나. 왼쪽 목록·☰ 목록·/resume 창이 모두 이것을 쓴다.
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { Conversation } from '@shared/ipc-types'
import { api, errText } from '../api'
import { providerLabel } from '../team'
import { useBackdropDismiss } from '../useBackdropDismiss'

/** 프로젝트마다 하나뿐인 대화 목록(왼쪽 목록·메신저·/resume·대화창 머리줄 제목이 같은 값을 본다) */
const lists = new Map<string, { items: Conversation[] | null; listeners: Set<() => void> }>()
function listOf(projectId: string) {
  let list = lists.get(projectId)
  if (!list) { list = { items: null, listeners: new Set() }; lists.set(projectId, list) }
  return list
}
function publish(projectId: string, update: Conversation[] | null | ((items: Conversation[] | null) => Conversation[] | null)) {
  const list = listOf(projectId)
  list.items = typeof update === 'function' ? update(list.items) : update
  for (const listener of list.listeners) listener()
}
export function updateListedTitle(projectId: string, id: string, accountId: string, title: string): void {
  const items = lists.get(projectId)?.items
  if (!items?.some(item => item.id === id && item.leadAccountId === accountId && item.title !== title)) return
  publish(projectId, items.map(item => item.id === id && item.leadAccountId === accountId ? { ...item, title } : item))
}
function useList(projectId: string | null): Conversation[] | null {
  const subscribe = useCallback((listener: () => void) => {
    if (!projectId) return () => undefined
    const { listeners } = listOf(projectId)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [projectId])
  return useSyncExternalStore(subscribe, () => projectId ? listOf(projectId).items : null)
}

/** 대화창 머리줄 제목: 목록과 같은 곳에서 읽는다(목록에 아직 없으면 undefined) */
export function useListedConversation(projectId: string | undefined, id: string | undefined, accountId?: string | null): Conversation | undefined {
  return useList(projectId ?? null)?.find(c => c.id === id && (accountId === undefined || c.leadAccountId === accountId))
}

export function useListedTitle(projectId: string | undefined, id: string | undefined, accountId?: string | null): string | undefined {
  return useListedConversation(projectId, id, accountId)?.title
}

/** 공식 목록을 읽고, 목록이 바뀌는 때(턴 끝·목록 변경 알림·대화 번호 바뀜·창 다시 보기)마다 다시 읽는다 */
export function useConversations(projectId: string | null, active: boolean, onError: (message: string) => void, includeArchived = false) {
  const items = useList(projectId)
  const filtered = useMemo(() => includeArchived ? items : items?.filter(c => !c.archived) ?? null, [items, includeArchived])
  const setItems = useCallback((update: Conversation[] | null | ((items: Conversation[] | null) => Conversation[] | null)) => {
    if (!projectId) return
    publish(projectId, previous => {
      if (includeArchived) return typeof update === 'function' ? update(previous) : update
      const next = typeof update === 'function' ? update(previous?.filter(c => !c.archived) ?? null) : update
      const archived = previous?.filter(c => c.archived && !next?.some(item => sameListedSession(item, c))) ?? []
      return archived.length ? [...next ?? [], ...archived] : next
    })
  }, [projectId, includeArchived])
  useEffect(() => {
    if (!projectId || !active) return
    let alive = true
    let pending = false
    let again = false
    const read = async () => {
      if (pending) { again = true; return }
      pending = true
      const started = performance.now()
      console.info('[대화 목록] 읽기 시작')
      try {
        const list = includeArchived ? await api.invoke('conversations.list', projectId, true) : await api.invoke('conversations.list', projectId)
        if (alive) setItems(list)
        console.info(`[대화 목록] 읽기 완료 ${list.length}개 ${Math.round(performance.now() - started)}ms`)
      } catch (e) {
        console.warn(`[대화 목록] 읽기 오류 ${Math.round(performance.now() - started)}ms`, errText(e))
        if (alive) { publish(projectId, xs => xs ?? []); onError(t('chat:listFailed', { error: errText(e) })) }
      } finally {
        pending = false
        if (again && alive) { again = false; void read() }
      }
    }
    const refresh = () => { void read() }
    const off = api.onChatEvent(({ event }) => { if (event.t === 'refresh' || event.t === 'idle' || event.t === 'rekeyed') refresh() })
    window.addEventListener('focus', refresh)
    refresh()
    return () => { alive = false; off(); window.removeEventListener('focus', refresh) }
  }, [projectId, active, onError, includeArchived, setItems])
  return [filtered, setItems] as const
}

export const sameListedSession = (a: Conversation, b: Conversation) => a.id === b.id && a.leadAccountId === b.leadAccountId
export const listedSessionKey = (c: Conversation) => JSON.stringify([c.leadAccountId, c.id])

/** /resume: 같은 대화 목록에서 하나를 골라 이어 연다 */
export function SessionPicker({ projectId, onSelect, onClose, onError }: {
  projectId: string; onSelect: (conversation: Conversation) => void; onClose: () => void; onError: (message: string) => void
}) {
  const [items] = useConversations(projectId, true, onError)
  // 목록 창: 바깥 누르기·Esc로 바로 닫는다
  const dismiss = useBackdropDismiss(onClose, { confirmTyped: false })
  return <div className="modal-backdrop" onMouseDown={e => { e.stopPropagation(); dismiss.backdrop.onMouseDown(e) }} onClick={dismiss.backdrop.onClick} onKeyDown={dismiss.backdrop.onKeyDown}>
    <div className="modal" role="dialog" aria-modal="true" aria-label={t('chat:resumeConversation')}>
      <div className="panel-head"><h2>{t('chat:resumeConversation')}</h2><button aria-label={t('common:close')} autoFocus onClick={onClose}>×</button></div>
      <div style={{ maxHeight: '60vh', overflowY: 'auto' }}>
        {items === null && <p className="muted">{t('chat:loading')}</p>}
        {items?.length === 0 && <p className="muted">{t('chat:noPastConversations')}</p>}
        {items?.map(c => <button className="session-picker-row" key={listedSessionKey(c)} onClick={() => { onClose(); onSelect(c) }}>
          <span>{c.title}</span><time>{c.provider ? `${providerLabel(c.provider)} · ` : ''}{formatDate(c.updatedAt, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })}</time></button>)}
      </div>
    </div>
  </div>
}
