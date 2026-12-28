import { t } from '../../../shared/i18n'
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'
import type { Message } from '@shared/ipc-types'
import {
  changeTitle, commandResult, commandTitle, entryTitle, groupTitle, repeatedCommands, repeatedTitle, singleEntry, thinkingDelay, turnDuration, turnTitle,
  type CodexEntry, type CodexRow, type CodexTurn
} from '../codexActivities'
import { formatElapsed } from '../progress'
import { CopyButton } from './CopyButton'
import { activityDiffFiles } from './ProgressCards'
import { ImagePreview } from './SentFiles'
import { useWorkerClock } from './WorkerTabs'
import './codexActivity.css'

type Activity = NonNullable<Message['activity']>

/** 사용자가 펼치거나 접은 선택. 대화를 다시 읽어도 항목 ID가 같으므로 그대로 이어진다 */
export interface CodexExpansion {
  isOpen: (key: string) => boolean
  isTurnOpen: (turn: CodexTurn) => boolean
  toggle: (key: string, turn?: CodexTurn) => void
  toggleTurn: (turn: CodexTurn) => void
}

/** 대화를 옮겨 다녀도 남고, 앱을 끄면 사라진다 */
const expansionChoices = new Map<string, Map<string, boolean>>()

export function useCodexExpansion(scope = ''): CodexExpansion {
  const [version, changed] = useReducer((n: number) => n + 1, 0)
  return useMemo(() => {
    const choices = expansionChoices.get(scope) ?? new Map<string, boolean>()
    const set = (key: string, open: boolean) => {
      expansionChoices.set(scope, choices.set(key, open))
      changed()
    }
    const isOpen = (key: string) => choices.get(key) ?? false
    // 턴의 작업을 하나라도 펼쳐 본 적이 있으면 턴이 끝나도 접지 않는다
    const isTurnOpen = (turn: CodexTurn) => choices.get(`turn:${turn.id}`) ?? isOpen(`used:${turn.id}`)
    return {
      isOpen, isTurnOpen,
      toggle: (key, turn) => {
        if (turn && !isOpen(key)) set(`used:${turn.id}`, true)
        set(key, !isOpen(key))
      },
      toggleTurn: turn => set(`turn:${turn.id}`, !isTurnOpen(turn))
    }
    // version: 저장한 선택이 바뀌면 새 객체를 돌려줘 대화를 다시 그린다
  }, [scope, version])
}

function Disclosure({ title, open, onToggle, running, children, className = '' }: {
  title: ReactNode; open: boolean; onToggle: () => void; running?: boolean; children: ReactNode; className?: string
}) {
  return <div className={`chat-activity codex-activity ${className}`}>
    <button type="button" className="codex-summary" aria-expanded={open} onClick={onToggle}>
      <span className="codex-title" role={running ? 'status' : undefined}>{title}</span><span className="codex-chevron" aria-hidden="true" />
    </button>
    {open && children}
  </div>
}

export function CodexTurnHeader({ turn, open, onToggle }: { turn: CodexTurn; open: boolean; onToggle: () => void }) {
  const now = useWorkerClock(turn.state === 'answering')
  return <Disclosure className="codex-turn" title={turnTitle(turn, now)} open={open} onToggle={onToggle}>{null}</Disclosure>
}

export function CodexElapsed({ elapsedMs }: { elapsedMs: number }) {
  return <div className="chat-lead-elapsed">{t('chat:workedFor', { duration: turnDuration(elapsedMs) })}</div>
}

export function CodexGroup({ row, expansion }: { row: Extract<CodexRow, { kind: 'group' }>; expansion: CodexExpansion }) {
  const single = singleEntry(row.entries)
  const delay = single ? undefined : thinkingDelay(row.entries, row.live)
  const last = row.entries.at(-1)!.id
  const [thinkingAfter, setThinkingAfter] = useState<string>()
  useEffect(() => {
    if (delay === undefined) return
    const timer = setTimeout(() => setThinkingAfter(last), delay)
    return () => clearTimeout(timer)
  }, [delay, last])
  if (single) return <CodexItem entry={single} turn={row.turn} expansion={expansion} grouped={false} />
  const key = `group:${row.id}`
  const open = expansion.isOpen(key)
  return <Disclosure title={delay !== undefined && thinkingAfter === last ? t('chat:codexThinking') : groupTitle(row.entries, row.live)} open={open} running={row.entries.some(entry => entry.state === 'running')} onToggle={() => expansion.toggle(key, row.turn)}>
    <div className="codex-group">
      {repeatedCommands(row.entries, entry => expansion.isOpen(`command:${entry.id}`)).map(entries => entries.length > 1
        ? <RepeatedCommands key={entries[0].id} entries={entries} turn={row.turn} expansion={expansion} />
        : <CodexItem key={entries[0].id} entry={entries[0]} turn={row.turn} expansion={expansion} grouped />)}
    </div>
  </Disclosure>
}

function RepeatedCommands({ entries, turn, expansion }: { entries: CodexEntry[]; turn?: CodexTurn; expansion: CodexExpansion }) {
  const key = `repeat:${entries[0].id}`
  return <Disclosure title={repeatedTitle(entries)} open={expansion.isOpen(key)} onToggle={() => expansion.toggle(key, turn)}>
    <div className="codex-group">{entries.map(entry => <CodexItem key={entry.id} entry={entry} turn={turn} expansion={expansion} grouped />)}</div>
  </Disclosure>
}

export function CodexItem({ entry, turn, expansion, grouped }: { entry: CodexEntry; turn?: CodexTurn; expansion: CodexExpansion; grouped: boolean }) {
  const running = entry.state === 'running'
  const now = useWorkerClock(running && entry.activity.startedAtMs !== undefined)
  const command = entry.action?.type === 'unknown'
  const key = `${command ? 'command' : 'item'}:${entry.id}`
  const open = expansion.isOpen(key)
  const changes = entry.activity.type === 'fileChange' ? entry.activity.changes ?? [] : []
  if (changes.length === 1) return <FileChange entry={entry} change={changes[0]} open={open} onToggle={() => expansion.toggle(key, turn)} />
  const title = command ? commandTitle(entry, { grouped, expanded: open, now }) : entryTitle(entry)
  const body = command ? <ShellBody entry={entry} /> : changes.length ? <div className="codex-group">{changes.map((change, index) => {
    const file = `file:${entry.id}:${index}`
    return <FileChange key={index} entry={entry} change={change} open={expansion.isOpen(file)} onToggle={() => expansion.toggle(file, turn)} />
  })}</div> : toolBody(entry)
  if (!body) return <div className="chat-activity codex-activity" role={running ? 'status' : undefined}>{title}</div>
  return <Disclosure title={title} open={open} running={running} onToggle={() => expansion.toggle(key, turn)}>{body}</Disclosure>
}

const MAX_DIFF = 1_048_576

function FileChange({ entry, change, open, onToggle }: { entry: CodexEntry; change: NonNullable<Activity['changes']>[number]; open: boolean; onToggle: () => void }) {
  const diffs = entry.activity.diffs?.filter(diff => diff.path === change.path) ?? []
  const large = diffs.some(diff => diff.text.length > MAX_DIFF)
  const lines = large ? [] : activityDiffFiles(diffs).flatMap(file => file.lines)
  const added = lines.filter(line => line.kind === 'add').length, deleted = lines.filter(line => line.kind === 'del').length
  const stats = (added > 0 || deleted > 0) && <span className="codex-stats"><span className="diff-add">+{added}</span> <span className="diff-del">-{deleted}</span></span>
  // 적용이 끝난 파일을 펼치면 수치는 상세로 옮긴다
  const inside = open && entry.state === 'done'
  const title = <span title={change.path}>{changeTitle(entry, change)}{change.change !== 'edit' && <span className="codex-file-dot" data-change={change.change} aria-hidden="true" />}{!inside && stats}</span>
  const running = entry.state === 'running'
  if (!large && !lines.length) return <div className="chat-activity codex-activity" role={running ? 'status' : undefined}>{title}</div>
  return <Disclosure title={title} open={open} running={running} onToggle={onToggle}>
    <div className="codex-diff">
      {inside && stats}
      {large ? <div>{t('chat:codexDiffTooLarge')}</div>
        : <pre data-pending={entry.activity.awaitingApproval || undefined}>{lines.map((line, index) => <span key={index} className={`diff-line diff-${line.kind}`}>{line.text}{'\n'}</span>)}</pre>}
    </div>
  </Disclosure>
}

/** 결과를 먼저 보이고, 입력값은 원본 보기에만 둔다 */
function toolBody(entry: CodexEntry): ReactNode {
  const { activity } = entry
  if (activity.type !== 'mcpToolCall' && activity.type !== 'dynamicToolCall') return null
  const mcp = activity.type === 'mcpToolCall'
  const result = (mcp ? activity.output ?? {} : { content: activity.output }) as { content?: unknown; structuredContent?: unknown }
  const blocks = Array.isArray(result.content) ? result.content : []
  const structured = result.structuredContent ?? undefined
  const error = contentText((activity.error as { message?: unknown } | undefined)?.message ?? activity.error)
  return <div className="codex-tool">
    {error && <pre className="codex-tool-error">{error}</pre>}
    {blocks.map((block, index) => <ContentBlock key={index} block={block} />)}
    {!error && !blocks.length && structured === undefined && entry.state !== 'running' && <div>{t('chat:codexNoContent')}</div>}
    {structured !== undefined && <pre aria-label={t('chat:toolResult')}>{JSON.stringify(structured, null, 2)}</pre>}
    {mcp && entry.state !== 'running' && <RawOutput entry={entry} />}
  </div>
}

function ContentBlock({ block }: { block: any }) {
  const [broken, setBroken] = useState(false)
  const image = block?.type === 'image' && typeof block.data === 'string' ? `data:${block.mimeType};base64,${block.data}`
    : block?.type === 'inputImage' && typeof block.imageUrl === 'string' && block.imageUrl.startsWith('data:image/') ? block.imageUrl : undefined
  if (image && !broken) return <ImagePreview image={image} name={t('chat:codexToolImage')} className="codex-tool-image" onError={() => setBroken(true)} />
  return <pre aria-label={t('chat:toolResult')}>{contentText([block])}</pre>
}

function RawOutput({ entry: { message, activity } }: { entry: CodexEntry }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => { if (open) dialog.current?.showModal() }, [open])
  const { server, name: tool, input, durationMs, output } = activity
  return <>
    <button type="button" className="ghost small codex-raw-button" onClick={() => setOpen(true)}>{t('chat:codexShowRaw')}</button>
    {open && <dialog ref={dialog} className="sent-file-dialog codex-raw" onClose={() => setOpen(false)} onClick={event => { if (event.target === event.currentTarget) dialog.current?.close() }}>
      <button type="button" className="icon-btn sent-file-close" aria-label={t('common:close')} title={t('chat:closeEsc')} autoFocus onClick={() => dialog.current?.close()}>×</button>
      <div className="codex-raw-title">{t('chat:codexRawOutput', { server: server ?? '', tool })}</div>
      <pre>{JSON.stringify({ callId: message.id, invocation: { server, tool, arguments: input }, durationMs, result: output }, null, 2)}</pre>
    </dialog>}
  </>
}

function contentText(content: unknown): string {
  if (content === undefined || content === null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(block => typeof block?.text === 'string' ? block.text : JSON.stringify(block, null, 2)).join('\n')
  const { content: blocks, structuredContent } = content as { content?: unknown; structuredContent?: unknown }
  if (Array.isArray(blocks) && (blocks.length || structuredContent === undefined || structuredContent === null)) return contentText(blocks)
  return JSON.stringify(content, null, 2)
}

function ShellBody({ entry }: { entry: CodexEntry }) {
  const command = entry.action?.command ?? ''
  const output = typeof entry.activity.output === 'string' ? entry.activity.output : ''
  const running = entry.state === 'running'
  const result = commandResult(entry)
  return <div className="codex-shell">
    <div className="codex-shell-name">Shell</div>
    <ShellCommand command={command} />
    {output ? <div className="codex-output">
      <div className="codex-output-scroll" tabIndex={0}><pre>{output}</pre></div>
      <CopyButton text={output} label={t('chat:codexCopyOutput')} copiedLabel={t('chat:copied')} className="codex-copy" />
    </div> : !running && <div className="codex-no-output">{t('chat:codexNoOutput')}</div>}
    <div className="codex-result">{result && <>{result.success && <span aria-hidden="true">✓ </span>}{result.text}</>}</div>
  </div>
}

/** 원문은 두 줄까지 보이고, 넘칠 때만 눌러서 펼친다 */
function ShellCommand({ command }: { command: string }) {
  const text = useRef<HTMLPreElement>(null)
  const [open, setOpen] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const element = text.current
    if (!element || open) return
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [command, open])
  const line = <pre ref={text} className={open ? undefined : 'codex-clamp'}>$ {command}</pre>
  const toggle = () => { if (!getSelection()?.toString()) setOpen(value => !value) }
  return <div className="codex-command">
    {overflows ? <div role="button" tabIndex={0} aria-expanded={open} aria-label={t('chat:codexExpandCommand')} className="codex-command-toggle" onClick={toggle}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpen(value => !value) } }}>{line}</div> : <div>{line}</div>}
    <CopyButton text={command} label={t('chat:codexCopyCommand')} copiedLabel={t('chat:copied')} className="codex-copy" />
  </div>
}

export function CodexImages({ count, children }: { count: number; children?: ReactNode }) {
  return <><div className="chat-activity codex-activity">{count === 1 ? t('chat:codexImage') : t('chat:codexImages', { number: count })}</div>{children}</>
}

const plainLabels: Record<string, string> = {
  get collabAgentToolCall() { return t('chat:toolAgent') },
  get subAgentActivity() { return t('chat:toolSubagent') },
  get imageGeneration() { return t('chat:toolCreateImage') },
  get contextCompaction() { return t('chat:toolCompact') }
}

const statusLabels: Record<string, string> = {
  get pending() { return t('chat:waiting') }, get queued() { return t('chat:waiting') }, get inProgress() { return t('chat:inProgress') }, get completed() { return t('common:done') },
  get failed() { return t('chat:failed') }, get declined() { return t('chat:declined') }, get interrupted() { return t('chat:interrupted') }, get cancelled() { return t('chat:cancelled') }
}

/** 묶음에 들지 않는 항목. 모르는 종류는 받은 이름과 내용을 그대로 보인다 */
export function CodexPlain({ activity }: { activity: Activity }) {
  if (activity.type === 'functionCallOutput') return <div className="chat-activity"><pre className="plain">{contentText(activity.output)}</pre></div>
  const name = activity.type === activity.name ? plainLabels[activity.type] ?? activity.name : activity.name
  if (activity.type === 'contextCompaction' || !activity.status && activity.durationMs === undefined && activity.input === undefined) return <div className="chat-activity">{name}</div>
  return <details className="chat-activity">
    <summary>{name}</summary>
    <dl>
      {activity.status && <><dt>{t('chat:status')}</dt><dd>{statusLabels[activity.status] ?? activity.status}</dd></>}
      {activity.durationMs !== undefined && <><dt>{t('chat:duration')}</dt><dd>{formatElapsed(activity.durationMs)}</dd></>}
    </dl>
    {activity.input !== undefined && <pre className="plain">{contentText(activity.input)}</pre>}
  </details>
}
