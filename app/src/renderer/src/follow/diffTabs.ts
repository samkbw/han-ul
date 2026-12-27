import { t } from '../../../shared/i18n'
import { createContext, useSyncExternalStore } from 'react'
import type { GitDiffResult } from '@shared/ipc-types'
import { baseName } from '../api'
import type { OpenTab } from '../workspace/store'
import { FOLLOW_DIFF_KEY } from './changes'

export type FileDiffList = { type: 'files'; paths: string[] }
export const ResultDiff = createContext<((conversationId: string, path: string) => void) | undefined>(undefined)

export const followDiffTab: OpenTab = { kind: 'activity', key: FOLLOW_DIFF_KEY, get title() { return t('workspace:aiTask') } }

export type FollowDiff = GitDiffResult & {
  projectId: string; path: string; started: number
  onPresented: (visible: boolean) => void
  /** 무엇과 무엇을 비교하는지(예: 작업 시작 전 ↔ 지금) */
  label: string
  groupId?: string
}
// 작업 영역은 탭 상태를 디스크에 저장하므로 비교할 파일 내용은 메모리에 둔다.
let snapshot: FollowDiff | undefined
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function setFollowDiff(next: FollowDiff | undefined) {
  snapshot = next
  for (const listener of listeners) listener()
}
export function useFollowDiff(projectId: string) {
  const diff = useSyncExternalStore(subscribe, () => snapshot)
  return diff?.projectId === projectId ? diff : undefined
}

export function workingDiffTab(paths: string[]): OpenTab & { kind: 'diff' } {
  const state: FileDiffList = { type: 'files', paths: paths.slice(0, 1) }
  return { kind: 'diff', key: `작업 파일:${paths[0]}`, title: baseName(paths[0]), state }
}
