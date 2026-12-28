import { t } from '../../../shared/i18n'
import { memo, useEffect, useState } from 'react'
import type { Message } from '@shared/ipc-types'
import { DISPATCH_LABEL, elapsedMs, formatElapsed, workerProgressLabel, type ProgressCard } from '../progress'
import { MarkdownReply } from './MarkdownReply'
import { ProgressDiffs } from './ProgressCards'
import type { SubagentTask } from './SubagentTranscript'
import { useWorkerClock } from './WorkerTabs'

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
