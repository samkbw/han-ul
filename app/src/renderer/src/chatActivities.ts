import type { Message } from '../../shared/ipc-types'
import { claudeExplorationCount } from './claudeToolDisplay'

export interface ClaudeExploration {
  messages: Message[]
  explored: number
  running: boolean
}

/** Claude의 읽기·검색을 묶는다. Codex 묶음 규칙은 codexActivities.ts에 있다 */
export function groupClaudeExplorations(messages: Message[], activeFrom: number): (Message | ClaudeExploration)[] {
  const groups: (Message | ClaudeExploration)[] = []
  let exploration: ClaudeExploration | undefined
  for (const [index, message] of messages.entries()) {
    if (message.role === 'worker') continue
    const count = message.provider === 'claude' && message.activity ? claudeExplorationCount(message.activity) : 0
    if (!count) {
      exploration = undefined
      groups.push(message)
      continue
    }
    if (!exploration) {
      exploration = { messages: [], explored: 0, running: false }
      groups.push(exploration)
    }
    exploration.messages.push(message)
    exploration.explored += count
    exploration.running ||= index >= activeFrom && message.activity!.status === 'inProgress'
  }
  return groups.map(group => 'explored' in group && group.messages.length === 1 ? group.messages[0] : group)
}
