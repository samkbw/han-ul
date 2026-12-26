import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Provider, WorkActivity, WorkerTabAction, WorkerViewState, WorkerViewTask } from '@shared/ipc-types'
import { api, errText } from '../api'
import { elapsedMs, formatElapsed, workerProgressLabel } from '../progress'
import { providerLabel } from '../team'
import type { SubagentTask } from './SubagentTranscript'
import './workerTabs.css'

export const AdvancedChat = createContext(false)

export function useWorkerTabs(conversationId: string | undefined, onError: (message: string) => void) {
  const [loaded, setLoaded] = useState<{ id: string; view: WorkerViewState }>()
  const request = useRef(0)
  const pendingActivity = useRef<Map<string, WorkActivity> | undefined>(undefined)
  const load = useCallback(async (action?: WorkerTabAction) => {
    if (!conversationId) return
    const next = ++request.current
    const activity = pendingActivity.current = new Map()
    try {
      const view = await api.invoke('worker.view', conversationId, action)
      if (next === request.current) setLoaded({ id: conversationId, view: { ...view, tasks: view.tasks.map(task =>
        activity.has(task.id) ? { ...task, workActivity: activity.get(task.id) } : task) } })
    } catch (error) {
      if (next === request.current) onError(errText(error))
    } finally { if (pendingActivity.current === activity) pendingActivity.current = undefined }
  }, [conversationId, onError])
  useEffect(() => {
    if (!conversationId) return
    const off = api.onChatEvent(({ conversationId: id, taskId, event }) => {
      if (id !== conversationId || !taskId) return
      if (event.t === 'workActivity') {
        pendingActivity.current?.set(taskId, event.activity)
        setLoaded(current => current?.id === id ? { ...current, view: { ...current.view, tasks: current.view.tasks.map(task =>
          task.id === taskId ? { ...task, workActivity: event.activity } : task) } } : current)
      } else if (['task', 'idle', 'workerPermission'].includes(event.t)) void load()
    })
    void load()
    return () => { request.current++; off() }
  }, [conversationId, load])
  return { view: loaded?.id === conversationId ? loaded?.view : undefined, change: load }
}

const statusNames: Record<WorkerViewTask['status'], string> = {
  running: workerProgressLabel(), question: '질문', done: '완료', error: '실패', cancelled: '취소', stopped: '중단'
}
const statusIcons: Record<WorkerViewTask['status'], string> = {
  running: '●', question: '?', done: '✓', error: '✕', cancelled: '■', stopped: '■'
}
export const workerStatus = (task: WorkerViewTask) => task.waitingPermission ? '허용 기다리는 중'
  : task.status === 'running' ? workerProgressLabel(task.workActivity) : statusNames[task.status]
export const workerName = (task: WorkerViewTask) => task.provider ? providerLabel(task.provider) : task.accountName

export function useWorkerClock(running: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  return now
}
export const workerElapsed = (task: WorkerViewTask, now: number) => formatElapsed(elapsedMs(task, now))

export function WorkerViewBar({ tabs, children }: { tabs?: ReactNode; children: ReactNode }) {
  return <div className="worker-view-bar">
    {tabs}
    <div className="worker-view-controls">{children}</div>
  </div>
}

export function WorkerTabs({ view, leadProvider, subagent, onCloseSubagent, onChange, children }: {
  view?: WorkerViewState; leadProvider?: Provider; subagent?: SubagentTask; onCloseSubagent: () => void
  onChange: (action: WorkerTabAction) => void; children: ReactNode
}) {
  const selected = subagent?.id ?? view?.tabs.selected ?? null
  const preview = view?.tabs.preview ?? null
  const open = view?.tabs.open.flatMap(id => view.tasks.find(task => task.id === id) ?? []) ?? []
  const now = useWorkerClock(open.some(task => task.endedAt === undefined))
  const activeTab = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [selected])
  return <WorkerViewBar tabs={<div className="worker-tabs" role="tablist" aria-label="리드 대화와 작업 내역">
    <button type="button" role="tab" className="provider-mark" data-provider={leadProvider} aria-selected={selected === null} ref={selected === null ? activeTab : undefined} onClick={() => onChange({ type: 'lead' })}>리드</button>
    {open.map(task => <div className="worker-tab" data-preview={preview === task.id} key={task.id}>
      <button type="button" role="tab" className="provider-mark" data-provider={task.provider} aria-selected={selected === task.id} ref={selected === task.id ? activeTab : undefined} title={task.title}
        onClick={() => onChange({ type: 'open', taskId: task.id })}
        onDoubleClick={() => { if (preview === task.id) onChange({ type: 'pin', taskId: task.id }) }}>
        <span className="worker-tab-status" data-status={task.status} title={workerStatus(task)} aria-label={workerStatus(task)}>
          {task.waitingPermission ? '?' : task.status === 'running'
            ? <span className="dots" aria-hidden="true"><i /><i /><i /></span>
            : statusIcons[task.status]}
        </span>
        <span className="worker-tab-title">{task.title}</span>
        {workerName(task) && <span className="muted">{workerName(task)}</span>}
        <span className="muted">{workerElapsed(task, now)}</span>
      </button>
      <button type="button" className="worker-tab-pin" aria-label={`${task.title} 탭 고정`} aria-pressed={preview !== task.id}
        title={preview === task.id ? '탭 고정' : '탭 고정 풀기'} onClick={() => onChange({ type: preview === task.id ? 'pin' : 'unpin', taskId: task.id })}>📌</button>
      <button type="button" className="workspace-tab-close" aria-label={`${task.title} 탭 닫기`} onClick={() => onChange({ type: 'close', taskId: task.id })}><span className="close-mark">×</span></button>
    </div>)}
    {subagent && <div className="worker-tab">
      <button type="button" role="tab" className="provider-mark" data-provider={subagent.provider} aria-selected ref={activeTab} title={subagent.title}>
        <span className="worker-tab-title">{subagent.title}</span>
        <span className="muted">서브에이전트 · {workerStatus(subagent)}</span>
      </button>
      <button type="button" className="workspace-tab-close" aria-label={`${subagent.title} 탭 닫기`} onClick={onCloseSubagent}><span className="close-mark">×</span></button>
    </div>}
  </div>}>{children}</WorkerViewBar>
}
