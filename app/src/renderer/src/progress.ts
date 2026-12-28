import { t } from '../../shared/i18n'
// 요청별 진행 카드 상태 (순수 함수). 리드 한 턴·맡긴 일 하나가 카드 하나.
import type { ChatEvent, Message, WorkActivity } from '../../shared/ipc-types'
import { noticeLine, workActivityLabel } from '../../shared/ipc-types'
export type CardStatus = 'running' | 'done' | 'error' | 'stopped' | 'question'
export type SubState = 'started' | 'completed' | 'interrupted' | 'failed'
export interface SubagentRow { id: string; name: string; state: SubState; startedAt: number; endedAt?: number }
export interface ProgressCard {
  id: string; requestId?: string; who: string; title?: string; status: CardStatus; step: string
  taskId?: string
  startedAt: number; endedAt?: number; subagents: SubagentRow[]
  workActivity?: WorkActivity
  outputs?: Record<string, string>; toolNames?: Record<string, string>; diffs?: Record<string, string>; todos?: { text: string; status: string; activeForm?: string }[]; explanation?: string
}
export type ProgressAction =
  | { t: 'begin'; id: string; requestId?: string; taskId?: string; who: string; title?: string; at: number; restart?: boolean }
  | { t: 'detail'; id: string; event: Extract<ChatEvent['event'], { t: 'toolOutput' | 'diff' | 'todos' }> }
  | { t: 'tool'; id: string; toolId?: string; name: string; phase: 'start' | 'end'; at: number }
  /** 진행 알림(압축·재시도·모델 변경·경고): 단계 줄을 그 글로 바꾼다 */
  | { t: 'notice'; id: string; text: string; at: number }
  | { t: 'subagent'; id: string; sub: string; name: string; state: SubState; at: number }
  | { t: 'workActivity'; id: string; activity: WorkActivity }
  | { t: 'end'; id: string; status: Exclude<CardStatus, 'running'>; at: number }
export type ProgressState = ProgressCard[]

const STEP_MAX = 80
const oneLine = (text: string): string => { const one = text.replace(/\s+/g, ' ').trim(); return one.length > STEP_MAX ? `${one.slice(0, STEP_MAX - 1)}…` : one }
/** 한 줄로 줄인 단계 글(말줄임) */
export function stepText(name: string): string {
  const one = name.replace(/\s+/g, ' ').trim()
  return t('ai:working', { name: one.length > STEP_MAX ? `${one.slice(0, STEP_MAX - 1)}…` : one })
}

const patch = (state: ProgressState, id: string, f: (c: ProgressCard) => ProgressCard): ProgressState =>
  state.map(c => c.id === id ? f(c) : c)

export function progressReducer(state: ProgressState, a: ProgressAction): ProgressState {
  switch (a.t) {
    case 'begin':
      if (state.some(c => c.id === a.id)) return patch(state, a.id, c => c.status === 'running' ? { ...c, who: a.who, title: a.title, requestId: c.requestId ?? a.requestId }
        : a.restart ? { id: a.id, requestId: c.requestId ?? a.requestId, taskId: a.taskId, who: a.who, title: a.title, status: 'running', step: '', startedAt: a.at, subagents: [] } : c)
      return [...state, { id: a.id, requestId: a.requestId, taskId: a.taskId, who: a.who, title: a.title, status: 'running', step: '', startedAt: a.at, subagents: [] }]
    case 'detail':
      return patch(state, a.id, c => {
        const e = a.event
        if (e.t === 'toolOutput') return { ...c, outputs: { ...c.outputs, [e.id]: ((e.append ? c.outputs?.[e.id] ?? '' : '') + e.text).slice(-20000) } }
        if (e.t === 'diff') return { ...c, diffs: { ...c.diffs, [e.id ?? 'turn']: e.text.slice(0, 20000) } }
        return { ...c, todos: e.items, explanation: e.explanation }
      })
    case 'tool':
      // 끝 이벤트는 단계를 그대로 둔다: 마지막으로 시작한 작업이 계속 보인다.
      return a.phase === 'start' ? patch(state, a.id, c => c.status === 'running' ? { ...c, step: stepText(a.name), ...(a.toolId ? { toolNames: { ...c.toolNames, [a.toolId]: a.name } } : {}) } : c) : state
    case 'notice':
      return patch(state, a.id, c => c.status === 'running' ? { ...c, step: oneLine(a.text) } : c)
    case 'subagent':
      return patch(state, a.id, c => {
        const found = c.subagents.find(s => s.id === a.sub)
        const ended = a.state !== 'started'
        if (!found) return { ...c, subagents: [...c.subagents, { id: a.sub, name: a.name, state: a.state, startedAt: a.at, endedAt: ended ? a.at : undefined }] }
        if (found.state !== 'started' && (ended || c.status !== 'running')) return c
        // 끝난 서브에이전트를 다시 돌렸다
        if (found.state !== 'started') return { ...c, subagents: c.subagents.map(s => s === found ? { ...s, state: a.state, startedAt: a.at, endedAt: undefined } : s) }
        return { ...c, subagents: c.subagents.map(s => s === found ? { ...s, state: a.state, endedAt: ended ? a.at : undefined } : s) }
      })
    case 'workActivity':
      return patch(state, a.id, c => c.status === 'running' ? { ...c, workActivity: a.activity } : c)
    case 'end':
      return patch(state, a.id, c => c.status !== 'running' ? c : {
        ...c, status: a.status, endedAt: a.at,
        // 카드가 끝나면 아직 돌던 서브에이전트도 멈춘 것으로 닫는다.
        subagents: c.subagents.map(s => s.state === 'started' ? { ...s, state: 'interrupted' as const, endedAt: a.at } : s)
      })
  }
}

/** 맡긴 일 이벤트는 여기서 소비하고 리드 답변·버전·실행 상태에 섞지 않는다. */
export function consumeWorkerEvent(message: ChatEvent, dispatch: (action: ProgressAction) => void, at = Date.now()): boolean {
  if (!message.taskId) return false
  const { taskId: id, taskTitle: title, accountName, workerModel, provider, event } = message
  const who = `${delegatedTo(provider, accountName)}${workerModel && workerModel !== 'default' ? ` · ${workerModel}` : ''}`
  dispatch({ t: 'begin', id, taskId: id, requestId: message.requestId, who, title, at, restart: event.t === 'task' })
  if (event.t === 'tool') dispatch({ t: 'tool', id, toolId: event.id, name: event.name, phase: event.phase, at })
  if (event.t === 'toolOutput' || event.t === 'diff' || event.t === 'todos') dispatch({ t: 'detail', id, event })
  if (event.t === 'notice') dispatch({ t: 'notice', id, text: noticeLine(event), at })
  if (event.t === 'subagent') dispatch({ t: 'subagent', id, sub: event.id, name: event.name, state: event.state, at })
  if (event.t === 'workActivity') dispatch({ t: 'workActivity', id, activity: event.activity })
  if (event.t === 'error') dispatch({ t: 'end', id, status: 'error', at })
  if (event.t === 'idle') dispatch({ t: 'end', id, status: event.status ?? 'done', at })
  return true
}

/** 맡긴 일 카드 제목: "리드가 Codex에게 맡겼습니다" */
export const delegatedTo = (provider?: 'claude' | 'codex', alias?: string): string => {
  const name = alias || (provider === 'claude' ? 'Claude' : provider === 'codex' ? 'Codex' : undefined)
  return name ? t('chat:delegatedTo', { name }) : t('chat:delegatedTeammate')
}
export const elapsedMs = (c: { startedAt: number; endedAt?: number }, now: number): number => Math.max(0, (c.endedAt ?? now) - c.startedAt)
/** 끝난 카드는 접어서 보여 준다(눌러서 펼침) */
export const isCollapsedByDefault = (c: ProgressCard): boolean => c.status !== 'running'
export const STATUS_LABEL: Record<CardStatus, string> = { get running() { return t('chat:running') }, get done() { return t('common:done') }, get error() { return t('chat:error') }, get stopped() { return t('chat:stopped') }, get question() { return t('chat:question') } }
export function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000)
  return s < 60 ? t('chat:elapsedSeconds', { seconds: s })
    : s < 3600 ? t('chat:elapsedMinutes', { minutes: Math.floor(s / 60), seconds: s % 60 })
      : t('chat:elapsedHours', { hours: Math.floor(s / 3600), minutes: Math.floor(s % 3600 / 60) })
}

export function activeWorkerCards(cards: ProgressCard[]): ProgressCard[] {
  return cards.filter(card => card.taskId && (card.status === 'running' || card.status === 'question'))
}

/** 요청 아래에 카드를 두고, 끝난 워커 카드만 작업 결과에 연결한다. */
export function cardsByRequest(cards: ProgressCard[], messages: Message[]): Map<string, ProgressCard[]> {
  const groups = new Map<string, ProgressCard[]>()
  const requests = new Map<string, string>()
  const results = new Map<string, string>()
  for (const message of messages) {
    if (message.role === 'worker' && message.kind === 'task_result' && message.taskId) results.set(message.taskId, message.id)
    if (message.role !== 'user' || message.kind === 'lead_change') continue
    for (const sourceId of message.sourceIds ?? []) if (!requests.has(sourceId)) requests.set(sourceId, message.id)
    requests.set(message.id, message.id)
  }
  const placed = new Set<string>()
  for (const card of cards) {
    if (placed.has(card.id)) continue
    const result = card.taskId && card.status !== 'running' && card.status !== 'question' ? results.get(card.taskId) : undefined
    const request = card.requestId && (messages.length ? requests.get(card.requestId) : card.requestId)
    const id = result ?? request
    if (!id) continue
    placed.add(card.id)
    const group = groups.get(id)
    if (group) group.push(card)
    else groups.set(id, [card])
  }
  return groups
}

/** '팀에 맡김' 카드: 알림의 작업 번호로 기존 작업 카드와 결과 메시지를 찾는다(새 상태를 따로 두지 않음) */
export const DISPATCH_LABEL: Record<CardStatus, string> = { get running() { return t('chat:teamRunning') }, get done() { return t('common:done') }, get error() { return t('chat:failed') }, get stopped() { return t('chat:stopped') }, get question() { return t('chat:needsAttention') } }
export function leadProgressLabel(activity: WorkActivity): string | undefined {
  const { background, backgroundTexts, subagents, lead, preparing, stopping, stopFailed } = activity
  if (!background || stopping || stopFailed) return workActivityLabel(activity)
  const label = background === 1 && !subagents && backgroundTexts?.[0]
    ? t('chat:backgroundRunning', { text: backgroundTexts[0] })
    : workActivityLabel(activity)
  return lead || preparing ? `${workActivityLabel({ lead, preparing })} · ${label}` : label
}

export const workerProgressLabel = (activity?: WorkActivity): string => workActivityLabel(activity) ?? DISPATCH_LABEL.running
export function dispatchView(message: Message, cards: ProgressCard[], messages: Message[]): { card?: ProgressCard; result?: Message } | undefined {
  if (message.kind !== 'task_dispatch' || !message.taskId) return
  const card = cards.find(c => c.taskId === message.taskId)
  const result = messages.find(m => m.kind === 'task_result' && m.taskId === message.taskId)
  return card || result ? { card, result } : undefined
}
