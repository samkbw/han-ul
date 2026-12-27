import type { Message } from '../../shared/ipc-types'

type Prompt = Pick<Message, 'id' | 'text'>
type HistoryKey = { key: string; isComposing: boolean; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }

// 리모트 전환 확인문은 이전 공식 기록에서 일반 사용자 메시지로 들어올 수 있다.
const remoteHandoffPrompt = /^\d{2}\/\d{2} \d{2}:\d{2} (?:리드가 (?:Claude|Codex)로 전환되었습니다\. 전환이 끝났다고 한 줄로 알려 주세요\.|Lead switched to (?:Claude|Codex)\. Confirm the switch in one line\.)$/

export function recallPrompt(
  key: HistoryKey, input: string, current: Prompt | null, messages: readonly Message[]
): Prompt | null | undefined {
  if (key.isComposing || key.shiftKey || key.ctrlKey || key.altKey || key.metaKey) return
  const older = key.key === 'ArrowUp'
  if (!older && key.key !== 'ArrowDown') return
  const browsing = current !== null && current.text === input
  if (!browsing && (!older || input !== '')) return

  const index = browsing ? messages.findLastIndex(message => message.id === current.id) : messages.length
  if (index < 0) return
  const step = older ? -1 : 1
  for (let next = index + step; next >= 0 && next < messages.length; next += step) {
    const { id, role, text } = messages[next]
    if (role === 'user' && text.trim() && !remoteHandoffPrompt.test(text.trim())) return { id, text }
  }
  // undefined leaves the key to the editor; null restores the empty draft.
  return older ? undefined : null
}
