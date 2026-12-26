import { useSyncExternalStore, type ReactNode } from 'react'

export type UiSlotName = 'side-panel' | 'status-bar' | 'command-list'
const entries = new Map<UiSlotName, Map<string, ReactNode>>()
const listeners = new Set<() => void>()
let revision = 0
function changed() { revision++; listeners.forEach(listener => listener()) }
export function registerUiSlot(slot: UiSlotName, id: string, content: ReactNode): () => void {
  if (!entries.has(slot)) entries.set(slot, new Map())
  entries.get(slot)!.set(id, content); changed()
  return () => { entries.get(slot)?.delete(id); changed() }
}
export function UiSlot({ name }: { name: UiSlotName }) {
  useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener) } }, () => revision)
  return <div data-ui-slot={name}>{[...(entries.get(name)?.entries() ?? [])].map(([id, content]) => <div key={id}>{content}</div>)}</div>
}
