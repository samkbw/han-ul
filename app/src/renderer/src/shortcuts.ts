// 단축키 실행: 커서가 있는 곳을 먼저 보고, 한울이 처리한 키는 다른 동작(기본 메뉴 등)으로 이어지지 않게 한다.
import { useEffect, useEffectEvent, useSyncExternalStore } from 'react'
import { findShortcut, keyLabel, keyOf, startsChord, strokeOf, type ShortcutId, type ShortcutKeys, type ShortcutPlace } from '../../shared/shortcuts'
import { api } from './api'

/** false를 돌려주면 처리하지 않은 것으로 보고 키를 그대로 넘긴다 */
type Handler = (target: Element | null) => void | boolean
const handlers = new Map<ShortcutId, Set<Handler>>()
const MODAL = '[aria-modal="true"]'
const CHORD_MS = 2000
let chord: { stroke: string; at: number } | undefined
let recorder: ((event: KeyboardEvent) => void) | undefined

// 사용자가 바꾼 키(모든 창이 같은 값을 쓴다)
let keys: ShortcutKeys = {}
const watchers = new Set<() => void>()
function applyKeys(next: ShortcutKeys): void {
  keys = next
  watchers.forEach(watch => watch())
}
export async function saveKeys(next: ShortcutKeys): Promise<void> { applyKeys(await api.invoke('settings.shortcuts', next)) }
const watchKeys = (watch: () => void) => { watchers.add(watch); return () => { watchers.delete(watch) } }
export const useShortcutKeys = (): ShortcutKeys => useSyncExternalStore(watchKeys, () => keys, () => keys)
/** 메뉴에 보일 키. 없으면 빈 글자 */
export function useKeyLabel(id: ShortcutId): string {
  const key = keyOf(id, useShortcutKeys())
  return key ? keyLabel(key) : ''
}
/** 버튼 설명 뒤에 붙일 키 */
export function useKeyHint(id: ShortcutId): string {
  const label = useKeyLabel(id)
  return label && ` (${label})`
}

export function runShortcut(id: ShortcutId, target: Element | null): boolean {
  for (const handler of handlers.get(id) ?? []) if (handler(target) !== false) {
    console.info(`[단축키] ${id}`)
    return true
  }
  return false
}

/** 지금 화면에서 쓸 수 있는 단축키인지 */
export const hasShortcut = (id: ShortcutId): boolean => !!handlers.get(id)?.size

function placeOf(target: Element | null): ShortcutPlace {
  if (target?.closest('.xterm-host')) return 'terminal'
  return target?.closest('.monaco-editor') ? 'editor' : 'app'
}

function onKey(event: KeyboardEvent): void {
  if (recorder) {
    event.preventDefault()
    event.stopPropagation()
    recorder(event)
    return
  }
  const stroke = strokeOf({ code: event.code, ctrl: event.ctrlKey, shift: event.shiftKey, alt: event.altKey, meta: event.metaKey })
  if (!stroke) return
  const target = event.target instanceof Element ? event.target : null
  const place = placeOf(target)
  const before = chord && event.timeStamp - chord.at < CHORD_MS ? chord.stroke : undefined
  if (!event.repeat) chord = undefined
  const id = findShortcut(stroke, keys, place, before)
  // 편집기의 이어 누르는 키는 편집기가 처리한다(shortcutsEditor.ts)
  if (id && before && place === 'editor' && keyOf(id, keys) !== stroke) return
  if (!id) {
    if (!event.repeat && startsChord(stroke, keys)) chord = { stroke, at: event.timeStamp }
    return
  }
  if (!handlers.get(id)?.size) return
  let handled: boolean
  if (id === 'stopAi') handled = !event.isComposing && !event.repeat && runShortcut(id, target)
  else if (document.querySelector(MODAL) || (event.repeat && id !== 'nextTab' && id !== 'previousTab')) handled = true
  else handled = runShortcut(id, target)
  if (!handled) return
  event.preventDefault()
  event.stopPropagation()
}

/** 앱이 뜰 때 한 번 부른다 */
export function startShortcuts(): void {
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('blur', () => { chord = undefined })
  api.onBrowser(event => {
    // 웹 페이지에 커서가 있을 때 누른 한울 단축키는 메인이 알려 준다
    if (event.type === 'shortcut' && !document.querySelector(MODAL)) runShortcut(event.id, null)
    if (event.type === 'shortcutKeys') applyKeys(event.keys)
  })
  void api.invoke('settings.shortcuts').then(applyKeys).catch(error => console.error('[단축키] 설정 읽기 오류', error))
}

export function useShortcut(id: ShortcutId, handler: Handler, enabled = true): void {
  const call = useEffectEvent(handler)
  useEffect(() => {
    if (!enabled) return
    const entry: Handler = target => call(target)
    const set = handlers.get(id) ?? new Set<Handler>()
    handlers.set(id, set.add(entry))
    return () => { set.delete(entry) }
  }, [id, enabled])
}

/** 새 단축키를 고르는 동안 누른 키를 모두 받는다 */
export function useKeyRecorder(onPress: (event: KeyboardEvent) => void): void {
  const call = useEffectEvent(onPress)
  useEffect(() => {
    const mine = (event: KeyboardEvent) => call(event)
    recorder = mine
    return () => { if (recorder === mine) recorder = undefined }
  }, [])
}

/** 열린 창·메뉴가 있으면 Esc는 그것을 닫는 데 쓴다 */
export function escapeTaken(): boolean {
  const open = document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], .tree-menu, .advanced-explorer-menu, .modal-backdrop, .composer [aria-expanded="true"]')
  return [...open].some(node => node.getClientRects().length > 0)
}
