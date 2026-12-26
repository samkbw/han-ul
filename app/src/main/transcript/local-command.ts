import { claudeFileOutput } from '../progress/activityDiffs'
import { subagentDuration } from '../adapters/subagent'

/** Official local command output is reply text; preserve everything except its wrapper tags. */
export function localCommandText(content: string): string {
  return content.replace(/<\/?local-command-(?:stdout|stderr)>/g, '')
}

export function startsLocalCommandOutput(text: string): boolean {
  return /^<local-command-(?:stdout|stderr)>/.test(text)
}

interface UserCommandRecord {
  origin?: { kind?: string }
  promptSource?: string
  repeatsCompactSummary?: boolean
  isCompletedLocalCommand?: boolean
  local_command_run?: { command?: string }
}

/** Undefined is user input. An empty string is command output with no visible row. */
export function userLocalCommandText(record: UserCommandRecord, text: string, sentByHost = false): string | undefined {
  if (!startsLocalCommandOutput(text) || sentByHost || record.origin?.kind === 'human' || record.promptSource !== undefined) return
  // Live replay carries the command run; the transcript export carries the compact summary flag.
  if (record.repeatsCompactSummary === true || record.local_command_run?.command === 'compact') return ''
  if (!record.local_command_run && !record.isCompletedLocalCommand &&
      !/^<local-command-(stdout|stderr)>[\s\S]*<\/local-command-\1>\s*$/.test(text)) return
  return localCommandText(text)
}

const modelCommand = (record: any): string | undefined => {
  const text = record?.type === 'user' ? record.message?.content : undefined
  if (typeof text !== 'string' || !/^<command-name>\/model<\/command-name>/.test(text)) return
  return /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1].trim() ?? ''
}

/**
 * 모델 선택을 CLI가 스스로 남긴 "/model" 기록인지. 사용자가 친 명령이 아니므로 결과 줄("Set model to …")만 보인다.
 * 공식 대조(2026-12-24): VS Code Claude 2.1.337 webview/index.js NY — noCommandRan 기록, 앞이 /model이 아님, 다음이 그 모델의 결과.
 */
export function isModelPickRecord(record: any, previous: any, next: any): boolean {
  if (record?.noCommandRan !== true || modelCommand(previous) !== undefined) return false
  const model = modelCommand(record)?.replace(/\[1m\]$/, '')
  const result = next?.type === 'user' && next.isMeta !== true ? next.message?.content : undefined
  if (!model || /\s/.test(model) || typeof result !== 'string' || !startsLocalCommandOutput(result)) return false
  const text = localCommandText(result)
  return text.startsWith('Set model to ') && (model === 'default' || text.includes(model))
}

export const localCommandReplyId = (userId: string): string => `${userId}:local-command`

export interface SubagentRecord { taskId: string; state?: 'completed' | 'failed' | 'interrupted'; durationMs?: number }

/**
 * 공식 기록의 서브에이전트 결과(uuid별). 백그라운드로 띄웠거나 다시 돌린 것은 그 실행(tool_use_id)의 끝 알림 상태이고, 알림이 없으면 중단이다.
 * state가 없으면 기다려서 받은 결과라 tool_result 그대로 본다.
 */
function subagentRecords(records: any[]): Map<string, SubagentRecord> {
  const byUuid = new Map<string, SubagentRecord>()
  const byTask = new Map<string, SubagentRecord>()
  // 작업마다 마지막 실행의 tool_use_id → 그 작업. 이전 실행의 늦은 알림은 보지 않는다
  const runs = new Map<string, SubagentRecord>()
  const run = (agent: SubagentRecord, toolUseId: unknown) => {
    if (typeof toolUseId !== 'string') return
    for (const [id, other] of runs) if (other === agent) runs.delete(id)
    agent.state = 'interrupted'
    delete agent.durationMs
    runs.set(toolUseId, agent)
  }
  for (const r of records) {
    if (!r || r.isSidechain || r.parent_agent_id || r.parent_tool_use_id) continue
    const result = r.type === 'user' ? r.toolUseResult : undefined
    if (result && typeof result === 'object') {
      const content = r.message?.content
      const toolUseId = Array.isArray(content) ? content.find((b: any) => b?.type === 'tool_result')?.tool_use_id : undefined
      if (typeof result.agentId === 'string' && typeof r.uuid === 'string' && typeof result.status === 'string') {
        const duration = subagentDuration(result.totalDurationMs)
        const agent: SubagentRecord = { taskId: result.agentId, ...(duration !== undefined ? { durationMs: duration } : {}) }
        byUuid.set(r.uuid, agent); byTask.set(result.agentId, agent)
        if (result.status === 'async_launched') run(agent, toolUseId)
      }
      const resumed = byTask.get(result.resumedAgentId)
      if (resumed) run(resumed, toolUseId)
      continue
    }
    const text = r.type === 'user' && r.origin?.kind === 'task-notification' ? r.message?.content
      : r.type === 'attachment' && r.attachment?.commandMode === 'task-notification' ? r.attachment.prompt
        : r.type === 'queue-operation' && r.operation === 'enqueue' ? r.content : undefined
    if (typeof text !== 'string' || !text.startsWith('<task-notification>')) continue
    const agent = runs.get(/<tool-use-id>([^<]+)<\/tool-use-id>/.exec(text)?.[1] ?? '')
    const status = /<status>([^<]+)<\/status>/.exec(text)?.[1]
    if (agent && (status === 'completed' || status === 'failed')) agent.state = status
    // 결과 글에도 같은 태그가 있을 수 있어 알림 끝의 공식 usage만 읽는다
    const duration = /<duration_ms>(\d+)<\/duration_ms><\/usage>\s*<\/task-notification>\s*$/.exec(text)?.[1]
    if (agent && duration) agent.durationMs = Number(duration)
  }
  return byUuid
}

/** Restore fields and local commands omitted by getSessionMessages from the official transcript export. */
export function withLocalCommands(messages: any[], records: any[]): any[] {
  const thinkingDurations = new Map<string, number>()
  const toolResults = new Map<string, unknown>()
  const userCommandRecords = new Map<string, UserCommandRecord & { parentUuid?: string }>()
  const noCommandRan = new Set<string>()
  const subagents = subagentRecords(records)
  for (const r of records) {
    if (!r || r.isSidechain || r.parent_agent_id || r.parent_tool_use_id || typeof r.uuid !== 'string') continue
    if (r.type === 'assistant' && Number.isSafeInteger(r.thinkingDurationMs) && r.thinkingDurationMs > 0) {
      thinkingDurations.set(r.uuid, r.thinkingDurationMs)
    }
    if (r.type === 'user') {
      if (r.noCommandRan === true) noCommandRan.add(r.uuid)
      const result = claudeFileOutput(r.toolUseResult ?? r.tool_use_result)
      if (result) toolResults.set(r.uuid, result)
      const content = r.message?.content
      const firstText = typeof content === 'string' ? content : Array.isArray(content) ? content.find(b => b?.type === 'text')?.text : undefined
      if (typeof firstText === 'string' && startsLocalCommandOutput(firstText)) {
        const { parentUuid, promptSource, repeatsCompactSummary, origin } = r
        userCommandRecords.set(r.uuid, { parentUuid, promptSource, repeatsCompactSummary, origin })
      }
    }
  }
  // The VS Code extension likewise restores the recorded duration using the assistant UUID.
  const out = messages.map(message => {
    if (subagents.has(message.uuid)) return { ...message, subagent: subagents.get(message.uuid) }
    if (message.type === 'user' && toolResults.has(message.uuid))
      return { ...message, tool_use_result: toolResults.get(message.uuid) }
    if (noCommandRan.has(message.uuid)) return { ...message, noCommandRan: true }
    const command = message.type === 'user' ? userCommandRecords.get(message.uuid) : undefined
    if (command) return { ...command, ...message }
    const duration = message.type === 'assistant' ? thinkingDurations.get(message.uuid) : undefined
    return duration === undefined ? message : { ...message, thinking_duration_ms: duration }
  })
  for (const r of records) {
    if (r?.type !== 'system' || r.subtype !== 'local_command' || r.isSidechain || r.parent_agent_id || r.parent_tool_use_id || typeof r.content !== 'string' || out.some(m => m.uuid === r.uuid)) continue
    const parent = out.findIndex(m => m.uuid === r.parentUuid)
    if (parent >= 0) out.splice(parent + 1, 0, r)
  }
  return out
}
