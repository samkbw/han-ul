// 기준: Codex 데스크톱 앱 26.1218.6710.0. 묶음·집계·접힘·제목 규칙만 두고, 화면은 components/CodexActivity.tsx가 그린다.
import { i18n, t } from '../../shared/i18n'
import type { Message } from '../../shared/ipc-types'
import type { ClaudeGroup } from './claudeActivities'

type Activity = NonNullable<Message['activity']>

// ── 명령 해석 ──────────────────────────────────────────────

export type CodexAction =
  | { type: 'read'; command: string; name: string; path?: string }
  | { type: 'search'; command: string; query?: string; path?: string }
  | { type: 'listFiles'; command: string; path?: string }
  | { type: 'unknown'; command: string }

/** 셸 문장을 낱말로 나눈다. 따옴표가 닫히지 않으면 undefined */
export function shellWords(text: string): string[] | undefined {
  const words: string[] = []
  let word: string | undefined
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quote === "'") {
      if (char === quote) quote = ''
      else word += char
    } else if (char === '\\' && i + 1 < text.length && (!quote || '"\\$`'.includes(text[i + 1]))) word = (word ?? '') + text[++i]
    else if (quote) {
      if (char === quote) quote = ''
      else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      word ??= ''
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word)
      word = undefined
    } else word = (word ?? '') + char
  }
  if (quote) return
  if (word !== undefined) words.push(word)
  return words
}

const SHELL = /(?:^|[/\\])(?:bash|dash|fish|ksh|sh|zsh|pwsh|powershell|cmd)(?:\.exe)?$/i
const SHELL_COMMAND = /^(?:-[a-z]*c[a-z]*|--command|\/c)$/i

/** `bash -lc "…"`처럼 셸이 감싼 명령의 속 명령 */
function innerCommand(command: string): string | undefined {
  let current = command
  for (;;) {
    const words = shellWords(current)
    if (!words) return
    let shell = 0
    while (words[shell] === 'env' || /^[A-Z_]\w*=\S+$/i.test(words[shell] ?? '')) shell++
    if (!SHELL.test(words[shell] ?? '')) return current
    const option = words.findIndex((word, index) => index > shell && SHELL_COMMAND.test(word))
    if (option < 0 || words[option + 1] === undefined) return current
    current = words[option + 1]
  }
}

function parseAction(value: unknown): CodexAction | undefined {
  if (!value || typeof value !== 'object') return
  const action = value as Record<string, unknown>
  const text = (key: string) => typeof action[key] === 'string' && action[key] ? action[key] as string : undefined
  const command = text('command') ?? ''
  if (action.type === 'read') return { type: 'read', command, name: text('name') ?? text('path') ?? '', path: text('path') }
  if (action.type === 'search') return { type: 'search', command, query: text('query'), path: text('path') }
  if (action.type === 'listFiles') return { type: 'listFiles', command, path: text('path') }
  return { type: 'unknown', command }
}

/** 명령 하나를 보일 항목으로 나눈다. 실제로 무엇이 실행됐는지 알 수 없는 복합 명령은 원래 명령 하나로 둔다 */
export function commandParts(activity: Activity, interrupted = false): CodexAction[] {
  const command = activity.command ?? ''
  const original: CodexAction[] = [{ type: 'unknown', command }]
  const actions = (activity.commandActions ?? []).flatMap(action => parseAction(action) ?? [])
  if (activity.status === 'declined' || !actions.length) return original
  if (actions[0].type === 'unknown' || !/&&|\|\|/.test(command)) return actions
  const inner = innerCommand(command)?.trim()
  if (inner === undefined) return original
  if (actions.length === 1 && inner !== actions[0].command && inner.startsWith(actions[0].command)) return actions
  const bare = inner.replace(/\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, part => '_'.repeat(part.length))
  const separated = /[;\n]\s*\S/.test(bare.replace(/&&\s+/g, '&& '))
  if (bare.includes('||') || bare.includes('&&') && (separated || activity.status === 'failed' || interrupted)) return original
  return actions
}

// ── 항목 ──────────────────────────────────────────────────

export type CodexState = 'running' | 'background' | 'interrupted' | 'failed' | 'declined' | 'done'

export interface CodexEntry {
  id: string
  message: Message
  activity: Activity
  /** 명령일 때만 */
  action?: CodexAction
  state: CodexState
}

function activityState(activity: Activity, turn?: CodexTurn): CodexState {
  if (activity.status === 'inProgress') {
    if (turn?.state === 'working' || turn?.state === 'answering') return 'running'
    return turn?.state === 'finished' ? 'background' : 'interrupted'
  }
  if (activity.status === 'interrupted') return 'interrupted'
  if (activity.status === 'declined') return 'declined'
  return activity.status === 'failed' || activity.exitCode !== undefined && activity.exitCode !== 0 ? 'failed' : 'done'
}

export function codexEntries(message: Message, turn?: CodexTurn): CodexEntry[] {
  const activity = message.activity
  if (!activity) return []
  const state = activityState(activity, turn)
  if (activity.type !== 'commandExecution') return [{ id: message.id, message, activity, state }]
  const parts = commandParts(activity, state === 'interrupted')
  return parts.map((action, index) => ({ id: parts.length > 1 ? `${message.id}:${index}` : message.id, message, activity, action, state }))
}

const APPROVAL_DISABLED = 'MCP tool call requires approval, but approval policy is never'
const mcpStandalone = (activity: Activity) => !!activity.mcpAppResourceUri ||
  (activity.error as { message?: unknown } | undefined)?.message === APPROVAL_DISABLED

/** 묶음에 들어가는지, 묶음과 따로인 사진인지, 홀로 보이는지 */
function placement(activity: Activity): 'join' | 'image' | 'alone' | 'hidden' {
  switch (activity.type) {
    case 'commandExecution': case 'fileChange': case 'dynamicToolCall': return 'join'
    case 'webSearch': return webSearchDetail(activity) ? 'join' : 'hidden'
    case 'mcpToolCall': return mcpStandalone(activity) ? 'alone' : 'join'
    case 'imageView': return 'image'
    default: return 'alone'
  }
}

const outsideFold = (activity: Activity) => activity.type === 'subAgentActivity' || activity.type === 'collabAgentToolCall' ||
  activity.type === 'functionCallOutput' || activity.type === 'imageGeneration' || activity.type === 'mcpToolCall' && mcpStandalone(activity)

// ── 턴 접힘 ────────────────────────────────────────────────

export interface CodexTurn {
  /** 첫 질문 다음 항목의 ID. 접힘 제목이 놓이는 자리이자 펼침 상태의 열쇠 */
  id: string
  state: 'working' | 'answering' | 'finished' | 'interrupted'
  /** 접힘 제목 아래로 들어가는 메시지. 비어 있으면 제목도 없다 */
  folded: ReadonlySet<string>
  startedAt: number
  elapsedMs?: number
}

const hasReply = (message: Message) => message.role === 'lead' && !message.activity && !!message.text.trim()

function foldedMessages(messages: Message[]): Set<string> {
  const folded = new Set<string>()
  let readable: string | undefined
  for (const message of messages) {
    if (message.role === 'user') readable = undefined
    else if (message.activity) {
      if (!outsideFold(message.activity)) folded.add(message.id)
    } else if (hasReply(message)) {
      if (message.phase === 'commentary' && readable) folded.add(message.id)
      else {
        if (readable) folded.add(readable)
        readable = message.id
      }
    }
  }
  return folded
}

function buildTurn(messages: Message[], live: boolean): CodexTurn | undefined {
  const first = messages.find(message => message.role !== 'user')
  if (!first) return
  const end = messages.at(-1)!
  const answer = messages.findLast(message => message.activity || hasReply(message))
  const state = end.turnStatus ? end.turnStatus === 'interrupted' ? 'interrupted' : 'finished'
    : !live ? 'interrupted' : answer && hasReply(answer) && answer.phase === 'final_answer' ? 'answering' : 'working'
  return {
    id: first.id, state, startedAt: messages[0].createdAt,
    ...(end.elapsedMs !== undefined ? { elapsedMs: end.elapsedMs } : {}),
    folded: state === 'finished' || state === 'answering' ? foldedMessages(messages) : new Set()
  }
}

/** 메시지 ID별 Codex 턴. 턴의 끝은 공식 turn.status가 붙은 마지막 항목이다 */
export function codexTurns(timeline: Message[], active: boolean): Map<string, CodexTurn> {
  const turns = new Map<string, CodexTurn>()
  let open: Message[] = []
  const close = (live = false) => {
    const turn = buildTurn(open, live)
    if (turn) for (const message of open) turns.set(message.id, turn)
    open = []
  }
  for (const message of timeline) {
    if (message.role === 'worker') continue
    if (message.provider === 'claude' || message.kind === 'lead_change') { close(); continue }
    open.push(message)
    if (message.turnStatus) close()
  }
  close(active)
  return turns
}

export function turnTitle(turn: CodexTurn, now: number): string {
  if (turn.state !== 'answering') return turn.elapsedMs === undefined ? t('chat:codexWorked') : t('chat:workedFor', { duration: turnDuration(turn.elapsedMs) })
  const elapsed = now - turn.startedAt
  return elapsed >= 1000 ? t('chat:codexWorkingFor', { duration: turnDuration(elapsed) }) : t('chat:codexWorking')
}

// ── 줄 구성 ────────────────────────────────────────────────

export type CodexRow =
  | { kind: 'message'; message: Message; turn?: CodexTurn }
  | { kind: 'turn'; turn: CodexTurn; open: boolean }
  | { kind: 'elapsed'; id: string; elapsedMs: number }
  /** live: 진행 중인 턴의 마지막 작업 구간이라 뒤에 도구가 더 이어질 수 있다 */
  | { kind: 'group'; id: string; entries: CodexEntry[]; turn?: CodexTurn; live?: boolean }
  | { kind: 'images'; id: string; messages: Message[] }

export function codexRows(items: (Message | ClaudeGroup)[], turns: ReadonlyMap<string, CodexTurn>, isOpen: (turn: CodexTurn) => boolean): (CodexRow | ClaudeGroup)[] {
  const rows: (CodexRow | ClaudeGroup)[] = []
  const headed = new Set<CodexTurn>()
  let group: Extract<CodexRow, { kind: 'group' }> | undefined
  let images: Extract<CodexRow, { kind: 'images' }> | undefined
  for (const item of items) {
    if ('claudeRows' in item || item.provider === 'claude') {
      group = images = undefined
      rows.push('claudeRows' in item ? item : { kind: 'message', message: item })
      continue
    }
    const message = item
    const turn = turns.get(message.id)
    if (message.role === 'user') group = images = undefined
    if (turn?.folded.size && message.role !== 'user' && !headed.has(turn)) {
      headed.add(turn)
      rows.push({ kind: 'turn', turn, open: isOpen(turn) })
    }
    const place = message.activity ? placement(message.activity) : 'alone'
    // 접힘 제목이 없는 턴(중단 등)은 걸린 시간만 한 줄로 보인다. 이어지는 묶음은 가르지 않는다
    if (message.elapsedMs !== undefined && !turn?.folded.size) {
      const row: CodexRow = { kind: 'elapsed', id: `elapsed:${message.id}`, elapsedMs: message.elapsedMs }
      if (place === 'join' && group) rows.splice(rows.indexOf(group), 0, row)
      else rows.push(row)
    }
    if (turn?.folded.has(message.id) && !isOpen(turn)) continue
    if (place === 'hidden') continue
    if (place === 'image') {
      if (images) images.messages.push(message)
      else rows.push(images = { kind: 'images', id: message.id, messages: [message] })
    } else if (place === 'join') {
      const entries = codexEntries(message, turn)
      if (group) group.entries.push(...entries)
      else rows.push(group = { kind: 'group', id: message.id, entries, turn })
    } else {
      // 글이 아직 없는 답변은 화면에 없으므로 묶음을 끊지 않는다
      // 진행 중인 압축도 묶음을 끊지 않는다. 끝나면 끊는다
      const compacting = message.activity?.type === 'contextCompaction' && message.activity.status === 'inProgress'
      if (!compacting && (message.activity || message.role !== 'lead' || message.text.trim())) group = undefined
      rows.push({ kind: 'message', message, turn })
    }
  }
  if (group?.turn?.state === 'working') group.live = true
  return rows
}

const exploration = (entry: CodexEntry) => !!entry.action && entry.action.type !== 'unknown'

/** 항목이 하나뿐이면 묶음 제목 없이 그 항목의 제목으로 보인다. 읽기·검색·목록은 하나여도 묶음이다 */
export function singleEntry(entries: CodexEntry[]): CodexEntry | undefined {
  const [entry] = entries
  return entries.length === 1 && !exploration(entry) ? entry : undefined
}

/** 상세 안에서 연달아 성공한 같은 명령을 한 줄로 모은다. 사용자가 펼친 명령은 따로 둔다 */
export function repeatedCommands(entries: CodexEntry[], expanded: (entry: CodexEntry) => boolean): CodexEntry[][] {
  const runs: CodexEntry[][] = []
  const key = (entry: CodexEntry) => entry.action?.type === 'unknown' && entry.state === 'done' && entry.activity.exitCode === 0 && !expanded(entry)
    ? JSON.stringify([entry.activity.cwd, entry.activity.command, entry.action.command]) : undefined
  for (const entry of entries) {
    const last = runs.at(-1)
    const current = key(entry)
    if (last && current !== undefined && current === key(last[0])) last.push(entry)
    else runs.push([entry])
  }
  return runs
}

// ── 집계 문구 ──────────────────────────────────────────────

function fullPath(cwd: string | undefined, file: string): string {
  const parts: string[] = []
  const joined = /^(?:[a-z]:)?[\\/]/i.test(file) || !cwd ? file : `${cwd}/${file}`
  for (const part of joined.replace(/\\/g, '/').split('/')) {
    if (part === '..' && parts.length > 1) parts.pop()
    else if (part !== '.' && (part || !parts.length)) parts.push(part)
  }
  return parts.join('/')
}

const fileName = (file: string) => file.split(/[\\/]/).at(-1) || file

/** 스킬 정의 파일(SKILL.md) 읽기면 스킬 이름 */
function skillName(entry: CodexEntry): string | undefined {
  if (entry.action?.type !== 'read') return
  const path = fullPath(entry.activity.cwd, entry.action.path ?? entry.action.name)
  return (/(?:^|\/)\.(?:codex|agents)\/skills\/(?:\.system\/|_import\/)?([^/]+)\/SKILL\.md$/.exec(path) ?? /(?:^|\/)plugins\/.+\/skills\/([^/]+)\/SKILL\.md$/.exec(path))?.[1]
}

/** 외부 주소를 읽기만 한 curl은 웹 검색으로 센다 */
function fetchesWeb(entry: CodexEntry): boolean {
  if (entry.action?.type !== 'unknown' || entry.activity.exitCode !== 0) return false
  const words = shellWords(innerCommand(entry.action.command) ?? '')
  if (!words || words[0] !== 'curl') return false
  if (words.some((word, index) => /^(?:--data|--json|--form|--upload-file|-[dFT])/.test(word) ||
    /^(?:-X|--request)=?(?:POST|PUT|PATCH|DELETE)$/i.test(word) || /^(?:-X|--request)$/.test(word) && /^(?:POST|PUT|PATCH|DELETE)$/i.test(words[index + 1] ?? ''))) return false
  return words.some(word => /^https?:\/\//i.test(word) && !/^https?:\/\/(?:localhost|127\.)/i.test(word))
}

function listText(parts: string[], type: 'unit' | 'conjunction'): string {
  return new Intl.ListFormat(i18n.language, { type }).format(parts)
}

export function groupSummary(entries: CodexEntry[]): string {
  const sources = new Set<string>()
  const skills = new Set<string>()
  const reads = new Set<string>()
  const changed = new Set<string>()
  const stopped = new Set<string>()
  let unnamedCalls = 0, searches = 0, lists = 0, commands = 0, webSearches = 0, tools = 0
  for (const entry of entries) {
    const { activity, action } = entry
    if (action?.type === 'read') {
      if (skillName(entry)) skills.add(fullPath(activity.cwd, action.path ?? action.name))
      else reads.add(fullPath(activity.cwd, action.path ?? action.name))
    } else if (action?.type === 'search') searches++
    else if (action?.type === 'listFiles') lists++
    else if (action) fetchesWeb(entry) ? webSearches++ : commands++
    else if (activity.type === 'fileChange') for (const { path, change } of activity.changes ?? [])
      (entry.state === 'interrupted' && change === 'create' ? stopped : changed).add(path)
    else if (activity.type === 'webSearch') webSearches++
    else if (activity.type === 'mcpToolCall') {
      const source = activity.appName ?? activity.server
      if (source) sources.add(source)
      else unnamedCalls++
    } else tools++
  }
  const parts = [
    sources.size && t(sources.size === 1 ? 'chat:codexUsedSource' : 'chat:codexUsedSources', { sources: listText([...sources], 'conjunction') }),
    skills.size && (skills.size === 1 ? t('chat:codexLoadedTool') : t('chat:codexLoadedTools', { number: skills.size })),
    unnamedCalls && calledTools(unnamedCalls),
    changed.size && (changed.size === 1 ? t('chat:codexEditedOne') : t('chat:codexEditedMany', { number: changed.size })),
    stopped.size && (stopped.size === 1 ? t('chat:codexStoppedCreatingOne') : t('chat:codexStoppedCreatingMany', { number: stopped.size })),
    reads.size && (reads.size === 1 ? t('chat:codexReadOne') : t('chat:codexReadMany', { number: reads.size })),
    searches && (searches === 1 ? t('chat:codexSearchedOnce') : t('chat:codexSearchedTimes', { number: searches })),
    lists && (lists === 1 ? t('chat:codexListedOnce') : t('chat:codexListedTimes', { number: lists })),
    commands && (commands === 1 ? t('chat:codexRanOne') : t('chat:codexRanMany', { number: commands })),
    webSearches && (webSearches === 1 ? t('chat:codexWebOnce') : t('chat:codexWebTimes', { number: webSearches })),
    tools && calledTools(tools)
  ].filter(part => typeof part === 'string')
  if (!parts.length) return t('chat:codexWorked')
  return listText(i18n.language.startsWith('en') ? parts.map((part, index) => index ? part[0].toLowerCase() + part.slice(1) : part) : parts, 'unit')
}

const calledTools = (count: number) => count === 1 ? t('chat:codexCalledOnce') : t('chat:codexCalledTimes', { number: count })

/** 도구 사이에 멈춘 묶음이 생각 문구로 바뀌기까지의 시간(공식 값). 읽기·검색·목록은 그 제목을 유지한다 */
export function thinkingDelay(entries: CodexEntry[], live = false): number | undefined {
  const last = entries.at(-1)!
  if (!live || exploration(last) || entries.some(entry => entry.state === 'running')) return
  return last.action && last.state === 'done' ? 1000 : 5000
}

export function groupTitle(entries: CodexEntry[], live = false): string {
  let running = entries.findLast(entry => entry.state === 'running')
  if (!running) {
    if (!live) return groupSummary(entries)
    // 도구가 끝나도 구간이 이어지는 동안은 직전 제목을 남긴다
    const last = entries.at(-1)!
    if (last.action?.type === 'unknown' && last.state === 'done') return commandTitle(last, { grouped: true })
    running = { ...last, state: 'running' }
  }
  if (running.activity.type === 'fileChange') return t('chat:codexEditing')
  if (running.action?.type !== 'unknown') return entryTitle(running)
  const commands = entries.filter(entry => entry.action?.type === 'unknown').length
  return commands === 1 ? t('chat:codexRunningOne') : t('chat:codexRunningMany', { number: commands })
}

// ── 항목 제목 ──────────────────────────────────────────────

function durationText(ms: number, trimZero: boolean): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const units: [string, number][] = [['day', Math.floor(seconds / 86400)], ['hour', Math.floor(seconds / 3600) % 24], ['minute', Math.floor(seconds / 60) % 60], ['second', seconds % 60]]
  const first = units.findIndex(([, value]) => value)
  const shown = first < 0 ? units.slice(-1) : units.slice(first).filter(([, value]) => value || !trimZero)
  return shown.map(([unit, value]) => new Intl.NumberFormat(i18n.language, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value)).join(' ')
}

export const turnDuration = (ms: number): string => durationText(ms, true)
/** 1초가 안 되면 시간을 붙이지 않는다 */
export const commandDuration = (ms: number | undefined): string | undefined => ms === undefined || ms < 1000 ? undefined : durationText(ms, false)

export function commandLabel(command: string): string {
  const text = command.trim()
  return text.length > 500 ? `${text.slice(0, 499)}…` : text
}

export function commandTitle(entry: CodexEntry, { grouped, expanded = false, now }: { grouped: boolean; expanded?: boolean; now?: number }): string {
  const { activity, state } = entry
  const command = commandLabel(entry.action?.command ?? '')
  const duration = commandDuration(state === 'running' ? activity.startedAtMs === undefined || now === undefined ? undefined : now - activity.startedAtMs : activity.durationMs)
  if (grouped && state === 'declined') return command ? t('chat:codexDeclinedCommand', { command }) : t('chat:codexDeclined')
  if (grouped && state === 'failed') return command ? t('chat:codexFailedCommand', { command }) : t('chat:codexFailed')
  if (state === 'running') {
    if (command && !expanded) return duration ? t('chat:codexRunningCommandFor', { command, duration }) : t('chat:codexRunningCommand', { command })
    return duration ? t('chat:codexRunningFor', { duration }) : t('chat:codexRunningOne')
  }
  if (state === 'background') return command ? t('chat:codexBackgroundCommand', { command }) : t('chat:codexBackground')
  const named = command && (grouped || !expanded)
  if (state === 'interrupted') return named
    ? duration ? t('chat:codexStoppedCommandAfter', { command, duration }) : t('chat:codexStoppedCommand', { command })
    : duration ? t('chat:codexStoppedAfter', { duration }) : t('chat:codexStopped')
  return named
    ? duration ? t('chat:codexRanCommandIn', { command, duration }) : t('chat:codexRanCommand', { command })
    : duration ? t('chat:codexRanIn', { duration }) : t('chat:codexRan')
}

export function repeatedTitle(entries: CodexEntry[]): string {
  return t('chat:codexRepeated', { command: commandLabel(entries[0].action?.command ?? ''), number: entries.length })
}

export function webSearchDetail(activity: Activity): string {
  const action = (activity.action ?? {}) as Record<string, unknown>
  const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
  const queries = Array.isArray(action.queries) ? action.queries.map(text).filter(Boolean) : []
  const detail = action.type === 'search' ? text(action.query) || (queries.length > 1 ? `${queries[0]} ...` : queries[0])
    : action.type === 'openPage' ? text(action.url)
      : action.type === 'findInPage' ? text(action.pattern) && text(action.url) ? `'${text(action.pattern)}' in ${text(action.url)}` : text(action.url) : ''
  return detail || text(activity.query)
}

export function changeTitle({ state }: CodexEntry, { path, change }: NonNullable<Activity['changes']>[number]): string {
  const name = fileName(path)
  if (state === 'failed' || state === 'declined') return t('chat:codexPatchRejected', { name })
  if (state === 'running') return t(change === 'create' ? 'chat:codexCreatingFile' : change === 'delete' ? 'chat:codexDeletingFile' : 'chat:codexEditingFile', { name })
  if (state === 'interrupted') return t(change === 'create' ? 'chat:codexStoppedCreatingFile' : change === 'delete' ? 'chat:codexStoppedDeletingFile' : 'chat:codexStoppedEditingFile', { name })
  return t(change === 'create' ? 'chat:codexCreatedFile' : change === 'delete' ? 'chat:codexDeletedFile' : 'chat:codexEditedFile', { name })
}

/** 표시 제목이 없는 도구는 이름을 문장처럼 읽히게 바꾼다 */
function readableName(name: string): string {
  const words = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').split(/[\s_-]+/).filter(Boolean).join(' ').toLowerCase()
  return words ? words[0].toUpperCase() + words.slice(1) : name
}

/** 명령 원문을 펼칠 수 있는 항목(unknown 명령)은 commandTitle을 쓴다 */
export function entryTitle(entry: CodexEntry): string {
  const { activity, action } = entry
  const running = entry.state === 'running'
  if (action?.type === 'read') {
    const skill = skillName(entry)
    if (running) return skill ? t('chat:codexReadingSkill', { name: skill }) : t('chat:codexReading', { target: action.name })
    return skill ? t('chat:codexReadSkill', { name: skill }) : t('chat:codexReadPath', { path: action.name })
  }
  const folder = action?.type !== 'unknown' && action?.path ? fileName(action.path.replace(/[\\/]+$/, '')) : ''
  if (action?.type === 'listFiles') return running ? folder ? t('chat:codexListingFolder', { folder }) : t('chat:codexListing') : action.path ? t('chat:codexListedPath', { path: action.path }) : t('chat:codexListed')
  if (action?.type === 'search') {
    if (running) return action.query ? t('chat:codexSearchingQuery', { query: action.query })
      : folder ? t('chat:codexSearchingFolder', { folder }) : t('chat:codexSearching')
    if (!action.query) return t('chat:codexSearchedFiles')
    return action.path ? t('chat:codexSearchedPath', { query: action.query, path: action.path }) : t('chat:codexSearchedQuery', { query: action.query })
  }
  switch (activity.type) {
    case 'fileChange':
      if (activity.changes?.length === 1) return changeTitle(entry, activity.changes[0])
      return running ? t('chat:codexEditing') : groupSummary([entry])
    case 'webSearch': return t(running ? 'chat:codexWebSearching' : 'chat:codexWebSearched', { detail: webSearchDetail(activity) })
    case 'mcpToolCall': case 'dynamicToolCall': {
      const titles = activity.toolTitles
      // 성공 문구는 끝난 호출에만 쓴다
      return activity.displayTitle ?? (running ? titles?.invoking : entry.state === 'done' ? titles?.invoked : undefined) ?? titles?.title ?? readableName(activity.name)
    }
    default: return activity.name
  }
}

/** 펼친 명령 아래에 적는 결과. 실행 중에는 비운다 */
export function commandResult(entry: CodexEntry): { text: string; success?: boolean } | undefined {
  const { state, activity } = entry
  if (state === 'running' || state === 'background') return
  if (state === 'interrupted') return { text: t('chat:codexResultStopped') }
  if (activity.exitCode === 0) return { text: t('chat:codexResultSuccess'), success: true }
  return { text: activity.exitCode === undefined ? t('chat:codexResultUnknown') : t('chat:codexResultCode', { code: activity.exitCode }) }
}
