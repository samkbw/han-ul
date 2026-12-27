import { t } from '../../shared/i18n'
import { FileChanges } from '../results/changes'
import { codexSubagentEvents, type CodexSubagents } from '../adapters/subagent'
import { claudeQuestionResult, withCodexAgentStates } from '../adapters/types'
import { claudeActivity, claudeActivityResult, claudeRecordTextId, claudeTextId, claudeThinking, claudeThinkingId, codexAssistantText, codexTurnElapsed, fileChangeList } from '../adapters/types'
import { claudeActivityDiffs, claudeToolOutput, codexActivityWithDiffs } from '../progress/activityDiffs'
import { parseHandoff } from '../conversation/handoff'
// 공식 SDK 메시지와 app-server turns를 화면 메시지로 바꾼다.
import path from 'node:path'
import { interruptedLabel } from './interrupted'
import { isModelPickRecord, localCommandReplyId, localCommandText, userLocalCommandText, type SubagentRecord } from './local-command'
import type { Attachment, Message } from '../../shared/ipc-types'

// ---------- 한울이 보낸 숨은 입력 ----------

/** handoff.ts handoffMessage 의 맨 앞 */
const HANDOFF_PREFIX = '[HANDOFF - this is not a message from the user]'
/** handoff.ts SUMMARY_PROMPT 의 맨 앞 (이전 리드에게 요약을 부탁하는 입력: 숨김, 그 답도 숨김) */
const SUMMARY_PREFIX = 'Another AI will take over as the lead of this conversation. Summarize the conversation so far for it:'
/** conversation/index.ts workerMessage: `[작업 결과|워커 질문] taskId=.. 제목=.. 상태=..\n본문`, 여러 건은 \n\n 으로 이어짐 */
const WORKER_HEAD = /^\[(작업 결과|워커 질문|Task result|Worker question)\] taskId=(\S+) (?:제목|title)=(.*) (?:상태|status)=(\S+)$/gm
/** orchestra/choice.ts delegationNote: 사용자 입력 앞에 `${note}\n\n` 로 붙음 */
const LEAD_NOTE = /^(?:Claude|Codex) usage \d+%, (?:Claude|Codex) \d+% — assign tasks to (?:Claude|Codex)\n\n|^(Claude|Codex) 사용량 \d+%, (Claude|Codex) \d+% — 맡길 일은 (Claude|Codex)로\n\n/
/** attachments.ts attachmentBlock: 끝에 `\n\n(?:첨부|Attachments):\n- 경로[ (폴더)][ (프로젝트 밖)]...` */
const ATTACH_BLOCK = /(?:^|\n\n)(?:첨부|Attachments):\n((?:- .+(?:\n|$))+)$/

interface Input { text: string; images: string[]; time: number; id: string; clientId?: string }
const WORKER_MARKER = /^\[HANUL:(task_result|task_question)\](\{[^\n]*\})(?:\n|$)/

export function attachmentsFrom(text: string, images: string[] = []): { text: string; attachments?: Attachment[] } {
  const out: Attachment[] = []
  let body = text
  const marked = /(?:^|\n\n)\[HANUL:attachments\](\[[^\n]*\])/.exec(text)
  if (marked) {
    try {
      const paths = JSON.parse(marked[1])
      if (Array.isArray(paths)) for (const p of paths) if (typeof p === 'string')
        out.push({ path: p, name: path.basename(p), kind: /\.(png|jpe?g|gif|webp|bmp)$/i.test(p) ? 'image' : 'file', size: 0 })
      body = text.slice(0, marked.index) + text.slice(marked.index + marked[0].length)
    } catch { /* 다음 조회에서 다시 읽는다 */ }
  }
  const m = marked ? null : ATTACH_BLOCK.exec(text)
  if (m) {
    body = text.slice(0, m.index)
    for (const line of m[1].split('\n').filter(Boolean)) {
      let p = line.slice(2), outside = false, folder = false
      if (p.endsWith(' (outside project)')) { outside = true; p = p.slice(0, -' (outside project)'.length) }
      if (p.endsWith(' (프로젝트 밖)')) { outside = true; p = p.slice(0, -' (프로젝트 밖)'.length) }
      if (p.endsWith(' (folder)')) { folder = true; p = p.slice(0, -' (folder)'.length).replace(/[\\/]$/, '') }
      if (p.endsWith(' (폴더)')) { folder = true; p = p.slice(0, -' (폴더)'.length).replace(/[\\/]$/, '') }
      out.push({ path: p, name: path.basename(p), kind: folder ? 'folder' : /\.(png|jpe?g|gif|webp|bmp)$/i.test(p) ? 'image' : 'file', size: 0, ...(outside ? { outside } : {}) })
    }
  }
  for (const p of images) if (!out.some(a => a.path === p)) out.push({ path: p, name: path.basename(p), kind: 'image', size: 0 })
  return out.length ? { text: body, attachments: out } : { text: body }
}

/** 입력 하나를 화면 메시지로. hide=true 면 이 입력과 이어지는 리드 답을 숨긴다. */
function classifyInput(input: Input, accountId: string, provider: 'claude' | 'codex', previous: Message[] = []): { messages: Message[]; hideReply: boolean } {
  const base = { accountId, provider, createdAt: input.time, sourceIds: input.clientId ? [input.id, input.clientId] : [input.id] }
  const hasMarkers = input.text.includes('[HANUL:')
  let text = input.text.replace(/^\[HANUL:note\][\s\S]*?\[\/HANUL:note\]\s*/, '').trimEnd()
  if (!WORKER_MARKER.test(text)) text = text.replace(/\[HANUL:note\][\s\S]*?\[\/HANUL:note\]\s*/g, '')
  if (text.startsWith('[HANUL:internal]')) return { messages: [], hideReply: false }
  if (text.startsWith('[HANUL:summary_request]')) return { messages: [], hideReply: true }
  if (text.startsWith('[HANUL:handoff]')) {
    // 지금: `[HANUL:handoff]{"from","to"}` + 안내(숨김) → 구분선. 예전 기록: 둘째 줄부터 요약
    const newline = text.indexOf('\n')
    const head = newline < 0 ? text.slice('[HANUL:handoff]'.length) : text.slice('[HANUL:handoff]'.length, newline)
    const body = newline < 0 ? '' : text.slice(newline + 1).trim()
    let to = provider
    try { const meta = JSON.parse(head); if (meta?.to === 'claude' || meta?.to === 'codex') to = meta.to } catch { /* 예전 형식 */ }
    // 직전 리드 세션(새 형식: 머리 JSON, 예전 형식: 안내 문장). 안내를 지우기 전 원문에서 읽는다
    const previous = parseHandoff(input.text)?.previous ?? []
    return { messages: [{ id: input.id, role: 'system', kind: 'lead_change', text: body || t('ai:leadDivider', { provider: to === 'claude' ? 'Claude' : 'Codex' }), ...base, ...(previous.length ? { handoff: previous } : {}) }], hideReply: true }
  }
  if (WORKER_MARKER.test(text)) {
    const messages: Message[] = []
    let remaining = text, sequence = 0
    for (let head = WORKER_MARKER.exec(remaining); head; head = WORKER_MARKER.exec(remaining)) {
      let meta: { taskId: string; title?: string; provider?: string; bodyLength?: number }
      try { meta = JSON.parse(head[2]) } catch { break }
      if (typeof meta.taskId !== 'string') break
      const kind = head[1] as 'task_result' | 'task_question'
      const bodyAndRest = remaining.slice(head[0].length)
      const recent = previous.findLast(message => message.role === 'worker' && message.taskId === meta.taskId && message.kind === kind)
      // In older Claude histories a remote user turn can repeat the preceding result as a prefix.
      // Its stored worker card supplies the boundary for those records that have no body length.
      const suffix = recent && bodyAndRest.slice(recent.text.length)
      const replay = recent && bodyAndRest.startsWith(recent.text) && suffix?.startsWith('\n') &&
        suffix.trimStart() && !WORKER_MARKER.test(suffix.trimStart())
      const nextHead = bodyAndRest.search(/\n\n(?=\[HANUL:(?:task_result|task_question)\]\{)/)
      const length = meta.bodyLength
      const end = typeof length === 'number' && Number.isSafeInteger(length) && length >= 0 && length <= bodyAndRest.length
        ? length : replay ? recent.text.length : nextHead >= 0 ? nextHead : bodyAndRest.length
      const body = bodyAndRest.slice(0, end)
      if (!replay || body !== recent.text || recent.sourceIds?.includes(input.id)) {
        messages.push({ id: `${input.id}:${sequence}`, role: 'worker', kind, taskTitle: meta.title, taskId: meta.taskId, text: body, ...base,
          ...(meta.provider === 'claude' || meta.provider === 'codex' ? { provider: meta.provider } : {}) })
      }
      sequence++
      remaining = bodyAndRest.slice(end).replace(/^\n+/, '')
    }
    if (remaining || input.images.length) {
      const parsed = attachmentsFrom(remaining, input.images)
      if (parsed.text.trim() || parsed.attachments?.length) messages.push({ id: input.id, role: 'user', kind: null, ...parsed, ...base })
    }
    return { messages, hideReply: false }
  }
  if (hasMarkers) {
    const parsed = attachmentsFrom(text, input.images)
    return { messages: parsed.text.trim() || parsed.attachments?.length ? [{ id: input.id, role: 'user', kind: null, ...parsed, ...base }] : [], hideReply: false }
  }
  if (text.startsWith(HANDOFF_PREFIX)) {
    const summary = /<summary>\n?([\s\S]*?)\n?<\/summary>\s*$/.exec(text)?.[1] ?? ''
    return { messages: [{ id: input.id, role: 'system', kind: 'lead_change', text: summary, ...base }], hideReply: true }
  }
  if (text.startsWith(SUMMARY_PREFIX)) return { messages: [], hideReply: true }
  const heads = [...text.matchAll(WORKER_HEAD)]
  if (heads.length && heads[0].index === 0) {
    const messages = heads.map((h, i): Message => {
      const end = i + 1 < heads.length ? heads[i + 1].index! : text.length
      const body = text.slice(h.index! + h[0].length, end).replace(/^\n/, '').replace(/\n\n$/, '')
      return { id: `${input.id}:${i}`, role: 'worker', kind: h[1] === '워커 질문' || h[1] === 'Worker question' ? 'task_question' : 'task_result', taskTitle: h[3], text: body, ...base }
    })
    return { messages, hideReply: false }
  }
  const { text: body, attachments } = attachmentsFrom(text.replace(LEAD_NOTE, ''), input.images)
  return { messages: [{ id: input.id, role: 'user', kind: null, text: body, ...base, ...(attachments ? { attachments } : {}) }], hideReply: false }
}

/** 턴 중에 AI가 돌려준 사용자 메시지(공식 ID)를 공식 기록을 읽을 때와 같은 규칙으로 화면 메시지로 바꾼다 */
export function echoMessages(echo: { id: string; clientId?: string; text: string; images?: string[] }, accountId: string, provider: 'claude' | 'codex', time = Date.now(), previous?: Message[]): Message[] {
  return classifyInput({ text: echo.text, images: echo.images ?? [], time, id: echo.id, clientId: echo.clientId }, accountId, provider, previous).messages
}

// ---------- Claude ----------

const ms = (t: unknown): number => { const n = typeof t === 'string' ? Date.parse(t) : NaN; return Number.isFinite(n) ? n : 0 }

export function mapClaudeMessages(records: unknown[], accountId: string, cwd = process.cwd(), showToolOutput = false): Message[] {
  const out: Message[] = []
  let lead: Message | undefined, hideReply = false
  let changes = new FileChanges(cwd)
  const tools = new Map<string, Message>()
  const textCounts = new Map<string, number>()
  const thinkingCounts = new Map<string, number>()
  const localReplies = new Set<string>()
  const applyToolResult = (block: any, record: unknown): boolean => {
    const result = claudeActivityResult(block)
    if (!result) return false
    const subagent = (record as { subagent?: SubagentRecord }).subagent
    const status = result === 'completed' ? subagent?.state ?? result : result
    const tool = tools.get(block.tool_use_id)
    if (tool?.activity) {
      tool.activity.status = status
      const output = claudeToolOutput(record, block.tool_use_id)
      if (tool.activity.question) tool.activity.question = claudeQuestionResult(tool.activity.question, block, output)
      if (showToolOutput && block.content !== undefined) tool.activity.output = block.content
      if (subagent) {
        tool.activity.taskId = subagent.taskId
        if (subagent.durationMs !== undefined) tool.activity.durationMs = subagent.durationMs
      }
      if (status === 'completed') {
        const diffs = claudeActivityDiffs(tool.activity, output)
        if (diffs) tool.activity.diffs = diffs
      } else delete tool.activity.diffs
    }
    return true
  }
  const flush = () => {
    if (lead && changes.list().length) lead.files = changes.list()
    lead = undefined
    tools.clear()
    changes = new FileChanges(cwd)
  }
  const addLocalReply = (record: { uuid?: string; parentUuid?: string; timestamp?: string }, text: string) => {
    flush()
    if (!text.trim() || hideReply) return
    const id = String(record.uuid ?? `claude-local-${out.length}`)
    if (localReplies.has(id)) return
    localReplies.add(id)
    const sourceIds = typeof record.parentUuid === 'string' ? [id, localCommandReplyId(record.parentUuid)] : [id]
    out.push({ id, role: 'lead', kind: null, text, accountId, provider: 'claude', createdAt: ms(record.timestamp), sourceIds })
  }
  for (const [index, record] of records.entries()) {
    const r = record as any
    if (!r || r.parent_tool_use_id || r.parent_agent_id || isModelPickRecord(r, records[index - 1], records[index + 1])) continue
    // 압축 지점: 앞의 압축 전 대화(compactHistory)와 나누는 알림 한 줄
    if (r.type === 'system' && r.subtype === 'compact_boundary') {
      flush()
      out.push({ id: String(r.uuid ?? `claude-compact-${out.length}`), role: 'system', kind: null, text: t('ai:compactDivider'), accountId, provider: 'claude', createdAt: ms(r.timestamp) })
      continue
    }
    if (r.type === 'system' && (r.subtype === 'local_command' || r.subtype === 'local_command_output') && typeof r.content === 'string') {
      addLocalReply(r, localCommandText(r.content))
      continue
    }
    if (r.type !== 'user' && r.type !== 'assistant') continue
    const content = r.message?.content
    if (r.type === 'user') {
      // 자동 압축 요약(공식 isCompactSummary)은 사용자 말이 아니다. 압축은 "대화 압축" 알림으로만 보인다
      if (r.isCompactSummary === true) continue
      let text = '', images: string[] = []
      if (typeof content === 'string') text = content
      else if (Array.isArray(content)) {
        let hasToolResult = false
        for (const block of content) if (applyToolResult(block, r)) hasToolResult = true
        if (hasToolResult) continue
        text = content.filter((b: any) => b?.type === 'text').map((b: any) => String(b.text ?? '')).join('\n')
        images = content.filter((b: any) => b?.type === 'image' && typeof b.path === 'string').map((b: any) => b.path)
      } else continue
      const interrupted = images.length ? undefined : interruptedLabel(text)
      if (interrupted) {
        flush()
        out.push({ id: String(r.uuid ?? `claude-interrupted-${out.length}`), role: 'system', kind: null, text: interrupted, accountId, provider: 'claude', createdAt: ms(r.timestamp) })
        continue
      }
      const commandText = images.length ? undefined : userLocalCommandText(r, text)
      if (commandText !== undefined) {
        if (commandText.trim()) addLocalReply(r, commandText)
        continue
      }
      const synthetic = r.isMeta === true || !!(r.origin?.kind && r.origin.kind !== 'human')
      if (synthetic) {
        // 사용자 말이 아닌 입력: 한울이 보낸 워커 결과(isSynthetic → isMeta)만 워커 카드로, 나머지(백그라운드 알림 등)는 숨김
        const at = text.search(/^\[HANUL:(?:task_result|task_question)\]\{/m)
        if (at < 0) continue
        flush()
        const c = classifyInput({ text: text.slice(at), images: [], time: ms(r.timestamp), id: String(r.uuid ?? `claude-${out.length}`) }, accountId, 'claude', out)
        out.push(...c.messages.filter(message => message.role === 'worker')); hideReply = false
        continue
      }
      flush()
      const c = classifyInput({ text, images, time: ms(r.timestamp), id: String(r.uuid ?? `claude-${out.length}`) }, accountId, 'claude', out)
      out.push(...c.messages); hideReply = c.hideReply
      continue
    }
    if (!Array.isArray(content) || hideReply) continue
    const uuid = String(r.uuid ?? `claude-lead-${out.length}`)
    const messageId = typeof r.message.id === 'string' ? r.message.id : undefined
    const base = { role: 'lead' as const, kind: null, accountId, provider: 'claude' as const, createdAt: ms(r.timestamp) }
    for (const [index, b] of content.entries()) {
      if (applyToolResult(b, r)) continue
      const thinking = claudeThinking(b, r.thinkingDurationMs ?? r.thinking_duration_ms)
      if (thinking) {
        const key = messageId ?? uuid
        const ordinal = thinkingCounts.get(key) ?? 0
        thinkingCounts.set(key, ordinal + 1)
        out.push({ ...base, id: claudeThinkingId(key, ordinal), role: 'activity', text: '', activity: thinking })
      }
      if (b?.type === 'text' && typeof b.text === 'string') {
        const ordinal = messageId ? textCounts.get(messageId) ?? 0 : 0
        if (messageId) textCounts.set(messageId, ordinal + 1)
        if (!b.text.trim()) continue
        const id = claudeRecordTextId(uuid, index)
        lead = { ...base, id, text: b.text, sourceIds: messageId ? [id, claudeTextId(messageId, ordinal)] : [id] }
        out.push(lead)
      }
      const activity = claudeActivity(b)
      if (activity) {
        const tool: Message = { ...base, id: b.id, role: 'activity', text: '', activity }
        tools.set(b.id, tool)
        out.push(tool)
      }
      if (b?.type === 'tool_use' && typeof b.input?.file_path === 'string') {
        if (b.name === 'Write') changes.add(b.input.file_path, 'create')
        if (b.name === 'Edit' || b.name === 'MultiEdit') changes.add(b.input.file_path, 'edit')
      }
    }
  }
  flush()
  return out
}

// ---------- Codex ----------

/** cwd: 그 대화 폴더(파일 칩을 Claude 기록과 같이 폴더 기준 경로로 보인다) */
export function parseCodexTurns(turns: unknown[], accountId: string, cwd = process.cwd(), showToolOutput = false): Message[] {
  const out: Message[] = []
  const subagents: CodexSubagents = new Map()
  const seen = new Set<string>()
  const runningChildren = new Set<string>()
  for (const [ti, t] of (Array.isArray(turns) ? turns : []).entries()) {
    const turn = t as any
    if (!turn || !Array.isArray(turn.items)) continue
    const turnId = String(turn.id ?? `turn-${ti}`)
    const start = typeof turn.startedAt === 'number' ? turn.startedAt * 1000 : 0
    const end = typeof turn.completedAt === 'number' ? turn.completedAt * 1000 : start
    let hideReply = false
    const items: Message[] = []
    let reply: Message | undefined
    const changes = new FileChanges(cwd)
    for (const [ii, item] of turn.items.entries()) {
      for (const event of codexSubagentEvents(item, subagents, seen)) {
        if (event.state === 'started' && turn.status === 'inProgress') runningChildren.add(event.id)
        else runningChildren.delete(event.id)
      }
      // 공식 항목 id를 그대로 쓴다(없던 옛 기록만 턴 번호로 만든다)
      const id = typeof item?.id === 'string' && item.id ? item.id : `${turnId}:${ii}`
      if (item?.type === 'userMessage' && Array.isArray(item.content)) {
        const text = item.content.filter((c: any) => c?.type === 'text').map((c: any) => String(c.text ?? '')).join('\n')
        const images = item.content.filter((c: any) => (c?.type === 'localImage') && typeof c.path === 'string').map((c: any) => c.path)
        const c = classifyInput({ text, images, time: start, id, ...(typeof item.clientId === 'string' && item.clientId ? { clientId: item.clientId } : {}) }, accountId, 'codex')
        items.push(...c.messages); hideReply ||= c.hideReply
      } else {
        const base = { id, role: 'lead' as const, kind: null, accountId, provider: 'codex' as const, createdAt: end }
        const text = codexAssistantText(item)
        if (text?.trim()) {
          reply = { ...base, text, sourceIds: [id] }
          items.push(reply)
        } else {
          const activity = codexActivityWithDiffs(item)
          if (activity && showToolOutput) {
            if (item.type === 'commandExecution') {
              activity.input = item.command
              activity.output = item.aggregatedOutput
            }
            if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') {
              activity.input = item.arguments
              activity.output = item.error ?? item.result ?? item.contentItems
            }
          }
          if (activity) items.push({ ...base, role: 'activity', text: '', activity })
          if (item?.type === 'fileChange' && item.status === 'completed')
            for (const f of fileChangeList(item.changes)) changes.add(f.path, f.change)
        }
      }
    }
    if (reply && changes.list().length) reply.files = changes.list()
    const lastLead = items.findLast(message => message.role === 'lead' || message.role === 'activity')
    if (lastLead) lastLead.elapsedMs = codexTurnElapsed(turn)
    out.push(...(hideReply ? items.filter(message => message.role !== 'lead' && message.role !== 'activity') : items))
  }
  return out.map(message => {
    if (!message.activity) return message
    const activity = withCodexAgentStates(message.activity, id => {
      const state = subagents.get(id)?.state
      return state === 'started' && !runningChildren.has(id) ? 'interrupted' : state
    })
    return activity === message.activity ? message : {
      ...message, activity: activity.taskId ? { ...activity, status: activity.agentStates?.[activity.taskId] } : activity
    }
  })
}
