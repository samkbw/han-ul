import type { ActivityDiff, TranscriptActivity } from '../../shared/ipc-types'
import { codexActivity } from '../adapters/types'

export const claudeFileTools = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])

function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
}

/** Both the stream and the official export carry one structured result per user envelope. */
export function claudeToolOutput(message: unknown, toolUseId: string): unknown {
  const record = fields(message)
  const content = fields(record.message).content
  if (!Array.isArray(content)) return
  const results = content.filter(block => typeof block?.type === 'string' && block.type.endsWith('tool_result'))
  if (results.length === 1 && results[0].tool_use_id === toolUseId)
    return record.tool_use_result ?? record.toolUseResult
}

export function claudeResultFields(block: { is_error?: boolean; content?: unknown; shellFacts?: TranscriptActivity['shellFacts'] }, result: unknown): Partial<TranscriptActivity> {
  const info = fields(result)
  const output = block.content
  const stopped = info.interrupted === true || block.is_error && typeof output === 'string' && /^\[Request interrupted by user(?: for tool use)?\]/.test(output)
  return {
    ...(output !== undefined ? { output } : {}),
    ...(result !== undefined ? { toolUseResult: result } : {}),
    ...(block.shellFacts ? { shellFacts: block.shellFacts } : {}),
    ...(stopped ? { status: 'interrupted' } : info.policyDenied === true ? { status: 'blocked' } :
      info.rejected === true || block.is_error && (output === 'Denied by host app' || output === 'Cancelled by user')
        ? { status: 'rejected', ...(typeof info.comment === 'string' ? { rejection: info.comment } : {}) } : {})
  }
}

function structuredPatch(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value.flatMap(hunk => {
    const { oldStart, oldLines, newStart, newLines, lines } = fields(hunk)
    if (![oldStart, oldLines, newStart, newLines].every(Number.isSafeInteger) ||
        !Array.isArray(lines) || !lines.length || !lines.every(line => typeof line === 'string')) return []
    return [`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`, ...lines]
  }).join('\n')
}

export function claudeActivityDiffs(activity: TranscriptActivity, output: unknown): ActivityDiff[] | undefined {
  if (!claudeFileTools.has(activity.name)) return
  const result = fields(output)
  if (result.staged === true || result.error) return
  const input = fields(activity.input)
  const path = result.filePath ?? result.notebook_path ?? input.file_path ?? input.notebook_path
  if (typeof path !== 'string' || !path) return
  const patch = structuredPatch(result.structuredPatch) || fields(result.gitDiff).patch
  if (typeof patch === 'string' && patch) return [{ path, text: patch, format: 'patch' }]
  if (activity.name === 'Write' && result.type === 'create' && typeof result.content === 'string')
    return [{ path, text: result.content, format: 'added' }]
  if (activity.name !== 'NotebookEdit') return
  const { edit_mode: mode, old_source: oldSource, new_source: newSource } = result
  if (mode === 'insert' && typeof newSource === 'string') return [{ path, text: newSource, format: 'added' }]
  if (mode === 'delete' && typeof oldSource === 'string') return [{ path, text: oldSource, format: 'deleted' }]
  if (mode === 'replace' && typeof oldSource === 'string' && typeof newSource === 'string' && oldSource !== newSource) {
    const before = oldSource.split('\n').map(line => '-' + line)
    const after = newSource.split('\n').map(line => '+' + line)
    return [{ path, text: [...before, ...after].join('\n'), format: 'patch' }]
  }
}

export function codexActivityWithDiffs(item: any, changes = item?.changes): TranscriptActivity | undefined {
  const activity = codexActivity(item?.type === 'fileChange' ? { ...item, changes } : item)
  if (!activity || item.type !== 'fileChange') return activity
  const diffs: ActivityDiff[] = []
  if ((item.status === 'inProgress' || item.status === 'completed') && Array.isArray(changes)) {
    for (const change of changes) {
      const { path, kind, diff } = fields(change)
      if (typeof path !== 'string' || !path || typeof diff !== 'string') continue
      const type = fields(kind).type
      if (type === 'add' || type === 'delete' || type === 'update')
        diffs.push({ path, text: diff, format: type === 'add' ? 'added' : type === 'delete' ? 'deleted' : 'patch' })
    }
  }
  return { ...activity, diffs }
}
