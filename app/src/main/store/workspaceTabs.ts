import { migrateWorkspace } from '../../renderer/src/workspace/store'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileModelId, type WorkspaceState, type Layout, type LegacyWorkspaceState } from '../../renderer/src/workspace/types'
import { groupOrder, pruneLayout } from '../../renderer/src/workspace/layout'
import type { DB } from './db'
import { readSetting, saveSetting } from './settings'
import { log } from '../log'
import { gitDiffLabel, type GitDiffRequest } from '../../shared/ipc-types'
import { isFollowDiffTab } from '../../renderer/src/follow/changes'

export function validateWorkspace(value: unknown): asserts value is WorkspaceState {
  if (!value || typeof value !== 'object') throw new Error('작업 영역 상태를 확인해 주세요.')
  const s = value as WorkspaceState
  if (!s.tabs || !s.kinds || !s.outer || !s.kinds[s.outer.active]) throw new Error('작업 영역 종류를 확인해 주세요.')
  const outer = s.outer.split
  if (outer && (!['row', 'column'].includes(outer.dir) || !Array.isArray(outer.order) || outer.order.length < 2 || new Set(outer.order).size !== outer.order.length || outer.order.some(k => !s.kinds[k]) || !outer.order.includes(s.outer.active) || !Array.isArray(outer.sizes) || outer.sizes.length !== outer.order.length || outer.sizes.some(n => !Number.isFinite(n) || n <= 0))) throw new Error('바깥 분할을 확인해 주세요.')
  const seen = new Set<string>()
  const modelKeys = new Map<string, string>()
  for (const [kind, pane] of Object.entries(s.kinds)) {
    if (!pane.groups || !pane.groups[pane.focusedGroup]) throw new Error('작업 영역 그룹을 확인해 주세요.')
    const groups = new Set<string>()
    const layout = (l: Layout, depth = 0): void => {
      if (!l || depth > 30) throw new Error('작업 영역 분할을 확인해 주세요.')
      if (l.type === 'group') {
        if (!pane.groups[l.group] || groups.has(l.group)) throw new Error('작업 영역 그룹이 중복되었습니다.')
        groups.add(l.group); return
      }
      if (l.type !== 'split' || !['row', 'column'].includes(l.dir) || !Array.isArray(l.children) || l.children.length < 2 || !Array.isArray(l.sizes) || l.children.length !== l.sizes.length || l.sizes.some(n => !Number.isFinite(n) || n <= 0)) throw new Error('작업 영역 분할 크기를 확인해 주세요.')
      l.children.forEach(c => layout(c, depth + 1))
    }
    layout(pane.layout)
    for (const [id, g] of Object.entries(pane.groups)) {
      if (g.id !== id || !groups.has(id) || !Array.isArray(g.tabs) || (g.active !== undefined && !g.tabs.includes(g.active))) throw new Error('작업 영역 활성 탭을 확인해 주세요.')
      let preview = 0
      for (const id of g.tabs) {
        const t = s.tabs[id]
        if (!t || t.id !== id || seen.has(id) || t.kind !== kind || typeof t.key !== 'string' || typeof t.title !== 'string' || typeof t.pinned !== 'boolean' || typeof t.preview !== 'boolean' || t.pinned === t.preview) throw new Error('작업 영역 탭을 확인해 주세요.')
        if (t.modelId !== undefined && (t.kind !== 'file' || typeof t.modelId !== 'string' || !t.modelId)) throw new Error('편집기 모델을 확인해 주세요.')
        if (t.kind === 'file') {
          const model = fileModelId(t), key = t.key.toLowerCase()
          if (modelKeys.has(model) && modelKeys.get(model) !== key) throw new Error('편집기 모델이 서로 다른 파일을 참조합니다.')
          modelKeys.set(model, key)
        }
        seen.add(id); if (t.preview && !isFollowDiffTab(t)) preview++
      }
      if (preview > 1) throw new Error('미리보기 탭이 중복되었습니다.')
    }
  }
  if (seen.size !== Object.keys(s.tabs).length) throw new Error('작업 영역 탭이 그룹에 없습니다.')
}
export function saveWorkspace(db: DB, projectId: string, state: WorkspaceState): void {
  validateWorkspace(state)
  saveSetting(db, `workspace.state:${projectId}`, JSON.stringify(state))
}
export function readWorkspace(db: DB, projectId: string, root: string): WorkspaceState | null {
  const raw = readSetting(db, `workspace.state:${projectId}`)
  if (!raw) return null
  const started = performance.now()
  try {
    const parsed = JSON.parse(raw) as WorkspaceState | LegacyWorkspaceState
    const s = migrateWorkspace(parsed); validateWorkspace(s)
    if (!('kinds' in parsed)) log.info('workspace', `migrate ${projectId} ${Math.round(performance.now() - started)}ms`)
    for (const tab of Object.values(s.tabs)) {
      if (tab.kind !== 'diff' || !tab.key.endsWith(' (스테이징됨)')) continue
      const request = tab.state as GitDiffRequest | undefined
      if (!request?.staged || request.indexOnly !== undefined || typeof request.path !== 'string') continue
      const staged = { ...request, indexOnly: true }
      tab.state = staged
      tab.title = `${path.basename(request.path)} · ${gitDiffLabel(staged)}`
    }
    let dropped = false
    for (const tab of Object.values(s.tabs)) if (tab.kind === 'file' && !existsSync(path.resolve(root, tab.key))) {
      dropped = true
      delete s.tabs[tab.id]
      for (const group of Object.values(s.kinds.file.groups)) {
        group.tabs = group.tabs.filter(id => id !== tab.id)
        if (group.active === tab.id) group.active = group.tabs[0]
      }
      log.info('workspace', `restore drop missing file ${tab.key}`)
    }
    if (dropped) {
      const pane = s.kinds.file, order = groupOrder(pane.layout)
      const keep = new Set(order.filter(id => pane.groups[id].tabs.length))
      if (!keep.size) keep.add(pane.focusedGroup)
      pane.layout = pruneLayout(pane.layout, id => keep.has(id))!
      for (const id of order) if (!keep.has(id)) delete pane.groups[id]
      if (!keep.has(pane.focusedGroup)) pane.focusedGroup = [...keep][0]
    }
    log.info('workspace', `restore ${projectId} ${Object.keys(s.tabs).length} tabs ${Math.round(performance.now() - started)}ms`)
    return s
  } catch (e) { log.error('workspace', `restore ${projectId}: ${String(e)}`); return null }
}
