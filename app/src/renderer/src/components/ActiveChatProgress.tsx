import { t } from '../../../shared/i18n'
import { BackgroundOutputView } from './BackgroundOutputView'
import { useEffect, useState } from 'react'
import { combineWorkActivity, workActivityLabel, type WorkActivity, type WorkerViewTask } from '@shared/ipc-types'
import { activeWorkerCards, elapsedMs, formatElapsed, leadProgressLabel, workerProgressLabel, type ProgressCard } from '../progress'
import { workerName } from './WorkerTabs'
import type { SubagentTask } from './SubagentTranscript'
import { ProgressDiffs } from './ProgressCards'
import './activeChatProgress.css'

export function ActiveChatProgress({ conversationId, cards, leadActivity, leadStartedAt, workers, onView, subagents, onViewSubagent }: {
  conversationId?: string
  cards: ProgressCard[]; leadActivity: WorkActivity; leadStartedAt?: number; workers?: WorkerViewTask[]; onView?: (id: string) => void
  subagents: SubagentTask[]; onViewSubagent: (id: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const runningWorkers = workers?.filter(task => task.status === 'running')
  const runningCards = activeWorkerCards(cards).filter(card => card.status === 'running')
  const running = runningWorkers?.length ?? runningCards.length
  const leadLabel = leadProgressLabel(leadActivity)
  const [selected, select] = useState<string>()
  const backgroundTexts = leadActivity.backgroundTexts ?? []
  const ids = leadActivity.backgroundIds ?? []
  const showBackgroundList = backgroundTexts.length > 0 && ((leadActivity.background ?? 0) > 1 || !!leadActivity.subagents)
  const single = !showBackgroundList && conversationId && ids[0]
  const outputId = selected && ids.includes(selected) ? selected : undefined
  useEffect(() => {
    if (selected && !outputId) select(undefined)
  }, [selected, outputId])
  const toggle = () => { if (!single) select(undefined); setExpanded(value => !value) }
  const workerLabel = workerProgressLabel(combineWorkActivity((runningWorkers ?? runningCards).map(item => item.workActivity ?? { worker: true })))
  // 팀원 줄에는 가장 오래 걸리는 팀원의 시간을 보인다(목록에는 팀원마다)
  const starts = (runningWorkers ?? runningCards).map(item => item.startedAt)
  const workerStartedAt = starts.length ? Math.min(...starts) : undefined
  // 공식 대조(VS Code Claude 2.1.337 webview/index.js handleTaskStarted·runningAgentCalls): 진행 표시는 실행 중인 서브에이전트만 다룬다. 끝난 내역은 채팅 항목에서 연다.
  const runningSubagents = subagents.filter(task => task.status === 'running')
  const ticking = (!!leadLabel && leadStartedAt !== undefined) || workerStartedAt !== undefined || runningSubagents.length > 0
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  const workerElapsed = workerStartedAt !== undefined ? ` · ${formatElapsed(Math.max(0, now - workerStartedAt))}` : ''
  const diffCards = activeWorkerCards(cards).filter(card => card.status === 'running' && card.diffs)
  if (!leadLabel && !running && !runningSubagents.length) return null
  const lead = leadLabel && <>
    <span className="dots" aria-hidden="true"><i /><i /><i /></span>
    <strong title={leadActivity.background ? leadLabel : undefined}>{leadLabel}</strong>
    {leadStartedAt !== undefined && <span> · {formatElapsed(Math.max(0, now - leadStartedAt))}</span>}
  </>
  const expandLead = !!single || runningSubagents.length > 0 || showBackgroundList
  const list = expandLead || running > 0 && runningWorkers && onView
  return <div className="active-chat-progress">
    {lead && (expandLead
      ? <button type="button" className={`ghost small active-chat-lead${single || showBackgroundList ? ' background-lead' : ''}`} aria-expanded={single ? selected === single : expanded} onClick={single ? () => select(selected === single ? undefined : single) : toggle}>{lead}</button>
      : <span className="active-chat-lead">{lead}</span>)}
    {list
      ? <>
        {(running > 0 || !lead) && <button type="button" className="ghost small active-chat-lead" aria-expanded={expanded} onClick={toggle}>
          {running > 0 && <><span className="dots" aria-hidden="true"><i /><i /><i /></span>{workerLabel}{workerElapsed}</>}
          {runningSubagents.length > 0 && !lead && (running > 0 ? ` · ${t('chat:subagentCount', { count: runningSubagents.length })}` : workActivityLabel({ subagents: runningSubagents.length }))}
        </button>}
        {expanded && (showBackgroundList || running > 0 || runningSubagents.length > 0) && <ul className="worker-progress-list">
          {showBackgroundList && backgroundTexts.map((text, index) => {
            const id = ids[index]
            return text && <li key={id || index} className="background-progress" title={text}>
              {id && conversationId ? <button type="button" className="ghost small" aria-expanded={selected === id}
                onClick={() => select(selected === id ? undefined : id)}>{text}</button> : text}
            </li>
          })}
          {onView && runningWorkers?.map(task => <li key={task.id}>
            <button type="button" className="ghost small" title={task.title} onClick={() => { setExpanded(false); onView(task.id) }}>{task.title}{runningSubagents.length ? ` · ${t('chat:teammate')}` : ''}{workerName(task) && ` · ${workerName(task)}`} · {formatElapsed(elapsedMs(task, now))}</button>
          </li>)}
          {[...new Map(runningSubagents.map(task => [task.agentThreadId ?? task.id, task])).values()].map(task => <li key={task.id}>
            <button type="button" className="ghost small" title={task.title} onClick={() => { setExpanded(false); onViewSubagent(task.id) }}>{task.title} · {t('chat:subagent')} · {formatElapsed(elapsedMs(task, now))}</button>
          </li>)}
        </ul>}
      </>
      : running > 0 && <span className="active-chat-lead"><span className="dots" aria-hidden="true"><i /><i /><i /></span>{workerLabel}{workerElapsed}</span>}
    {conversationId && outputId && <BackgroundOutputView key={outputId} conversationId={conversationId} taskId={outputId} />}
    {expanded && diffCards.map(card => <ProgressDiffs key={card.id} card={card} />)}
  </div>
}
