import { t } from '../../../shared/i18n'
import { FOLLOW_DIFF_KEY } from '../follow/changes'
import type { FollowKind } from '../follow/activityKinds'
import type { Tab, WorkspaceState } from './types'

export const activityTabs = [
  { kind: 'diff', label: 'Diff' },
  { kind: 'preview', label: 'Preview' },
  { kind: 'browser', get label() { return t('workspace:browser') } },
  { kind: 'addon', get label() { return t('common:addons') } }
] as const

export function activityContentName(kind: FollowKind, tab?: Pick<Tab, 'key' | 'title'>, diffPath?: string) {
  if (!tab) return undefined
  if (kind === 'browser' || kind === 'addon') return tab.title.trim() || tab.key
  const path = kind === 'diff' ? diffPath : tab.key
  return path?.split(/[\\/]/).at(-1)
}

export function activityKind(tab: Pick<Tab, 'kind' | 'key' | 'state'> | undefined): FollowKind | undefined {
  if (tab?.kind !== 'activity') return
  if (tab.key === FOLLOW_DIFF_KEY) return 'diff'
  return (tab.state as { view?: 'preview' | 'browser' | 'addon' } | undefined)?.view
}

export function activityTab(state: WorkspaceState, kind: FollowKind) {
  return Object.values(state.tabs).find(tab => activityKind(tab) === kind)
}
