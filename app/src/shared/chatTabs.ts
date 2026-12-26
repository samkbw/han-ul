import type { Conversation, WorkActivity } from './ipc-types'

export const CHAT_TABS_EVENT = 'chat.tabs.changed'

export type ChatSession = Pick<Conversation, 'id' | 'provider' | 'leadAccountId'>
export const sessionKey = (session: ChatSession): string => session.id

export interface ChatTab {
  id: string
  conversation: Conversation | null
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
  | { type: 'open'; conversation: Conversation | null; newTab?: true; origin?: { tabId: string; conversationId: string | null } }
  | { type: 'select'; tabId: string }
  | { type: 'close'; tabId: string }
