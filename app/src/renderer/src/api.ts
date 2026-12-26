import type { Api } from '../../shared/ipc-types'

type ChatListener = Parameters<Api['onChatEvent']>[0]
const chatListeners = new Set<{ callback: ChatListener }>()
let offChat: (() => void) | undefined

// 렌더러의 채팅 구독은 preload의 IPC 리스너 하나를 공유한다.
export const api: Api = {
  ...window.api,
  onChatEvent(callback) {
    offChat ??= window.api.onChatEvent(event => {
      for (const listener of [...chatListeners]) {
        try {
          listener.callback(event)
        } catch (error) {
          console.error('[대화] 이벤트 처리 실패', error)
        }
      }
    })
    const listener = { callback }
    chatListeners.add(listener)
    return () => {
      if (chatListeners.delete(listener) && chatListeners.size === 0) {
        offChat?.()
        offChat = undefined
      }
    }
  }
}

export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** a/b/c.txt → a/b ('' = 루트) */
export const parentOf = (rel: string): string => {
  const i = rel.lastIndexOf('/')
  return i < 0 ? '' : rel.slice(0, i)
}

export const baseName = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1)
