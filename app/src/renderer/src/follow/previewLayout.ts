import type { WorkspaceState } from '../workspace/types'

export type FollowPreviewMode = 'both' | 'preview' | 'diff'
const storageKey = (projectId: string) => `hanul.followPreview.${projectId}`

export function readFollowPreviewMode(projectId: string): FollowPreviewMode {
  try {
    const mode = localStorage.getItem(storageKey(projectId))
    return mode === 'preview' || mode === 'diff' ? mode : 'both'
  } catch { return 'both' }
}
export function diffBesidePreview(state: WorkspaceState) {
  const order = state.outer.split?.order
  return !!order?.includes('diff') && order.includes('preview')
}

export function followPreviewModeForSelection({ active, split }: WorkspaceState['outer']): FollowPreviewMode | undefined {
  const visible = split?.order ?? [active]
  if (visible.includes('preview')) return visible.includes('diff') ? 'both' : 'preview'
  if (visible.includes('diff')) return 'diff'
}
