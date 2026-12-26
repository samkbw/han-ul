import { createContext } from 'react'
import type { GitDiffRequest } from '@shared/ipc-types'
import type { TurnCount } from './useFollow'
import type { ChangedFile } from './changes'

/** 왼쪽 Git에서 고른 파일을 가운데 따라 보기 탭 하나로 비교한다(따라 보기가 켜져 있을 때만). */
export type FollowGitLink = {
  groups: readonly FollowGroup[]
  turnCounts: ReadonlyMap<string, TurnCount>
  pickTurn: (path: string, groupId: string) => void
  pickGit?: (request: GitDiffRequest, path: string, label: string) => void
}
export type FollowGroup = { id: string; title: string; team: boolean; files: readonly ChangedFile[] }
export const FollowGit = createContext<FollowGitLink | undefined>(undefined)

export const turnListRequests = new EventTarget()
export function showTurnList(groupId: string) {
  console.info('[따라보기] AI 작업 목록 보기', groupId)
  turnListRequests.dispatchEvent(new CustomEvent('show', { detail: groupId }))
}
