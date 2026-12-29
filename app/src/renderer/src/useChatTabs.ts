import { t } from '../../shared/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatEvent } from '@shared/ipc-types'
import type { ChatTabAction, ChatTabsState } from '@shared/chatTabs'
import { api, errText } from './api'

export function useChatTabs(onError: (message: string) => void) {
  const [state, setState] = useState<ChatTabsState | null>(null)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const scope = useRef<{ projectId: string } | null>(null)
  const receive = useCallback((incoming: ChatTabsState) => {
    if (incoming.projectId !== scope.current?.projectId) return
    setState(current => !current || incoming.revision > current.revision ? incoming : current)
  }, [])
  useEffect(() => api.onChatTabs(receive), [receive])

  const restore = useCallback(async (projectId: string | null, useLast: boolean) => {
    setRestoreError(null)
    if (!projectId) { scope.current = null; setState(null); return }
    const target = { projectId }
    if (scope.current?.projectId !== projectId) setState(null)
    scope.current = target
    try {
      const restored = await api.invoke('chatTabs.restore', projectId, useLast)
      if (restored && scope.current === target) receive(restored)
    } catch (error) {
      console.error('[대화 탭] 복원 오류', error)
      if (scope.current === target) setRestoreError(t('chat:restoreTabsFailed'))
    }
  }, [receive])

  const change = useCallback(async (action: ChatTabAction, projectId = scope.current?.projectId): Promise<boolean> => {
    const target = scope.current
    if (!target || target.projectId !== projectId) return false
    try {
      const changed = await api.invoke('chatTabs.change', projectId, action)
      if (changed && scope.current === target) { receive(changed); return true }
    } catch (error) {
      if (scope.current === target) onError(errText(error))
    }
    return false
  }, [receive, onError])

  const rekey = useCallback(({ from, to, accountId, provider }: Extract<ChatEvent['event'], { t: 'rekeyed' }>) => {
    setState(current => {
      if (!current?.tabs.some(tab => tab.conversation?.id === from)) return current
      return { ...current, tabs: current.tabs.map(tab => tab.conversation?.id === from
        ? { ...tab, conversation: { ...tab.conversation, id: to, leadAccountId: accountId, provider } } : tab) }
    })
  }, [])

  return { state, restore, change, rekey, restoreError }
}
