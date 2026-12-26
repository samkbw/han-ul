import { useEffect, useState } from 'react'
import type { Conversation } from '@shared/ipc-types'
import { api } from './api'
import type { MiniConversationState } from './miniConversation'

export function useMiniConversation() {
  const [state, setState] = useState<MiniConversationState>('idle')
  const [previous, setPrevious] = useState<Conversation | null>(null)
  useEffect(() => api.onChatEvent(({ event }) => {
    if (event.t !== 'rekeyed') return
    setPrevious(c => c?.id === event.from ? { ...c, id: event.to, provider: event.provider, leadAccountId: event.accountId } : c)
  }), [])

  function open() { setState('open'); setPrevious(null) }
  function reset() { setState('idle'); setPrevious(null) }
  function forget(id: string) { setPrevious(c => c?.id === id ? null : c) }
  function fold(conversation: Conversation, newDraft: () => void) {
    const started = performance.now()
    console.info('[미니] 답 창 접기 시작')
    setPrevious(conversation)
    setState('folded')
    newDraft()
    console.info(`[미니] 새 대화 입력 준비 완료 ${Math.round(performance.now() - started)}ms`)
  }

  return { state, previous, open, reset, fold, forget }
}
