import type { Message } from '../../../shared/ipc-types'

// 화면에 이미 나온 공식 Codex 도구 활동 중 실행 기록만 사용한다.
const codexTools = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall',
  'functionCallOutput', 'webSearch', 'imageView', 'imageGeneration'])

export function favoriteAnswerIds(messages: readonly Message[], activeFrom = messages.length): Set<string> {
  const answers = new Set<string>()
  let work = false
  let active = false
  let answer: string | undefined
  function finish() {
    if (work && answer && !active) answers.add(answer)
    work = active = false
    answer = undefined
  }
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user' || message.kind === 'lead_change' || message.kind === 'task_result' || message.kind === 'task_question') finish()
    if (index >= activeFrom) active = true
    const tool = message.activity
    if (tool && (message.provider === 'claude' && tool.type === undefined ||
        message.provider === 'codex' && tool.type !== undefined && codexTools.has(tool.type))) {
      answer = undefined
      if (!['failed', 'inProgress', 'declined', 'cancelled', 'interrupted'].includes(tool.status ?? '')) work = true
    }
    if (message.role === 'lead' && message.text.trim() && !message.kind && !message.id.endsWith(':local-command') &&
        !message.sourceIds?.some(id => id.endsWith(':local-command'))) answer = message.id
  }
  finish()
  return answers
}
