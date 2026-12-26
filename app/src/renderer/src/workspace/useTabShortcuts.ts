// 가운데 탭 단축키: 닫기·다시 열기·최근에 본 탭으로 옮기기
import { useEffect, useRef, type RefObject } from 'react'
import { useShortcut } from '../shortcuts'
import type { useWorkspaceStore } from './store'
import type { Tab } from './types'

export function useTabShortcuts({ enabled, projectId, workspace, closed, close, reopen }: {
  enabled: boolean; projectId: string | null; workspace: ReturnType<typeof useWorkspaceStore>; closed: RefObject<Tab[]>
  close: (id: string) => void; reopen: (tab: Tab) => void
}): void {
  const { state } = workspace
  const pane = state.kinds[state.outer.active]
  const group = pane.groups[pane.focusedGroup]
  const active = group?.active
  const recent = useRef<string[]>([]) // 최근에 본 순서
  const cycle = useRef<{ ids: string[]; index: number } | null>(null) // Ctrl을 누르고 있는 동안의 순서
  const see = (id?: string) => { if (id) recent.current = [id, ...recent.current.filter(each => each !== id)] }
  const latest = useRef(active)
  latest.current = active
  useEffect(() => { if (!cycle.current) see(active) }, [active])
  useEffect(() => { recent.current = []; cycle.current = null; closed.current = []; see(latest.current) }, [projectId])
  useEffect(() => {
    const end = () => { if (cycle.current) { cycle.current = null; see(latest.current) } }
    const up = (event: KeyboardEvent) => { if (event.key === 'Control') end() }
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', end)
    window.addEventListener('pointerdown', end, true)
    return () => {
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', end)
      window.removeEventListener('pointerdown', end, true)
    }
  }, [])
  const step = (by: 1 | -1) => {
    const tabs = group?.tabs ?? []
    if (tabs.length < 2) return
    const known = recent.current.filter(id => tabs.includes(id))
    const ids = [...known, ...tabs.filter(id => !known.includes(id))]
    // 웹 페이지 안에서는 Ctrl을 뗀 것을 알 수 없으므로, 보고 있는 탭이 다르면 새로 시작한다
    const going = cycle.current
    const now = going && going.ids[going.index] === active && going.ids.length === ids.length
      ? going : { ids, index: Math.max(0, ids.indexOf(active ?? '')) }
    cycle.current = now
    now.index = (now.index + by + now.ids.length) % now.ids.length
    workspace.activate(now.ids[now.index])
  }
  useShortcut('closeTab', () => { if (!active) return false; close(active) }, enabled)
  useShortcut('reopenTab', () => { const tab = closed.current.pop(); if (tab) reopen(tab) }, enabled)
  useShortcut('nextTab', () => step(1), enabled)
  useShortcut('previousTab', () => step(-1), enabled)
}
