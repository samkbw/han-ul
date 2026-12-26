import { useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import type { Message, WorkerHistory, WorkerViewTask } from '@shared/ipc-types'
import { noticeLine } from '@shared/ipc-types'
import { api, errText } from '../api'
import { MarkdownReply } from './MarkdownReply'
import { ResultFiles } from './ResultFiles'
import { workerElapsed, workerName, workerStatus, useWorkerClock } from './WorkerTabs'
import { subagentTasks, useSubagentHistory, type SubagentTask } from './SubagentTranscript'

export interface WorkerHistoryBodyProps {
  conversationId: string
  task: WorkerViewTask
  messages?: Message[] | null
  instructionId?: string
  contentVersion: unknown
  showToolOutput?: boolean
  subagents?: SubagentTask[]
  onViewSubagent?: (id: string) => void
  children: ReactNode
  onFile: (file: string) => void
  onError: (message: string) => void
}

function WorkTranscriptPanel({ title, meta, action, details, children }: {
  title: string
  meta: string
  action: ReactNode
  details?: ReactNode
  children: ReactNode
}) {
  return <aside className="chat worker-transcript" role="tabpanel" aria-label={title}>
    <header className="worker-transcript-head">
      <div className="worker-heading">
        <strong className="worker-tab-title" title={title}>{title}</strong>
        {action}
      </div>
      <div className="muted worker-meta">{meta}</div>
      {details}
    </header>
    {children}
    <footer className="worker-readonly muted">읽기 전용 · 추가 지시는 리드 탭에서</footer>
  </aside>
}

export function SubagentWorkTranscript({ conversationId, task, onFile, onBack, TranscriptBody }: {
  conversationId: string
  task: SubagentTask
  onFile: (file: string) => void
  onBack: () => void
  TranscriptBody: ComponentType<WorkerHistoryBodyProps>
}) {
  const { messages, error } = useSubagentHistory(conversationId, task)
  const [actionError, setActionError] = useState('')
  return <WorkTranscriptPanel title={task.title} meta={`서브에이전트 · ${workerStatus(task)}`}
    action={<button type="button" className="ghost small" onClick={onBack}>{task.workerTaskId ? '팀원 대화로 돌아가기' : '리드 대화로 돌아가기'}</button>}>
    <TranscriptBody conversationId={conversationId} task={task} messages={messages} onFile={onFile} onError={setActionError}
      contentVersion={error || actionError} showToolOutput>
      {actionError && <p className="error-text" role="alert">{actionError}</p>}
      {error ? <p className="error-text" role="alert">{error}</p> : !messages?.length &&
        <p className="muted" role="status">{!messages ? '작업 내역 읽는 중…' : task.status === 'running' ? '작업 내역을 기다리는 중…' : '작업 내역이 없습니다.'}</p>}
    </TranscriptBody>
  </WorkTranscriptPanel>
}

function useWorkerHistory(conversationId: string, taskId: string) {
  const [history, setHistory] = useState<WorkerHistory>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let alive = true
    let dirty = false
    let reading = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let previous = ''
    function schedule() {
      dirty = true
      if (timer || reading) return
      timer = setTimeout(() => { timer = undefined; void read() }, 200)
    }
    async function read() {
      dirty = false
      reading = true
      try {
        const next = await api.invoke('worker.history', conversationId, taskId)
        if (!alive) return
        const serialized = JSON.stringify(next)
        if (serialized !== previous) {
          previous = serialized
          setHistory(next)
        }
        setError('')
      } catch (e) {
        if (alive) setError(errText(e))
      } finally {
        reading = false
        if (alive && dirty) schedule()
      }
    }
    const off = api.onChatEvent(event => {
      if (event.conversationId !== conversationId || event.taskId !== taskId) return
      if (event.event.t === 'notice') setNotice(noticeLine(event.event))
      if (event.event.t === 'tool' || event.event.t === 'done' || event.event.t === 'idle') setNotice('')
      if (['task', 'user', 'text', 'reply', 'activity', 'thinking', 'tool', 'subagent', 'workActivity', 'done', 'idle', 'workerPermission'].includes(event.event.t)) schedule()
    })
    void read()
    return () => { alive = false; clearTimeout(timer); off() }
  }, [conversationId, taskId])
  return { history, error, notice }
}

export function WorkerTranscript({ conversationId, task, leadResult, onShowDispatch, onFile, TranscriptBody, onSubagents, onViewSubagent }: {
  conversationId: string
  task: WorkerViewTask
  leadResult?: Message
  onShowDispatch: () => void
  onFile: (file: string) => void
  TranscriptBody: ComponentType<WorkerHistoryBodyProps>
  onSubagents: (tasks: SubagentTask[]) => void
  onViewSubagent: (id: string) => void
}) {
  const { history, error, notice } = useWorkerHistory(conversationId, task.id)
  const subagents = useMemo(() => subagentTasks(history?.messages, task.id), [history?.messages, task.id])
  useEffect(() => { onSubagents(subagents) }, [onSubagents, subagents])
  useEffect(() => () => onSubagents([]), [onSubagents])
  const [actionError, setError] = useState('')
  const now = useWorkerClock(task.endedAt === undefined)
  const onReplyError = useCallback((e: unknown) => setError(errText(e)), [setError])
  const status = workerStatus(task)
  const result = history?.result ?? leadResult
  const contentVersion = useMemo(() => ({ history, result, status }), [history, result, status])
  const resultText = result?.text || (task.status === 'done' ? history?.messages?.findLast(message => message.role === 'lead' && !message.activity)?.text : undefined) || status
  const isQuestion = task.status === 'question' || leadResult?.kind === 'task_question'
  return <WorkTranscriptPanel title={task.title} meta={[workerName(task), task.model, notice || status, workerElapsed(task, now)].filter(Boolean).join(' · ')}
    action={<button type="button" className="ghost small" onClick={onShowDispatch}>리드 대화에서 카드 보기</button>}
    details={<>{!!history?.files.length && <details className="worker-files">
        <summary>맡긴 파일 {history.files.length}개</summary>
        <ul>{history.files.map(file => <li key={file}>{file}</li>)}</ul>
    </details>}
    {!!subagents.length && <details className="worker-files">
      <summary>작업 내역</summary>
      <ul>{[...new Map(subagents.map(agent => [agent.agentThreadId, agent])).values()].map(agent => <li key={agent.id}>
        <button type="button" className="ghost small" onClick={() => onViewSubagent(agent.id)}>{agent.title} · {workerStatus(agent)}</button>
      </li>)}</ul>
    </details>}</>}>
    <TranscriptBody conversationId={conversationId} task={task} messages={history?.messages} onFile={onFile} onError={setError}
      instructionId={history?.messages?.find(message => message.role === 'user')?.id}
      contentVersion={contentVersion} subagents={subagents} onViewSubagent={onViewSubagent}>
      {!history && !error && <div className="skeleton-lines chat-skeleton" aria-label="기록 읽는 중…"><span /><span /><span /></div>}
      {(history?.messages === null || !history && error) && <p className="muted">기록을 찾을 수 없습니다.</p>}
      {error && <p role="alert" className="error-text">{error}</p>}
      {actionError && <p role="alert" className="error-text">{actionError}</p>}
      {task.waitingPermission && <div className="dispatch-card" role="status">허용 기다리는 중</div>}
      {task.status !== 'running' && <article className={`dispatch-card status-${task.status}`}>
        <strong>{isQuestion ? '팀원 질문' : '작업 결과'}</strong>
        <MarkdownReply text={resultText} onFile={onFile} onError={onReplyError} />
        {!!result?.files?.length && <ResultFiles conversationId={conversationId} files={result.files} onError={setError} onOpen={onFile} />}
      </article>}
    </TranscriptBody>
  </WorkTranscriptPanel>
}
