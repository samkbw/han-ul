export type MiniConversationState = 'idle' | 'open' | 'folded'

/** 접으면 기존 대화를 보관하고 입력은 새 대화 초안으로 전환한다. */
export function miniSendTarget(state: MiniConversationState, conversationId: string | null): 'new' | 'current' {
  return state === 'open' && conversationId ? 'current' : 'new'
}
