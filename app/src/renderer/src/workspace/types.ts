import type { editor } from 'monaco-editor'
import type { PinnedFollowDiff } from '../follow/changes'
import type { FollowKind } from '../follow/activityKinds'

export type TabKind = 'file' | 'preview' | 'browser' | 'diff' | 'activity'
export type Tab = { id: string; kind: TabKind; key: string; title: string; pinned: boolean; preview: boolean; state?: unknown; modelId?: string; editorView?: Pick<editor.ICodeEditorViewState, 'cursorState' | 'viewState'> }
export type Group = { id: string; tabs: string[]; active?: string }
export type Layout = { type: 'group'; group: string } | { type: 'split'; dir: 'row' | 'column'; sizes: number[]; children: Layout[] }
export type KindState = { groups: Record<string, Group>; layout: Layout; focusedGroup: string }

export type WorkspaceState = { expanded?: GroupTarget; activityOrder?: FollowKind[]; recentActivity?: FollowKind[]; tabs: Record<string, Tab>; kinds: Record<TabKind, KindState>; outer: { active: TabKind; split?: { dir: "row" | "column"; sizes: number[]; order: TabKind[]; solo?: TabKind } } }
export type LegacyWorkspaceState = KindState & { tabs: Record<string, Tab> }

export type GroupTarget = { kind: TabKind; groupId: string }
export type CloseTarget =
  | { tabId: string; scope?: 'others' | 'right' | 'saved' }
  | GroupTarget
  | { scope: 'workspace' }
export type PaneRemoval = { kind: TabKind; remaining: TabKind }

export const fileModelId = (tab: Tab): string => tab.modelId ?? tab.id

export type SplitSide = 'left' | 'right' | 'top' | 'bottom'
export type Placement =
  | { type: 'keepKind'; kind: TabKind }
  | { type: 'removeKind'; kind: TabKind }
  | ({ type: 'merge' } & GroupTarget)
  | ({ type: 'duplicate'; side: SplitSide; newGroup: string; newTab: string; id?: string; comparison?: PinnedFollowDiff } & GroupTarget)
  | { type: 'beside'; kind: TabKind; anchor?: TabKind; side?: SplitSide }
  | { type: 'edge'; kind: TabKind; group: string; side: SplitSide; newGroup: string; source: 'drop' | 'legacy'; id?: string }
  | { type: 'insert'; kind: TabKind; group: string; id: string; index: number }
