// 서브에이전트 시작·끝을 AI 종류와 상관없이 같은 이벤트로 바꾼다. 이름은 사용자가 정한 것을 그대로 쓴다.
import type { AiEvent, SubagentState } from './types'

type SubagentEvent = Extract<AiEvent, { t: 'subagent' }>

const CLAUDE_SUBAGENT_TOOLS = new Set(['Agent', 'Task'])
export const isClaudeSubagentTool = (name: string): boolean => CLAUDE_SUBAGENT_TOOLS.has(name)

/** Claude Agent/Task 도구 호출 시작 → 이벤트. 끝은 같은 id의 tool_result(백그라운드는 task_notification) */
export function claudeSubagentStart(block: { id: string; name: string; input?: any }): SubagentEvent {
  const input = block.input ?? {}
  const name = [input.subagent_type, input.description, input.name].find(v => typeof v === 'string' && v.trim()) ?? block.name
  return { t: 'subagent', id: block.id, name: String(name).trim(), state: 'started' }
}
export function claudeSubagentEnd(id: string, name: string, state: SubagentEvent['state']): SubagentEvent {
  return { t: 'subagent', id, name, state }
}
/** 이 프로세스가 아는 Claude 서브에이전트. taskId·runId는 공식 task_started가 알려 준 값 */
export interface ClaudeSubagent { name: string; background: boolean; state: SubagentState; taskId?: string; runId?: string; toolUseId?: string; durationMs?: number }
/** 공식 기록이 알려 준 걸린 시간(ms). 값이 없으면 undefined */
export const subagentDuration = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
/** 공식 task_notification의 status → 끝난 상태 */
export const claudeTaskState = (status: unknown): Exclude<SubagentEvent['state'], 'started'> | undefined =>
  status === 'completed' || status === 'failed' ? status : status === 'stopped' ? 'interrupted' : undefined

/** 이 프로세스가 아는 Codex 서브에이전트(키는 agentThreadId) */
export type CodexSubagents = Map<string, { name: string; state: SubagentState }>
const CODEX_KIND: Record<string, SubagentState> = { started: 'started', completed: 'completed', interrupted: 'interrupted' }
const COLLAB_STATUS: Record<string, SubagentState> = {
  pendingInit: 'started', running: 'started', completed: 'completed', interrupted: 'interrupted', errored: 'failed', failed: 'failed', shutdown: 'completed', notFound: 'failed'
}
const TURN_STATUS: Record<string, SubagentState> = { inProgress: 'started', completed: 'completed', interrupted: 'interrupted', failed: 'failed' }

function codexSubagent(agents: CodexSubagents, id: unknown, name: unknown, state: SubagentState | undefined): SubagentEvent[] {
  if (typeof id !== 'string' || !id || !state || agents.get(id)?.state === state) return []
  const agent = { name: typeof name === 'string' && name ? name : agents.get(id)?.name ?? id, state }
  agents.set(id, agent)
  return [{ t: 'subagent', id, ...agent }]
}
/** Codex item(subAgentActivity·collabAgentToolCall) → 이벤트 목록. 상태가 바뀔 때만 알린다. 같은 항목의 started·completed 알림은 한 번만 본다(seen) */
export function codexSubagentEvents(item: any, agents: CodexSubagents, seen: Set<string>): SubagentEvent[] {
  if (item?.type === 'subAgentActivity') {
    if (seen.has(item.id)) return []
    seen.add(item.id)
    return codexSubagent(agents, item.agentThreadId ?? item.id, item.agentPath ?? item.agentName, CODEX_KIND[String(item.kind)])
  }
  // 공식 대조(2026-12-15): Codex app-server ItemStartedNotification 스키마 — collabAgentToolCall.agentsStates는 자식 스레드 ID별 상태다.
  if (item?.type === 'collabAgentToolCall' && item.agentsStates && typeof item.agentsStates === 'object')
    return Object.entries<any>(item.agentsStates).flatMap(([thread, s]) => codexSubagent(agents, thread, s?.name ?? s?.agentPath, COLLAB_STATUS[String(s?.status)]))
  return []
}
/**
 * 자식 스레드의 turn/started·turn/completed → 이벤트. 끝난 자식에게 다시 시킨 것도 여기서 다시 실행 중이 된다
 * (kind interacted는 턴 없이 말만 전할 때도 와서 쓰지 않는다). 모르는 스레드는 무시한다
 */
export const codexSubagentTurn = (threadId: string, turn: any, agents: CodexSubagents): SubagentEvent[] =>
  agents.has(threadId) ? codexSubagent(agents, threadId, undefined, TURN_STATUS[String(turn?.status)]) : []
