/**
 * 대화 되돌리기의 분기 지점(VS Code 확장과 같음): 그 사용자 메시지 바로 앞의 메인 대화 기록 uuid.
 * 공식 forkSession(upToMessageId)은 그 기록까지(포함) 남긴다. 앞이 없으면(첫 메시지) undefined, 메시지를 못 찾으면 null.
 */
export function forkPoint(messages: { type?: unknown; uuid?: unknown; parent_tool_use_id?: unknown; parent_agent_id?: unknown; isSynthetic?: unknown }[], userMessageId: string): string | undefined | null {
  const index = messages.findIndex(m => m?.uuid === userMessageId)
  if (index < 0) return null
  for (let i = index - 1; i >= 0; i--) {
    const m = messages[i]
    if (typeof m?.uuid !== 'string' || m.parent_tool_use_id || m.parent_agent_id) continue
    if (m.type === 'user' || (m.type === 'assistant' && m.isSynthetic !== true)) return m.uuid
  }
  return undefined
}
