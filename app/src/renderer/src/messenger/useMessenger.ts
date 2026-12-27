// 메신저 방 목록·알림·설정 읽기(바뀜 알림이 오면 다시 읽는다)
import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import type { Conversation } from '@shared/ipc-types'
import type { MessengerRoom, MessengerSettings } from '@shared/messenger'
import { api, errText } from '../api'

function useMessengerRead<T>(name: string, section: string, key: string | null, read: (key: string) => Promise<T>, onError: (m: string) => void): T | null {
  const [value, setValue] = useState<{ key: string; data: T } | null>(null)
  useEffect(() => {
    if (!key) { setValue(null); return }
    let alive = true
    const load = () => {
      const started = performance.now()
      console.info(`[메신저] ${name} 읽기 시작`)
      read(key).then(v => {
        if (alive) setValue({ key, data: v })
        console.info(`[메신저] ${name} 읽기 완료 ${Math.round(performance.now() - started)}ms`)
      }).catch(e => {
        console.warn(`[메신저] ${name} 읽기 오류 ${Math.round(performance.now() - started)}ms`, errText(e))
        if (alive) onError(t('messenger:readFailed', { section, error: errText(e) }))
      })
    }
    load()
    const off = api.onMessengerChanged(load)
    return () => { alive = false; off() }
  }, [key])
  return value?.key === key ? value.data : null
}

export const useMessengerRooms = (projectId: string | null, onError: (m: string) => void): MessengerRoom[] | null =>
  useMessengerRead('방 목록', t('messenger:rooms'), projectId, id => api.invoke('messenger.rooms', id), onError)

/** 방 자체는 먼저 보이고 공식 세션 정보는 계정별로 합친다. 실패한 계정의 방은 미확인 상태로 남긴다. */
export function useMessengerConversations(projectId: string | null, rooms: MessengerRoom[] | null, onError: (m: string) => void) {
  const idsKey = JSON.stringify([...new Set(rooms?.flatMap(room => room.conversationId ? [room.conversationId] : []) ?? [])].sort())
  const [state, setState] = useState<{ key: string; items: Conversation[]; complete: boolean }>({ key: '', items: [], complete: false })
  const key = `${projectId}:${idsKey}`
  const current = state.key === key ? state : { key, items: [], complete: false }
  useEffect(() => {
    if (!projectId || !rooms) return
    const ids: string[] = JSON.parse(idsKey)
    let alive = true, pending = false, again = false
    const readingAccounts = new Set<string>()
    const read = async () => {
      if (pending) { again = true; return }
      pending = true
      const started = performance.now()
      setState(previous => previous.key === key ? previous : { key, items: [], complete: false })
      try {
        const accounts = ids.length ? await api.invoke('messenger.accounts') : []
        if (alive) setState(previous => ({ ...previous, items: previous.items.filter(item => item.leadAccountId && accounts.includes(item.leadAccountId)) }))
        const results = await Promise.allSettled(accounts.map(async accountId => {
          readingAccounts.add(accountId)
          try {
            const list = await api.invoke('messenger.conversations', projectId, accountId, ids)
            if (alive) setState(previous => ({ key, complete: previous.key === key && previous.complete, items: [...(previous.key === key ? previous.items.filter(c => c.leadAccountId !== accountId) : []), ...list] }))
            console.info(`[메신저] 공식 세션 확인 계정=${accountId} ${list.length}개 ${Math.round(performance.now() - started)}ms`)
          } finally { readingAccounts.delete(accountId) }
        }))
        if (alive) {
          const failed = results.find(result => result.status === 'rejected')
          if (failed?.status === 'rejected') onError(t('messenger:checkFailed', { error: errText(failed.reason) }))
          setState(previous => ({ ...previous, complete: previous.complete || !failed }))
        }
        console.info(`[메신저] 공식 세션 확인 완료 ${Math.round(performance.now() - started)}ms`)
      } catch (e) { if (alive) onError(errText(e)) }
      finally { pending = false; if (alive && again) { again = false; void read() } }
    }
    const off = api.onChatEvent(({ event, conversationId }) => {
      if (event.t === 'refresh' && event.accountId && readingAccounts.has(event.accountId)) return
      if (conversationId && !ids.includes(conversationId) && event.t !== 'accountsChanged' && event.t !== 'rekeyed') return
      if (event.t === 'refresh' || event.t === 'idle' || event.t === 'rekeyed' || event.t === 'accountsChanged' || event.t === 'titleChanged') void read()
    })
    const refresh = () => void read()
    window.addEventListener('focus', refresh)
    void read()
    return () => { alive = false; off(); window.removeEventListener('focus', refresh) }
  }, [projectId, idsKey, !!rooms, onError])
  const setItems = (update: (items: Conversation[]) => Conversation[]) => setState(previous => ({ ...previous, items: update(previous.items) }))
  return { ...current, setItems }
}
export const useMessengerAlerts = (roomId: string | null, onError: (m: string) => void) =>
  useMessengerRead('일정 알림', t('common:scheduleAlert'), roomId, id => api.invoke('messenger.alerts', id), onError)
export const useMessengerSettings = (onError: (m: string) => void): MessengerSettings | null =>
  useMessengerRead('설정', t('common:settings'), 'settings', () => api.invoke('messenger.settings'), onError)
