// Claude 데스크톱 20.3155.1.0 · Claude Code normal
import type { Message, TranscriptActivity as Activity } from '../../shared/ipc-types'
import { i18n, t } from '../../shared/i18n'
import { claudeToolState } from './claudeToolDisplay'

export const fields = (v: unknown): Record<string, unknown> => v && typeof v === 'object' ? v as Record<string, unknown> : {}
export const str = (v: unknown) => typeof v === 'string' ? v : ''
export const fileName = (path: string) => path.split(/[\\/]/).at(-1) || path
const pathOf = (a: Activity) => str(fields(a.input).file_path) || str(fields(a.input).notebook_path)
const fileKinds = new Set(['Read', 'Edit', 'Write', 'NotebookEdit'])
export function kind(a: Activity) {
  if (a.name === 'MultiEdit') return 'Edit'
  if (a.name === 'web_search') return 'WebSearch'
  if (a.name === 'web_fetch') return 'WebFetch'
  return a.name
}
export const isShell = (name: string) => ['Bash', 'BashTool', 'PowerShell'].includes(name)

export interface ClaudeEntry { id: string; activity: Activity; active: boolean; thinking: Message[] }
export interface ClaudeGroup { claudeRows: ClaudeEntry[][] }

export function groupClaudeActivities(messages: Message[], activeFrom: number, cards = true): (Message | ClaudeGroup)[] {
  const result: (Message | ClaudeGroup)[] = []
  let rows: ClaudeEntry[][] | undefined
  let thinking: Message[] = []
  for (const [index, message] of messages.entries()) {
    if (message.role === 'worker') continue
    const a = message.provider === 'claude' && !message.kind ? message.activity : undefined
    if (a?.type === 'thinking') {
      thinking.push(message)
      continue
    }
    if (!a && message.role === 'lead' && !message.text.trim() && message.provider === 'claude' && !message.files?.length) continue
    if (!a || a.type === 'narration_summary' || a.question || a.taskId && cards || a.mcpAppResourceUri ||
        ['AskUserQuestion', 'ExitPlanMode', 'SendUserFile', 'narration_summary'].includes(a.name)) {
      result.push(...thinking, message)
      thinking = []
      rows = undefined
      continue
    }
    if (!rows) {
      rows = []
      result.push({ claudeRows: rows })
    }
    const row = rows.at(-1)
    const entry = { id: message.id, activity: a, active: index >= activeFrom, thinking }
    thinking = []
    if (row && fileKinds.has(kind(a)) && kind(row[0].activity) === kind(a) && pathOf(a) && pathOf(a) === pathOf(row[0].activity))
      row.push(entry)
    else rows.push([entry])
  }
  return result.concat(thinking)
}

export function entryState({ activity: a, active }: ClaudeEntry) {
  if (a.status === 'awaiting_approval') return active ? 'approval' : 'stopped'
  if (a.status === 'blocked') return 'blocked'
  if (a.status === 'rejected' || a.status === 'cancelled') return 'rejected'
  return claudeToolState(a.status, active)
}

export function groupState(entries: ClaudeEntry[]) {
  const states = entries.map(entryState)
  if (states.includes('approval')) return 'approval'
  if (states.includes('progress')) return 'progress'
  return states.every(state => state === 'failure') ? 'failure' : 'success'
}

export function toolTitle(a: Activity, state: ReturnType<typeof entryState>) {
  const running = state === 'progress'
  const failed = state === 'failure'
  const input = fields(a.input)
  const file = fileName(pathOf(a))
  const description = str(input.description)
  const withTarget = (verb: string, target: string) => [verb, target].filter(Boolean).join(' ')
  if (state === 'approval') return t('chat:claudeNeedsYourInput')
  if (isShell(a.name)) {
    if (description) return description
    const command = str(input.command)
    if (!command) return running ? t('chat:claudeRunning') : t('chat:claudeRan')
    const simple = command.trim().replace(/^(?:cd +[\w./~-]+ *(?:&&|;) *)+/, '')
    if (!/[\r\n;&|]/.test(simple)) {
      if (/^(?:(?:npm|pnpm|yarn|bun) (?:run )?test|vitest run|jest|pytest|python3? -m pytest|go test|cargo test)(?: |$)/.test(simple))
        return running ? t('chat:claudeRunningTests') : t('chat:claudeRanTests')
      if (/^git diff(?: |$)/.test(simple)) return running ? t('chat:claudeReadingTheDiff') : t('chat:claudeReadTheDiff')
      if (/^git log(?: |$)/.test(simple)) return running ? t('chat:claudeReadingTheCommitHistory') : t('chat:claudeReadTheCommitHistory')
      if (/^git status(?: |$)/.test(simple)) return running ? t('chat:claudeCheckingForChanges') : t('chat:claudeCheckedForChanges')
      if (/^ls(?: |$)/.test(simple)) return running ? t('chat:claudeListingFiles') : t('chat:claudeListedFiles')
    }
    return running ? t('chat:claudeRunningACommand') : t('chat:claudeRanACommand')
  }
  switch (kind(a)) {
    case 'Read': return withTarget(failed ? t('chat:claudeFailedToRead') : running ? t('chat:claudeReading') : t('chat:claudeRead'), file)
    case 'Write':
      if (failed) return withTarget(t('chat:claudeFailedToWrite'), file)
      if (fields(a.toolUseResult).staged) return withTarget(t('chat:claudeProposedAChangeTo'), file)
      return withTarget(fields(a.toolUseResult).type === 'update' ? running ? t('chat:claudeUpdating') : t('chat:claudeUpdated')
        : running ? t('chat:claudeWriting') : t('chat:claudeCreated'), file)
    case 'Edit': case 'NotebookEdit':
      return withTarget(failed ? t('chat:claudeFailedToEdit') : fields(a.toolUseResult).staged ? t('chat:claudeProposedAChangeTo')
        : running ? t('chat:claudeEditing') : t('chat:claudeEdited'), file)
    case 'Grep': return withTarget(running ? t('chat:claudeSearching') : t('chat:claudeSearched'), str(input.pattern))
    case 'Glob': return withTarget(running ? t('chat:claudeSearchingFiles') : t('chat:claudeSearchedFiles'), str(input.pattern))
    case 'WebSearch': return withTarget(running ? t('chat:claudeSearchingWeb') : t('chat:claudeSearchedWeb'), str(input.query))
    case 'WebFetch': return withTarget(running ? t('chat:claudeFetching') : t('chat:claudeFetched'), str(input.url).replace(/^https?:\/\//, ''))
    case 'Agent': case 'Task': return withTarget(running ? t('chat:claudeRunningSubagent') : t('chat:claudeRanSubagent'), description || str(input.subagent_type))
    default: {
      const label = a.displayTitle || (a.server ? a.server + '/' + a.name : a.name)
      return running ? t('chat:claudeUsingLabel', { label }) : t('chat:claudeUsedLabel', { label })
    }
  }
}

function category(a: Activity) {
  const result = fields(a.toolUseResult)
  if (fileKinds.has(kind(a)) && result.staged) return 'Proposal'
  if (fileKinds.has(kind(a)) && (result.type === 'delete' || result.edit_mode === 'delete')) return 'Delete'
  if (a.name === 'Write' && result.type === 'update') return 'Edit'
  if (isShell(a.name)) return 'Bash'
  return a.name === 'Task' ? 'Agent' : kind(a)
}

const classified = new Set([...fileKinds, 'Delete', 'Proposal', 'Bash', 'Agent', 'Grep', 'Glob', 'WebSearch', 'WebFetch'])

function phrase(key: string, count: number, failed: boolean): [string, string] | undefined {
  switch (key) {
    case 'Read': return [failed ? t('chat:claudeSummaryTriedToRead') : t('chat:claudeSummaryRead'), count === 1 ? t('chat:claudeFilesSingle') : t('chat:claudeFiles', { count })]
    case 'Write': return [failed ? t('chat:claudeSummaryTriedToWrite') : t('chat:claudeSummaryCreated'), count === 1 ? t('chat:claudeFilesSingle') : t('chat:claudeFiles', { count })]
    case 'NotebookEdit': case 'Edit': return [failed ? t('chat:claudeSummaryTriedToEdit') : t('chat:claudeSummaryEdited'),
      key === 'Edit' ? count === 1 ? t('chat:claudeFilesSingle') : t('chat:claudeFiles', { count }) : count === 1 ? t('chat:claudeNotebooksSingle') : t('chat:claudeNotebooks', { count })]
    case 'Delete': return [t('chat:claudeSummaryDeleted'), count === 1 ? t('chat:claudeFilesSingle') : t('chat:claudeFiles', { count })]
    case 'Proposal': return [t('chat:claudeProposedAChangeTo'), count === 1 ? t('chat:claudeFilesSingle') : t('chat:claudeFiles', { count })]
    case 'Bash': return [failed ? t('chat:claudeSummaryTriedToRun') : t('chat:claudeSummaryRan'), count === 1 ? t('chat:claudeCommandsSingle') : t('chat:claudeCommands', { count })]
    case 'Agent': return [t('chat:claudeSummaryRan'), count === 1 ? t('chat:claudeAgentsSingle') : t('chat:claudeAgents', { count })]
    case 'Grep': case 'Glob': case 'WebSearch': return [failed ? t('chat:claudeSummaryTriedToSearch') : t('chat:claudeSummarySearched'),
      key === 'Grep' ? t('chat:claudeSummaryCode') : key === 'Glob' ? t('chat:claudeSummaryForFiles') : count === 1 ? t('chat:claudeWebSingle') : t('chat:claudeWeb', { count })]
    case 'WebFetch': return [failed ? t('chat:claudeSummaryTriedToFetch') : t('chat:claudeSummaryFetched'), count === 1 ? t('chat:claudePagesSingle') : t('chat:claudePages', { count })]
  }
}

type State = ReturnType<typeof entryState>
type Bucket = { key: string; targets: Map<string, State>; paths: Set<string> }
const list = (items: string[]) => new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(items)

export function groupTitle(entries: ClaudeEntry[]): string {
  if (entries.some(e => entryState(e) === 'approval')) return t('chat:claudeNeedsYourInput')
  const current = entries.findLast(e => entryState(e) === 'progress')
  if (current) return toolTitle(current.activity, 'progress')
  const buckets = new Map<string, Bucket>()
  const other = new Map<string, Bucket>()
  let commits = false, pushes = false, gitCalls = 0
  for (const entry of entries) {
    const a = entry.activity
    const cat = category(a)
    if (cat === 'Bash' && entryState(entry) === 'success') {
      const git = fields(fields(a.toolUseResult).gitOperation)
      const commit = ['committed', 'amended', 'cherry-picked'].includes(str(fields(git.commit).kind))
      const push = typeof fields(git.push).branch === 'string' || typeof fields(git.upload).name === 'string'
      if (commit || push) {
        commits ||= commit
        pushes ||= push
        gitCalls++
        if (!git.pr) continue
      }
    }
    const map = classified.has(cat) ? buckets : other
    const key = map === buckets ? cat : toolTitle(a, 'success')
    const bucket = map.get(key) ?? { key, targets: new Map<string, State>(), paths: new Set<string>() }
    const path = fileKinds.has(kind(a)) ? pathOf(a) : ''
    if (path) bucket.paths.add(path)
    const id = path || entry.id
    const state = entryState(entry)
    if (!bucket.targets.has(id) || !['rejected', 'stopped'].includes(state)) bucket.targets.set(id, state)
    map.set(key, bucket)
  }
  const files = [...buckets.values()].filter(b => b.paths.size)
  const paths = [...new Set(files.flatMap(b => [...b.paths]))]
  const names = paths.map(fileName)
  const named = paths.length <= 2 && new Set(names).size === paths.length
  const same = named && files.length > 1 && files.every(b => b.targets.size === paths.length &&
    b.paths.size === paths.length && [...b.targets.values()].every(s => s === 'success')) &&
    (paths.length === 1 || files.every(b => ['Write', 'Edit'].includes(b.key)))
  const parts: { text: string; count: number }[] = []
  if (gitCalls) parts.push({ count: gitCalls, text: commits ? pushes ? t('chat:claudeCommitPush') : t('chat:claudeCommit') : t('chat:claudePush') })
  const ordered = [...buckets.values()].sort((a, b) => Number(named && b.paths.size > 0) - Number(named && a.paths.size > 0))
  for (const b of [...ordered, ...other.values()]) {
    const count = b.targets.size
    if (same && files.includes(b)) {
      if (b === files[0]) parts.push({ text: list(files.map(f => phrase(f.key, count, false)![0])) + ' ' + list(names), count: count * files.length })
      continue
    }
    const states = [...b.targets.values()]
    const failed = states.filter(s => s === 'failure').length
    const blocked = states.filter(s => s === 'blocked').length
    const stopped = states.filter(s => s === 'stopped' || s === 'rejected').length
    const trouble = [failed && t('chat:claudeFailures', { n: failed }), blocked && t('chat:claudeBlocks', { n: blocked }),
      stopped && (failed ? t('chat:claudeMixedStops', { n: stopped }) : t('chat:claudeStops', { n: stopped }))].filter(Boolean)
    const words = phrase(b.key, count, failed === count)
    const target = named && b.paths.size === count ? list([...b.paths].map(fileName)) : words?.[1]
    const label = words ? words[0] + ' ' + target : count > 1 ? t('chat:claudeTimes', { words: b.key, count }) : b.key
    parts.push({ text: label + (trouble.length ? ' (' + trouble.join(', ') + ')' : ''), count })
  }
  const priority = gitCalls ? 1 : 0
  if (parts.length > 4 + priority) {
    const count = parts.splice(3 + priority).reduce((sum, p) => sum + p.count, 0)
    parts.push({ text: t('chat:claudeMore', { count }), count })
  }
  const title = parts.map(p => p.text).join(', ')
  return title.charAt(0).toUpperCase() + title.slice(1)
}

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
function imageUrl(block: unknown): string {
  const source = fields(fields(block).source)
  return fields(block).type === 'image' && source.type === 'base64' && imageTypes.has(str(source.media_type)) && str(source.data)
    ? `data:${str(source.media_type)};base64,${str(source.data)}` : ''
}
/** 도구 결과의 이미지 블록 */
export const outputImages = (output: unknown): string[] => Array.isArray(output) ? output.map(imageUrl).filter(Boolean) : []

export function contentText(value: unknown): string {
  if (Array.isArray(value)) return value.filter(block => !imageUrl(block)).map(block => fields(block).type === 'text' ? str(fields(block).text) : contentText(block)).join('\n')
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? ''
}

export function shellBody(a: Activity) {
  const command = str(fields(a.input).command)
  const result = fields(a.toolUseResult)
  const structured = !!a.toolUseResult && typeof a.toolUseResult === 'object' && !Array.isArray(a.toolUseResult)
  const interrupted = a.status === 'interrupted' || result.interrupted === true
  let output = contentText(a.output)
  const background = !!result.backgroundTaskId
  const empty = structured && result.stdout === '' && result.stderr === '' && !result.isImage &&
    (!output || (a.shellFacts?.noOutput ? !output.includes('\n') : /^\(\w+ completed with no output\)$/.test(output)))
  let code: number | undefined
  if (!structured && !background && (a.status === 'failed' || interrupted)) {
    const first = /^Exit code ([1-9]\d*)(?:\r?\n|$)/.exec(output)
    const exit = a.shellFacts?.exitCode ?? Number(first?.[1])
    if (Number.isSafeInteger(exit) && exit > 0) {
      if (!(interrupted && exit === 137)) code = exit
      if (first) output = output.slice(first[0].length)
    }
  }
  if (empty) output = ''
  if (background && typeof result.backgroundTaskId === 'string') {
    const notice = output.split('\n').find(line => line.startsWith('Command ') && line.includes('ID: ' + result.backgroundTaskId) && line.includes('Output is being written to:'))
    if (notice) output = output.slice(0, output.indexOf(notice)).trimEnd()
  }
  const path = str(result.persistedOutputPath)
  const preview = path && /^(?:<persisted-output>\r?\n)?Output too large \(([^)\n]+)\)\. Full output saved to: ([^\r\n]+)\r?\n\r?\nPreview \((?:first ([^)\n]+)|[^)\n]+)\):\r?\n/.exec(output)
  const saved = preview && preview[2] === path && (preview[3] || result.stdoutHoldsOutputEnd)
    ? { path, total: preview[1], shown: preview[3] } : undefined
  if (saved && preview) output = output.slice(preview[0].length).replace(/\s*<\/persisted-output>\s*$/, '')
  return { command, scroll: command.length > 300 || command.split('\n').length > 10, code, empty, background, saved, output }
}

export function readBody(a: Activity) {
  const file = fields(fields(a.toolUseResult).file)
  const raw = contentText(a.output)
  const start = file.startLine ?? fields(a.input).offset
  const lines = (str(file.content) || raw).split('\n')
  const numbered = !file.content && lines.every(line => !line || /^\s*\d+(?:→|\t)/.test(line))
  return { path: str(file.filePath) || pathOf(a), start: typeof start === 'number' ? start : undefined,
    text: lines.map(line => numbered ? line.replace(/^\s*\d+(?:→|\t)/, '') : line).join('\n'),
    code: lines.map((line, i) => numbered || typeof start !== 'number' ? line : (start + i) + '\t' + line).join('\n') }
}

export function webBody(a: Activity) {
  const result = fields(a.toolUseResult)
  const links = new Map<string, string>()
  const response: string[] = []
  const add = (item: unknown) => {
    const url = str(fields(item).url)
    if (/^https?:\/\//i.test(url) && URL.canParse(url)) links.set(url, str(fields(item).title) || url)
  }
  if (kind(a) === 'WebFetch' && a.status === 'completed') add(a.input)
  const results = Array.isArray(result.results) ? result.results : Array.isArray(a.output) ? a.output : []
  for (const row of results) {
    const items = fields(row).content
    if (Array.isArray(items)) items.forEach(add)
    else if (typeof row === 'string' || fields(row).type === 'text') response.push(str(row) || str(fields(row).text))
    else add(row)
  }
  return { links: [...links], text: str(result.result) || response.join('\n') || contentText(a.output) }
}

// 공식 패치가 없는 두 텍스트에만 적용한다. Myers의 편집 거리 상한을 넘으면 두 원문을 나눠 표시한다.
function linePatch(before: string[], after: string[]) {
  const limit = 1000
  if (Math.abs(before.length - after.length) > limit) return
  const offset = limit + 1
  const frontier = new Int32Array(2 * limit + 3)
  const trace: Int32Array[] = []
  const down = (d: number, k: number, v: Int32Array) =>
    k === -d || k !== d && v[offset + k - 1] < v[offset + k + 1]
  for (let d = 0; d <= limit; d++) {
    trace.push(frontier.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = down(d, k, frontier) ? frontier[offset + k + 1] : frontier[offset + k - 1] + 1
      let y = x - k
      while (x < before.length && y < after.length && before[x] === after[y]) { x++; y++ }
      frontier[offset + k] = x
      if (x !== before.length || y !== after.length) continue
      const patch: string[] = []
      for (let step = d; step > 0; step--) {
        const v = trace[step]
        const insert = down(step, x - y, v)
        const previous = v[offset + x - y + (insert ? 1 : -1)]
        while (x > previous + (insert ? 0 : 1)) { patch.push(' ' + before[--x]); y-- }
        patch.push(insert ? '+' + after[--y] : '-' + before[--x])
      }
      while (x > 0) patch.push(' ' + before[--x])
      return patch.reverse().join('\n')
    }
  }
}

type Diff = NonNullable<Activity['diffs']>[number]
export interface ClaudeDiff { diffs: Diff[]; split?: { before: string; after: string } }
const cachedDiffs = new WeakMap<Activity, ClaudeDiff>()

export function displayDiff(a: Activity): ClaudeDiff {
  const cached = cachedDiffs.get(a)
  if (cached) return cached
  if (a.diffs?.length) return { diffs: a.diffs }
  const input = fields(a.input)
  const path = pathOf(a)
  if (!path || !fileKinds.has(kind(a)) || a.name === 'Read') return { diffs: [] }
  let before = '', after = ''
  if (a.name === 'Write') {
    before = str(fields(a.toolUseResult).originalFile)
    after = str(input.content)
    if (!before && fields(a.toolUseResult).type === 'update') return { diffs: [] }
  } else if (a.name === 'NotebookEdit') {
    before = str(fields(a.toolUseResult).old_source)
    after = input.edit_mode === 'delete' ? '' : str(input.new_source)
  } else {
    const edits = Array.isArray(input.edits) ? input.edits.map(fields) : [input]
    before = edits.map(edit => str(edit.old_string)).join('\n…\n')
    after = edits.map(edit => str(edit.new_string)).join('\n…\n')
  }
  if (before === after) return { diffs: [] }
  const lines = (text: string) => text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const patch = before && after ? linePatch(lines(before), lines(after)) : undefined
  const view: ClaudeDiff = patch !== undefined ? { diffs: [{ path, format: 'patch', text: patch }] } : {
    diffs: [...(before ? [{ path, format: 'deleted' as const, text: before }] : []),
      ...(after ? [{ path, format: 'added' as const, text: after }] : [])],
    ...(before && after ? { split: { before, after } } : {})
  }
  cachedDiffs.set(a, view)
  return view
}
