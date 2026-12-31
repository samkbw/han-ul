import { EventEmitter } from 'node:events'
import { log } from './log'
import type { PermissionRequest } from './adapters/types'

export interface AppEvents {
  'task.started': { conversationId: string; taskId: string }
  'task.finished': { conversationId: string; taskId: string; status: string; title?: string; accountId?: string; question?: string }
  'account.changed': { accountId: string }
  'rules.changed': { scope: 'global' | 'project' }
  'sessions.cleaned': { sessionIds: string[] }
  'conversation.created': { conversationId: string }
  'turn.started': { conversationId: string }
  'turn.finished': { conversationId: string; status: 'done' | 'error' | 'cancelled'; /** 이 턴의 마지막 리드 답변. 답변 글 없이 끝났으면 없음 */ answer?: string }
  'model.changed': { conversationId: string; model: string; deferred: boolean }
  'lead.changed': { conversationId: string; from: string | null; to: string; autoSummary: boolean }
  'tool.used': { conversationId: string; name: string; phase: 'start' | 'end' }
  'permission.requested': PermissionRequest & { conversationId?: string; tabScoped?: true }
  'permission.answered': { id: string; answer: 'allow' | 'deny'; reason: string }
}
const emitter = new EventEmitter()
export const events = {
  emit<K extends keyof AppEvents>(name: K, value: AppEvents[K]): void {
    const ids = Object.entries(value).filter(([key, id]) =>
      (key === 'id' || key.endsWith('Id')) && typeof id === 'string' &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    log.debug('events', [name, ...ids.map(([key, id]) => `${key}=${id}`)].join(' '))
    emitter.emit(name, value)
  },
  on<K extends keyof AppEvents>(name: K, listener: (value: AppEvents[K]) => void): () => void {
    emitter.on(name, listener)
    return () => { emitter.off(name, listener) }
  }
}
