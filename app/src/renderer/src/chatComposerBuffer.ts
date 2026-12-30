import { useCallback, useState, useSyncExternalStore, type SetStateAction } from 'react'
import type { Attachment } from '../../shared/ipc-types'
import type { LeadUsageNotice } from '../../shared/leadUsage'

type ComposerFields = {
  making: string | null
  input: string
  attachments: Attachment[]
  sending: boolean
  leadUsagePrompt: { notice: LeadUsageNotice; submitted?: { text: string; attachments: Attachment[] } } | null
}

const empty: ComposerFields = { making: null, input: '', attachments: [], sending: false, leadUsagePrompt: null }
const emptyRead = () => empty
const emptySubscribe = () => () => undefined

/** 탭이 화면에서 잠시 빠져도 작성 중인 입력과 전송 선택은 그 대화(새 대화는 그 탭)에 남는다. */
export class ChatComposerBuffer {
  /** 보내는 중에 다른 대화에 다녀와도 같은 글을 두 번 보내지 않게 글과 함께 둔다 */
  readonly sendInFlight = { current: false }
  private state = empty
  private readonly listeners = new Set<() => void>()

  read = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  write<K extends keyof ComposerFields>(key: K, update: SetStateAction<ComposerFields[K]>): void {
    const value = typeof update === 'function' ? update(this.state[key]) : update
    if (value === this.state[key]) return
    this.state = { ...this.state, [key]: value }
    for (const listener of this.listeners) listener()
  }
}

export function useComposerField<K extends keyof ComposerFields>(buffer: ChatComposerBuffer | undefined, key: K) {
  const [local, setLocal] = useState<ComposerFields[K]>(empty[key])
  const external = useSyncExternalStore(buffer?.subscribe ?? emptySubscribe, buffer?.read ?? emptyRead)
  const set = useCallback((update: SetStateAction<ComposerFields[K]>) => {
    if (buffer) buffer.write(key, update); else setLocal(update)
  }, [buffer, key])
  return [buffer ? external[key] : local, set] as const
}
