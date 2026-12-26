import type { Message } from '../../shared/ipc-types'
import { claudeExplorationCount } from './claudeToolDisplay'

const visibleStatuses = new Set(['failed', 'declined', 'interrupted', 'cancelled', 'inProgress', 'pending', 'queued'])

export interface ClaudeExploration {
  messages: Message[]
  explored: number
  running: boolean
}

export function groupCompletedActivities(messages: Message[], activeFrom: number): (Message | Message[] | ClaudeExploration)[] {
  const groups: (Message | Message[] | ClaudeExploration)[] = []
  let exploration: ClaudeExploration | undefined
  for (const [index, message] of messages.entries()) {
    if (message.role === 'worker') continue
    if (message.provider === 'claude' && message.activity) {
      const count = claudeExplorationCount(message.activity)
      if (count) {
        if (!exploration) {
          exploration = { messages: [], explored: 0, running: false }
          groups.push(exploration)
        }
        exploration.messages.push(message)
        exploration.explored += count
        exploration.running ||= index >= activeFrom && message.activity.status === 'inProgress'
        continue
      }
    }
    exploration = undefined
    if (message.provider === 'claude') {
      groups.push(message)
      continue
    }
    if (index >= activeFrom || !message.activity || visibleStatuses.has(message.activity.status ?? '')) {
      groups.push(message)
      continue
    }
    const last = groups.at(-1)
    if (Array.isArray(last)) last.push(message)
    else groups.push([message])
  }
  return groups.map(group => !Array.isArray(group) && 'explored' in group && group.messages.length === 1 ? group.messages[0] : group)
}
