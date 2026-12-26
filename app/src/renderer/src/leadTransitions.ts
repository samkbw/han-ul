import { useSyncExternalStore } from 'react'
import type { ChatEvent, LeadTransition } from '@shared/ipc-types'
import { api } from './api'

let transitions: ReadonlyMap<string, LeadTransition> = new Map()
const listeners = new Set<() => void>()
let subscribed = false

function apply(message: ChatEvent) {
  const { conversationId, event } = message
  if (event.t !== 'leadTransition') return
  const next = new Map(transitions)
  if (event.phase === 'started') next.set(conversationId, event.transition)
  else {
    const transition = transitions.get(conversationId)
    if (!transition) return
    next.delete(conversationId)
    if (event.phase === 'moved') next.set(event.to, transition)
  }
  transitions = next
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!subscribed) {
    subscribed = true
    let pending: ChatEvent[] | undefined = []
    api.onChatEvent(message => {
      if (message.event.t !== 'leadTransition') return
      pending?.push(message)
      const previous = transitions
      apply(message)
      if (previous !== transitions) listeners.forEach(notify => notify())
    })
    void api.invoke('chat.leadTransitions').then(initial => {
      transitions = new Map(initial)
      pending?.forEach(apply)
      listeners.forEach(notify => notify())
    }).catch(error => console.warn('[대화] 리드 전환 상태 읽기 실패', error))
      .finally(() => { pending = undefined })
  }
  return () => { listeners.delete(listener) }
}

const getTransitions = () => transitions
export const useLeadTransitions = () => useSyncExternalStore(subscribe, getTransitions, getTransitions)
