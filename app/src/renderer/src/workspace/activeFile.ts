import type { GitDiffRequest } from '../../../shared/ipc-types'
import { FOLLOW_DIFF_KEY, type PinnedFollowDiff } from '../follow/changes'
import type { FilePreviewState } from '../preview/files'
import { expandedGroup, kindVisible } from './store'
import { fileModelId, type WorkspaceState } from './types'

export function visibleEditorTab(state: WorkspaceState) {
  const expanded = expandedGroup(state)
  if (expanded && expanded.kind !== 'file') return
  if (state.outer.active !== 'file' && !state.outer.split?.order.includes('file')) return
  const pane = state.kinds.file
  const id = pane.groups[expanded?.groupId ?? pane.focusedGroup]?.active
  return id ? state.tabs[id] : undefined
}

export function followDiffVisible(state: WorkspaceState) {
  const expanded = expandedGroup(state)
  return (['activity', 'diff'] as const).some(kind => kindVisible(state, kind) && (!expanded || expanded.kind === kind)
    && Object.values(state.kinds[kind].groups).some(group => kind === 'activity'
      ? group.tabs.some(id => state.tabs[id]?.key === FOLLOW_DIFF_KEY)
      : !!group.active && state.tabs[group.active]?.key === FOLLOW_DIFF_KEY))
}

type ActivePathContext = {
  projectId: string
  workspaceProjectId: string | null
  getFile: (id: string) => { projectId: string; relPath: string; outside?: boolean } | undefined
  followDiff?: { projectId: string; path: string }
}

export function activeWorkspacePath(state: WorkspaceState, { projectId, workspaceProjectId, getFile, followDiff }: ActivePathContext): string | null {
  if (workspaceProjectId !== projectId) return null
  const kind = state.outer.active
  const pane = state.kinds[kind]
  const id = pane?.groups[pane.focusedGroup]?.active
  const tab = id ? state.tabs[id] : undefined
  if (!tab || tab.kind !== kind) return null

  let path: string | undefined
  if (tab.kind === 'file') {
    const file = getFile(fileModelId(tab))
    if (file?.projectId === projectId && !file.outside) path = file.relPath
  } else if (tab.kind === 'preview') {
    const preview = tab.state as FilePreviewState | undefined
    if (preview && 'format' in preview && !('source' in preview)) {
      const file = preview.sourceId ? getFile(preview.sourceId) : undefined
      if (!file) path = tab.key
      else if (file.projectId === projectId && !file.outside) path = file.relPath
    }
  } else if (tab.kind === 'diff' || (tab.kind === 'activity' && tab.key === FOLLOW_DIFF_KEY)) {
    if (tab.key === FOLLOW_DIFF_KEY) {
      if (followDiff?.projectId === projectId) path = followDiff.path
    } else {
      const diff = tab.state as GitDiffRequest | { type: 'files'; paths: string[] } | PinnedFollowDiff | undefined
      if (diff && typeof diff === 'object') {
        if ('type' in diff && diff.type === 'files') path = diff.paths?.[0]
        else if ('type' in diff && diff.type === 'follow-file') path = diff.path
        else if ('repo' in diff && diff.repo && diff.path) path = diff.repo === '.' ? diff.path : `${diff.repo}/${diff.path}`
      }
    }
  }

  if (typeof path !== 'string') return null
  const relative = path.replaceAll('\\', '/')
  return relative && !/^(?:\/|[a-z]:)/i.test(relative) && !relative.split('/').includes('..') ? relative : null
}
