import { FOLLOW_DIFF_KEY, isFollowDiffTab } from '../follow/changes'
import type { Layout, Placement, SplitSide, TabKind, WorkspaceState } from './types'

export function groupOrder(layout: Layout): string[] {
  return layout.type === 'group' ? [layout.group] : layout.children.flatMap(groupOrder)
}

export function pruneLayout(layout: Layout, keep: (id: string) => boolean): Layout | null {
  if (layout.type === 'group') return keep(layout.group) ? layout : null
  const kept = layout.children.map((child, i) => ({ child: pruneLayout(child, keep), size: layout.sizes[i] })).filter(x => x.child)
  if (kept.length < 2) return kept[0]?.child ?? null
  return { ...layout, children: kept.map(x => x.child!), sizes: kept.map(x => x.size) }
}

const direction = (side: SplitSide) => side === 'left' || side === 'right' ? 'row' : 'column'
const before = (side: SplitSide) => side === 'left' || side === 'top'

function splitGroup(layout: Layout, group: string, side: SplitSide, newGroup: string, nested: boolean): Layout {
  const dir = direction(side)
  const added: Layout = { type: 'group', group: newGroup }
  const insert = (node: Layout): Layout => {
    if (node.type === 'group') return node.group === group
      ? { type: 'split', dir, sizes: [1, 1], children: before(side) ? [added, node] : [node, added] }
      : node
    const index = node.children.findIndex(child => child.type === 'group' && child.group === group)
    if (index < 0 || node.dir !== dir || nested) return { ...node, children: node.children.map(insert) }
    const children = [...node.children], sizes = [...node.sizes], half = sizes[index] / 2
    const at = index + (before(side) ? 0 : 1)
    sizes[index] = half
    sizes.splice(at, 0, half)
    children.splice(at, 0, added)
    return { ...node, children, sizes }
  }
  return insert(layout)
}

type Outer = WorkspaceState['outer']

/** 옆에 연 종류. 그 칸에는 이 책갈피만 있고 나머지 책갈피는 반대 칸에 모인다. */
export function soloKind({ order, solo }: NonNullable<Outer['split']>): TabKind {
  return solo && order.includes(solo) ? solo : order.includes('preview') ? 'preview' : order[1]
}

/** inPane: 나란히 보는 중 가려진 종류를 고르면 책갈피가 모인 칸의 내용만 바꾼다. */
export function selectKindOuter(outer: Outer, kind: TabKind, inPane = false): Outer {
  const { active, split } = outer
  if (active === kind || split?.order.includes(kind)) return { ...outer, active: kind }
  if (!split || !inPane) return { active: kind }
  const solo = soloKind(split)
  return { active: kind, split: { ...split, solo, order: split.order.map(item => item === solo ? item : kind) } }
}

export function planPlacement(state: WorkspaceState, command: Placement) {
  if (command.type === 'beside') {
    const { kind, side } = command
    const { split, active } = state.outer
    const other = side && split?.order.includes(kind) ? split.order.find(item => item !== kind) : undefined
    const anchor = command.anchor ?? other ?? active
    const nextActive = other && !command.anchor ? active : anchor
    if (kind === anchor || (!side && split?.order.includes(kind) && split.order.includes(anchor))) return
    const anchorIndex = split?.order.indexOf(anchor) ?? -1
    const replaced = anchorIndex >= 0 ? split!.order[1 - anchorIndex] : undefined
    const dir = side ? direction(side) : anchorIndex >= 0 ? split!.dir : 'row'
    const oldSlot = split?.dir === dir && anchorIndex >= 0
    const anchorFirst = side ? !before(side) : anchorIndex !== 1
    const order = anchorFirst ? [anchor, kind] : [kind, anchor]
    const sizes = oldSlot ? order.map(item => split!.sizes[item === anchor ? anchorIndex : 1 - anchorIndex]) : [1, 1]
    if (oldSlot && nextActive === active && split!.order[0] === order[0] && split!.order[1] === order[1]) return
    const previous = split && soloKind(split)
    const solo = previous && (anchor === previous || split.order.includes(kind) && split.order.includes(anchor)) ? previous : kind
    return { type: command.type, outer: { active: nextActive, split: { dir, order, sizes, solo } }, replaced: replaced === kind ? undefined : replaced } as const
  }
  if (command.type === 'keepKind' || command.type === 'removeKind') {
    const split = state.outer.split
    if (!split || (command.type === 'removeKind' && !split.order.includes(command.kind))) return
    const active = command.type === 'keepKind' ? command.kind : split.order.find(kind => kind !== command.kind)!
    const removals = split.order.filter(kind => kind !== active).map(kind => ({ kind, remaining: active }))
    return { type: 'outer', outer: { active }, removals } as const
  }
  if (command.type === 'merge' || command.type === 'duplicate') {
    const { kind, groupId } = command
    const pane = state.kinds[kind], group = pane.groups[groupId]
    // Preview는 복제하지 않는다(일반·잠근 Preview가 둘이 되면 안 됨). 옮겨서 나란히 보고 합칠 수는 있다
    if ((kind === 'preview' && command.type === 'duplicate') || !group) return
    if (command.type === 'merge') {
      if (pane.layout.type !== 'split') return
      return { type: 'merge', group: groupId, layout: pruneLayout(pane.layout, id => id === groupId)! } as const
    }
    const id = command.id ?? group.active
    if (!id || !group.tabs.includes(id) || pane.groups[command.newGroup] || state.tabs[command.newTab]) return
    const tab = state.tabs[id]
    const comparison = tab && isFollowDiffTab(tab) ? command.comparison : undefined
    if (tab?.key === FOLLOW_DIFF_KEY && !comparison) return
    const layout = splitGroup(pane.layout, groupId, command.side, command.newGroup, false)
    return { type: 'duplicate', layout, group: command.newGroup, id, newTab: command.newTab, comparison } as const
  }

  const { kind, group } = command
  const pane = state.kinds[kind]
  const target = pane.groups[group]
  if (!target) return
  const id = command.id ?? (command.type === 'edge' && (command.source === 'legacy') ? target.active : undefined)
  const source = id ? Object.values(pane.groups).find(item => item.tabs.includes(id)) : undefined
  if (id && (!source || state.tabs[id]?.kind !== kind)) return
  if (command.type === 'insert') {
    const index = Math.max(0, Math.min(command.index, target.tabs.length - Number(source === target)))
    const layout = pruneLayout(pane.layout, key => key === group || pane.groups[key].tabs.length > Number(source?.id === key))!
    return { type: command.type, layout, index, group, id: command.id } as const
  }
  if (pane.groups[command.newGroup] || !target.tabs.length) return
  if (source === target && target.tabs.length === 1 && command.source !== 'legacy') return
  if (command.source === 'legacy' && (!target.active || (source && source !== target))) return
  let layout = splitGroup(pane.layout, group, command.side, command.newGroup, command.source === 'legacy')
  const removed = source !== target && source?.tabs.length === 1 ? source.id : undefined
  if (removed) layout = pruneLayout(layout, key => key !== removed)!
  return { type: command.type, layout, id, group: command.newGroup, removed } as const
}

export type Bounds = { left: number; top: number; width: number; height: number }

export function dropSide(bounds: Bounds, x: number, y: number): SplitSide | undefined {
  if (!bounds.width || !bounds.height) return
  const horizontal = (x - bounds.left) / bounds.width
  const vertical = (y - bounds.top) / bounds.height
  const closest = Math.min(horizontal, 1 - horizontal, vertical, 1 - vertical)
  if (closest > .25) return
  if (closest === horizontal) return 'left'
  if (closest === 1 - horizontal) return 'right'
  return closest === vertical ? 'top' : 'bottom'
}

export function tabInsertion(tabs: string[], dragged: string, target: string | undefined, after: boolean) {
  const targetIndex = target === undefined ? tabs.length : tabs.indexOf(target)
  if (targetIndex < 0) return
  const boundary = targetIndex + Number(target !== undefined && after)
  const from = tabs.indexOf(dragged)
  const index = boundary - Number(from >= 0 && from < boundary)
  return index === from ? undefined : index
}

export const SPLIT_HANDLE_SIZE = 8

export function groupBounds(layout: Layout, group: string, bounds: Bounds): Bounds | undefined {
  if (layout.type === 'group') return layout.group === group ? bounds : undefined
  const row = layout.dir === 'row'
  const extent = Math.max(0, (row ? bounds.width : bounds.height) - (layout.children.length - 1) * SPLIT_HANDLE_SIZE)
  const total = layout.sizes.reduce((sum, size) => sum + size, 0)
  let offset = 0
  for (const [index, child] of layout.children.entries()) {
    const size = extent * layout.sizes[index] / total
    const rect = {
      left: bounds.left + (row ? offset : 0),
      top: bounds.top + (row ? 0 : offset),
      width: row ? size : bounds.width,
      height: row ? bounds.height : size
    }
    const found = groupBounds(child, group, rect)
    if (found) return found
    offset += size + SPLIT_HANDLE_SIZE
  }
}
