import type { TranscriptActivity } from '../../shared/ipc-types'

type ToolInput = Record<string, unknown>

function fields(input: unknown): ToolInput {
  return input !== null && typeof input === 'object' ? input as ToolInput : {}
}

function value(input: ToolInput, field: string): string {
  return typeof input[field] === 'string' ? input[field] : ''
}

export const claudeAgentTitle = ({ name, input }: TranscriptActivity): string => value(fields(input), 'description') || name

export type ClaudeToolState = 'progress' | 'success' | 'failure' | 'stopped'
export function claudeToolState(status: string | undefined, running: boolean): ClaudeToolState {
  if (status === 'failed') return 'failure'
  // 턴이 끝나도 도는 백그라운드 서브에이전트(본체가 정한다)
  if (status === 'running') return 'progress'
  if (status === 'interrupted') return 'stopped'
  if (status === 'inProgress') return running ? 'progress' : 'stopped'
  return 'success'
}
