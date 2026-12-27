import { t } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import type { WorkerTabAction, WorkerTabState } from '../../shared/ipc-types'
import { log } from '../log'
import type { DB } from './db'
import { readSetting, saveSetting } from './settings'

const key = (id: string) => `worker.tabs:${id}`
// 미리보기는 저장한 DB 연결이 살아 있는 동안에만 복원한다.
const previewRunIds = new WeakMap<DB, string>()

function withoutPreview(state: WorkerTabState): WorkerTabState {
  return {
    open: state.open.filter(task => task !== state.preview),
    selected: state.selected === state.preview ? null : state.selected,
    preview: null
  }
}

function updateWorkerTabs(state: WorkerTabState, action: WorkerTabAction): WorkerTabState {
  if (action.type === 'lead') return withoutPreview({ ...state, selected: null })
  const id = action.taskId
  if (action.type === 'open') {
    if (state.open.includes(id)) return { ...state, selected: id }
    const open = state.preview === null ? [...state.open, id] : state.open.map(task => task === state.preview ? id : task)
    return { open, selected: id, preview: id }
  }
  if (action.type === 'pin') return state.preview === id ? { ...state, preview: null } : state
  if (action.type === 'unpin') {
    if (!state.open.includes(id) || state.preview === id) return state
    return {
      open: state.open.filter(task => task !== state.preview),
      selected: state.selected === state.preview && state.preview !== null ? id : state.selected,
      preview: id
    }
  }
  return {
    open: state.open.filter(task => task !== id),
    selected: state.selected === id ? null : state.selected,
    preview: state.preview === id ? null : state.preview
  }
}

function readWorkerTabs(db: DB, id: string, taskIds: ReadonlySet<string>): WorkerTabState {
  try {
    const stored = JSON.parse(readSetting(db, key(id)) ?? 'null') as (Partial<WorkerTabState> & { previewRunId?: string }) | null
    if (Array.isArray(stored?.open)) {
      const open = [...new Set(stored.open.filter(task => typeof task === 'string' && taskIds.has(task)))]
      const state = {
        open,
        selected: stored.selected && open.includes(stored.selected) ? stored.selected : null,
        preview: stored.preview && open.includes(stored.preview) ? stored.preview : null
      }
      return stored.previewRunId && stored.previewRunId === previewRunIds.get(db) ? state : withoutPreview(state)
    }
  } catch { /* 잘못 저장된 탭은 초기화한다. */ }
  return { open: [], selected: null, preview: null }
}

function saveWorkerTabs(db: DB, id: string, state: WorkerTabState): void {
  if (state.preview === null) {
    saveSetting(db, key(id), JSON.stringify(state))
    return
  }
  let previewRunId = previewRunIds.get(db)
  if (!previewRunId) {
    previewRunId = randomUUID()
    previewRunIds.set(db, previewRunId)
  }
  saveSetting(db, key(id), JSON.stringify({ ...state, previewRunId }))
}

export function workerTabs(db: DB, id: string, taskIds: ReadonlySet<string>, action?: WorkerTabAction): WorkerTabState {
  let state = readWorkerTabs(db, id, taskIds)
  if (action) {
    if (action.type !== 'lead' && (!['open', 'close', 'pin', 'unpin'].includes(action.type) || !taskIds.has(action.taskId))) throw new Error(t('main:missingTask'))
    const previousPreview = state.preview
    state = updateWorkerTabs(state, action)
    saveWorkerTabs(db, id, state)
    if (action.type === 'lead' && previousPreview !== null) {
      log.info('worker-view', `preview closed on lead ${id} ${previousPreview}`)
    } else if (previousPreview !== null && state.preview !== null && previousPreview !== state.preview) {
      log.info('worker-view', `tab replace ${id} ${previousPreview} -> ${state.preview}`)
    }
  }
  return state
}

export function rekeyWorkerTabs(db: DB, from: string, to: string): void {
  const stored = readSetting(db, key(from))
  if (stored === undefined) return
  saveSetting(db, key(to), stored)
  db.prepare('DELETE FROM settings WHERE key=?').run(key(from))
}
