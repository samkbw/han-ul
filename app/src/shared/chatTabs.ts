import type { Conversation, WorkActivity } from './ipc-types'
export { CHAT_TABS_EVENT } from './channels'


export type ChatSession = Pick<Conversation, 'id' | 'provider' | 'leadAccountId'>
export const sessionKey = (session: ChatSession): string => session.id

export interface ChatTab {
  id: string
  conversation: Conversation | null
  /** 이 탭에서 쓰다 만 새 대화의 탭 번호. 다시 새 대화를 열면 이 번호로 돌아간다 */
  draftId?: string
  active: boolean
  workActivity?: WorkActivity
  unread: number
}

export interface ChatTabsState {
  projectId: string
  revision: number
  selectedTabId: string
  tabs: ChatTab[]
}

export type ChatTabAction =
  | { type: 'open'; conversation: Conversation | null; newTab?: true; origin?: { tabId: string; conversationId: string | null; created?: true } }
  | { type: 'select'; tabId: string }
  | { type: 'close'; tabId: string }
