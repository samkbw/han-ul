import { t } from '../../../shared/i18n'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Message } from '@shared/ipc-types'
import {
  changeTitle, commandResult, commandTitle, entryTitle, groupTitle, repeatedCommands, repeatedTitle, singleEntry, turnDuration, turnTitle,
  type CodexEntry, type CodexRow, type CodexTurn
} from '../codexActivities'
import { formatElapsed } from '../progress'
import { CopyButton } from './CopyButton'
import { ProgressDiffs } from './ProgressCards'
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

export function useCodexExpansion(scope: string | undefined): CodexExpansion {
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(new Map())
  const full = useCallback((key: string) => `${scope ?? ''}\n${key}`, [scope])
  return useMemo(() => {
    const isOpen = (key: string) => choices.get(full(key)) ?? false
    // 턴의 작업을 하나라도 펼쳐 본 적이 있으면 턴이 끝나도 접지 않는다
    const isTurnOpen = (turn: CodexTurn) => choices.get(full(`turn:${turn.id}`)) ?? isOpen(`used:${turn.id}`)
    return {
      isOpen, isTurnOpen,
      toggle: (key, turn) => setChoices(previous => {
        const next = new Map(previous).set(full(key), !previous.get(full(key)))
        return turn && next.get(full(key)) ? next.set(full(`used:${turn.id}`), true) : next
      }),
      toggleTurn: turn => setChoices(previous => new Map(previous).set(full(`turn:${turn.id}`), !isTurnOpen(turn)))
    }
  }, [choices, full])
}

function Disclosure({ title, open, onToggle, running, children, className = '' }: {
  title: string; open: boolean; onToggle: () => void; running?: boolean; children: ReactNode; className?: string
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
  if (single) return <CodexItem entry={single} turn={row.turn} expansion={expansion} grouped={false} />
  const key = `group:${row.id}`
  const open = expansion.isOpen(key)
  return <Disclosure title={groupTitle(row.entries)} open={open} running={row.entries.some(entry => entry.state === 'running')} onToggle={() => expansion.toggle(key, row.turn)}>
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
  const title = command ? commandTitle(entry, { grouped, expanded: open, now }) : entryTitle(entry)
  const body = command ? <ShellBody entry={entry} /> : itemBody(entry)
  if (!body) return <div className="chat-activity codex-activity" role={running ? 'status' : undefined}>{title}</div>
  return <Disclosure title={title} open={open} running={running} onToggle={() => expansion.toggle(key, turn)}>{body}</Disclosure>
}

function itemBody(entry: CodexEntry): ReactNode {
  const { activity } = entry
  if (activity.type === 'fileChange') {
    if (activity.diffs?.length) return <ProgressDiffs diffs={activity.diffs} />
    return (activity.changes?.length ?? 0) > 1 && <div className="codex-group">{activity.changes!.map((change, index) => <div key={index} title={change.path}>{changeTitle(entry, change)}</div>)}</div>
  }
  if (activity.type !== 'mcpToolCall' && activity.type !== 'dynamicToolCall') return null
  const output = [activity.error, activity.output].map(contentText).filter(Boolean).join('\n')
  return <div className="codex-tool">
    {activity.input !== undefined && <pre>{contentText(activity.input)}</pre>}
    {activity.server && <div>{t('chat:codexRawOutput', { server: activity.server, tool: activity.name })}</div>}
    {output ? <pre aria-label={t('chat:toolResult')}>{output}</pre> : entry.state !== 'running' && <div>{t('chat:codexNoContent')}</div>}
  </div>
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
