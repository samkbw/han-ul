import type { Provider } from '../adapters/types'
import type { TaskMessage } from './index'

export function workerInput(message: TaskMessage, provider?: Provider): string {
  const body = message.text.trimEnd()
  const meta = { taskId: message.task.id, title: message.task.title, bodyLength: body.length, provider,
    ...(message.kind === 'task_result' ? { status: message.task.status } : {}),
    ...(message.undeclaredFiles && { undeclaredFiles: message.undeclaredFiles }) }
  return `[HANUL:${message.kind}]${JSON.stringify(meta)}\n${body}`
}
