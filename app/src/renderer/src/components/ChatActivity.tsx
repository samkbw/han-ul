import { t } from '../../../shared/i18n'
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Message } from '@shared/ipc-types'
import { DISPATCH_LABEL, elapsedMs, formatElapsed, workerProgressLabel, type ProgressCard } from '../progress'
import type { ClaudeExploration } from '../chatActivities'
import { claudeToolLabel, claudeToolState, type ClaudeToolState } from '../claudeToolDisplay'
import { MarkdownReply } from './MarkdownReply'
import { CopyButton } from './CopyButton'
import { ProgressDiffs } from './ProgressCards'
import type { SubagentTask } from './SubagentTranscript'
import { useWorkerClock } from './WorkerTabs'
import { QuestionHistory } from './QuestionCard'

const activityLabels: Record<string, string> = {
  get commandExecution() { return t('chat:toolCommand') },
  get fileChange() { return t('chat:toolFileChange') },
  get mcpToolCall() { return t('chat:toolMcp') },
  get dynamicToolCall() { return t('chat:toolCall') },
  get collabAgentToolCall() { return t('chat:toolAgent') },
  get subAgentActivity() { return t('chat:toolSubagent') },
  get functionCallOutput() { return t('chat:toolResult') },
  get webSearch() { return t('chat:toolWebSearch') },
  get imageView() { return t('chat:toolViewImage') },
  get imageGeneration() { return t('chat:toolCreateImage') },
  get contextCompaction() { return t('chat:toolCompact') }
}

const statusLabels: Record<string, string> = {
  get pending() { return t('chat:waiting') }, get queued() { return t('chat:waiting') }, get inProgress() { return t('chat:inProgress') }, get completed() { return t('common:done') },
  get failed() { return t('chat:failed') }, get declined() { return t('chat:declined') }, get interrupted() { return t('chat:interrupted') }, get cancelled() { return t('chat:cancelled') }
}

export function CompletedActivities({ messages }: { messages: Message[] }) {
  return <>
    {messages.map(message => message.provider === 'claude' || message.elapsedMs === undefined ? null : <LeadElapsed key={message.id} elapsedMs={message.elapsedMs} />)}
    <details className="chat-activity">
      <summary>{t('chat:activityCount', { count: messages.length })}</summary>
      {messages.map(message => message.activity && <ChatActivity key={message.id} activity={message.activity} />)}
    </details>
  </>
}

export function ExploredActivities({ exploration }: { exploration: ClaudeExploration }) {
  const tool = exploration.messages.findLast(message => message.activity?.status === 'inProgress')?.activity?.name
  return <details className="chat-activity chat-exploration">
    <summary><ClaudeDot state={exploration.running ? 'progress' : 'success'} />Explored {exploration.explored}{exploration.running && tool && <span className="chat-tool-status" role="status">{claudeRunningTool(tool)}</span>}</summary>
    {exploration.messages.map(message => message.activity && <ClaudeActivity key={message.id} activity={message.activity} running={exploration.running} />)}
  </details>
}

const claudeRunningTool = (name: string) => `Running ${name}…`

/** 공식 확장의 타임라인 점: 진행 중은 깜박임, 끝남은 초록, 실패는 빨강 */
function ClaudeDot({ state }: { state: ClaudeToolState }) {
  return <span className="chat-tool-dot" data-state={state} aria-hidden="true" />
}

export const ClaudeActivity = memo(function ClaudeActivity({ activity, running, showOutput }: {
  activity: NonNullable<Message['activity']>
  running: boolean
  showOutput?: boolean
}) {
  const state = claudeToolState(activity.status, running)
  if (activity.question) return <QuestionHistory question={activity.question} pending={state === 'progress' && running} />
  const input = activity.input
  const command = activity.name === 'Bash' && input && typeof input === 'object' && 'command' in input && typeof input.command === 'string' ? input.command : ''
  const label = <span role={state === 'progress' ? 'status' : undefined}>
    <ClaudeDot state={state} />{claudeToolLabel(activity)}
    {state === 'failure' && <span className="chat-tool-status" data-failed="">Failed</span>}
    {state === 'stopped' && <span className="chat-tool-status">Stopped</span>}
  </span>
  if (showOutput || !command) return <div className="chat-activity chat-claude-tool">
    {label}
    {showOutput && input !== undefined && <pre className="plain">{command || toolContent(input)}</pre>}
    {activity.diffs?.length ? <ProgressDiffs diffs={activity.diffs} /> : null}
    {showOutput && activity.output !== undefined && <pre className="plain" aria-label={t('chat:toolResult')}>{toolContent(activity.output)}</pre>}
  </div>
  return <details className="chat-activity chat-claude-tool">
    <summary>{label}</summary>
    <div className="chat-bash-command">
      <pre>{command}</pre>
      <CopyButton text={command} label={t('chat:copyCode')} className="chat-code-copy" />
    </div>
  </details>
})

function toolContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(block =>
    block?.type === 'text' && typeof block.text === 'string' ? block.text : JSON.stringify(block, null, 2)).join('\n')
  return JSON.stringify(content, null, 2)
}

export function ClaudeThinking({ activity, running, onFile, onError }: {
  activity: NonNullable<Message['activity']>
  running: boolean
  onFile: (path: string) => void
  onError: (error: unknown) => void
}) {
  const label = running ? 'Thinking…' : activity.durationMs === undefined ? 'Thought' : `Thought for ${Math.max(1, Math.round(activity.durationMs / 1000))}s`
  if (!activity.thinking?.trim()) return <div className="chat-activity" role={running ? 'status' : undefined}>{label}</div>
  return <details className="chat-activity">
    <summary>{label}</summary>
    <MarkdownReply text={activity.thinking} onFile={onFile} onError={onError} copyCode="claude" />
  </details>
}

export function ChatActivity({ activity, showOutput }: { activity: NonNullable<Message['activity']>; showOutput?: boolean }) {
  const details = useRef<HTMLDetailsElement>(null)
  const isCommand = activity.type === 'commandExecution'
  const status = activity.status
  const label = activity.type === activity.name ? activityLabels[activity.type] ?? activity.name : activity.name
  const name = isCommand && status === 'failed' && activity.exitCode !== undefined ? t('chat:commandFailed', { label, code: activity.exitCode }) : label
  useLayoutEffect(() => {
    if (isCommand && details.current) {
      details.current.open = status === 'inProgress' || status === 'failed' || status === 'declined'
    }
  }, [isCommand, status])

  if (activity.type === 'contextCompaction') return <div className="chat-activity">{name}</div>
  if (activity.type === 'functionCallOutput' && typeof activity.output === 'string')
    return <div className="chat-activity"><pre className="plain">{activity.output}</pre></div>
  if (showOutput && (activity.input !== undefined || activity.output !== undefined)) return <div className="chat-activity">
    <span>{name}</span>
    {activity.input !== undefined && <pre className="plain">{toolContent(activity.input)}</pre>}
    {activity.output !== undefined && <pre className="plain" aria-label={t('chat:toolResult')}>{toolContent(activity.output)}</pre>}
    {!!activity.diffs?.length && <ProgressDiffs diffs={activity.diffs} />}
  </div>
  if (activity.diffs?.length) return <div className="chat-activity">
    <span role={status === 'inProgress' ? 'status' : undefined}>{name}{status === 'inProgress' && ` · ${t('chat:inProgress')}`}</span>
    <ProgressDiffs diffs={activity.diffs} />
  </div>
  if (!activity.server && !status && activity.durationMs === undefined) return <div className="chat-activity">{name}</div>
  return <details ref={details} className="chat-activity">
    <summary>{name}</summary>
    <dl>
      {activity.server && <><dt>{t('chat:server')}</dt><dd>{activity.server}</dd></>}
      {status && <><dt>{t('chat:status')}</dt><dd>{statusLabels[status] ?? status}</dd></>}
      {activity.durationMs !== undefined && <><dt>{t('chat:duration')}</dt><dd>{formatElapsed(activity.durationMs)}</dd></>}
    </dl>
  </details>
}

export function LeadElapsed({ elapsedMs }: { elapsedMs: number }) {
  return <div className="chat-lead-elapsed">{t('chat:workedFor', { duration: formatElapsed(elapsedMs) })}</div>
}

/** '팀에 맡김' 카드: 진행 중(움직이는 점·맡은 AI·걸린 시간), 끝남(완료·걸린 시간, 펼치면 결과), 확인 필요, 실패 */
/** 서브에이전트 카드: 팀원 카드와 같은 모양. 걸린 시간은 공식 기록에 있을 때만 보인다 */
export function SubagentCard({ task, onView }: { task: SubagentTask; onView: () => void }) {
  const running = task.status === 'running'
  const status = task.status === 'cancelled' ? 'stopped' : task.status
  const now = useWorkerClock(running)
  return <div className={`dispatch-card status-${status}`} data-subagent={task.id}>
    <span role={running ? 'status' : undefined}>
      {running && <span className="dots" aria-hidden="true"><i /><i /><i /></span>}
      <span className="dispatch-title provider-mark" data-provider={task.provider}>{task.title}</span>
      <span className="muted">{` · ${t('chat:subagent')}`}</span>
      <span className="dispatch-status"> · {running ? t('chat:inProgress') : DISPATCH_LABEL[status]}{running || task.endedAt !== undefined ? ` · ${formatElapsed(elapsedMs(task, now))}` : ''}</span>
    </span>
    <button type="button" className="ghost small worker-view-button" onClick={onView}>{t('chat:viewConversation')}</button>
  </div>
}

export function DispatchCard({ title, card, result, taskId, provider, onView }: { title: string; card?: ProgressCard; result?: Message; taskId?: string; provider?: Message['provider']; onView?: () => void }) {
  const status = card?.status ?? 'done'
  const running = status === 'running'
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  const head = <>
    {running && <span className="dots" aria-hidden="true"><i /><i /><i /></span>}
    <span className={provider ? 'dispatch-title provider-mark' : 'dispatch-title'} data-provider={provider}>{card?.title ?? title}</span>
    {card && <span className="muted"> · {card.who}</span>}
    <span className="dispatch-status"> · {running ? workerProgressLabel(card?.workActivity) : DISPATCH_LABEL[status]}{card ? ` · ${formatElapsed(elapsedMs(card, now))}` : ''}</span>
  </>
  const viewButton = onView && <button type="button" className="ghost small worker-view-button" onClick={onView}>{t('chat:viewConversation')}</button>
  const diffs = <ProgressDiffs card={card} />
  if (!result?.text.trim()) return onView
    ? <div className={`dispatch-card status-${status}`} data-task-dispatch={taskId}><span role={running ? 'status' : undefined}>{head}</span>{viewButton}{diffs}</div>
    : <div className={`dispatch-card status-${status}`} role={running ? 'status' : undefined}>{head}{diffs}</div>
  const details = <details className={`dispatch-card status-${status}`}>
    <summary>{head}</summary>
    {diffs}
    <div className="dispatch-result">{result.text}</div>
  </details>
  return onView ? <div className="worker-dispatch" data-task-dispatch={taskId}>{details}{viewButton}</div> : details
}
