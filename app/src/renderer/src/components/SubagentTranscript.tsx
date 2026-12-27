import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import type { Message, WorkerViewTask } from '@shared/ipc-types'
import { api, errText } from '../api'
import { claudeAgentTitle } from '../claudeToolDisplay'

export interface SubagentTask extends WorkerViewTask {
  messageId: string
  agentThreadId?: string
  workerTaskId?: string
}

export function subagentTasks(messages: Message[] | null | undefined, workerTaskId?: string): SubagentTask[] {
  return (messages ?? []).flatMap(message => {
    const activity = message.activity
    const provider = message.provider
    if (!activity || !provider || provider === 'claude' && workerTaskId) return []
    const agents = provider === 'codex' ? activity.taskId ? [activity.taskId] : activity.agentThreadIds ?? [] : activity.taskId ? [undefined] : []
    return agents.map(agentThreadId => {
      const state = (agentThreadId && activity.agentStates?.[agentThreadId]) || activity.status
      const live = state === 'started' || state === 'running' || state === 'inProgress'
      return {
        id: agentThreadId ? `subagent:${message.id}:${agentThreadId}` : `subagent:${message.id}`,
        messageId: message.id,
        agentThreadId,
        workerTaskId,
        title: provider === 'claude' ? claudeAgentTitle(activity) :
          activity.type === 'subAgentActivity' && activity.name !== activity.type ? activity.name : t('chat:subagentName', { id: agentThreadId?.slice(-8) ?? '' }),
        provider,
        status: live ? 'running' : state === 'failed' ? 'error' : state === 'interrupted' ? 'stopped' : 'done',
        startedAt: message.createdAt,
        endedAt: live || activity.durationMs === undefined ? undefined : message.createdAt + activity.durationMs,
        waitingPermission: false
      } satisfies SubagentTask
    })
  })
}

export function useSubagentHistory(conversationId: string, { messageId, status, agentThreadId, workerTaskId }: SubagentTask) {
  const [messages, setMessages] = useState<Message[]>()
  const [error, setError] = useState('')
  const live = status === 'running'

  useEffect(() => {
    const subscription = crypto.randomUUID()
    let active = true
    const off = api.onSubagentTranscript(event => {
      if (!active || event.subscription !== subscription) return
      if ('error' in event) setError(event.error)
      else {
        setMessages(event.messages)
        setError('')
      }
    })
    setError('')
    void api.invoke('chat.subagentTranscript', subscription, { conversationId, messageId, agentThreadId, workerTaskId, live })
      .catch(error => { if (active) setError(errText(error)) })
    return () => {
      active = false
      off()
      void api.invoke('chat.subagentTranscript', subscription, null).catch(() => {})
    }
  }, [conversationId, messageId, agentThreadId, workerTaskId, live])

  return { messages, error }
}
