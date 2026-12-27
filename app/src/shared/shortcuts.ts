// 한울 단축키 목록. 단축키를 더할 때는 여기에 한 줄을 넣고, 동작하는 화면에서 useShortcut(이름, 동작)을 부른다.
// 키는 'Ctrl+Shift+KeyN'처럼 적고, 이어 누르는 키는 한 칸 띄워 적는다. 사용자가 바꾼 키는 설정에 따로 저장한다.
import { t } from './i18n'
type Shortcut = {
  label: string
  key: string
  /** 아래 셋은 기본 키를 쓸 때만 따진다(사용자가 고른 키는 어디서든 한울이 받는다) */
  /** 터미널에 커서가 있으면 터미널에 맡긴다 */
  terminal?: false
  /** 편집기에 커서가 있으면 편집기에 맡긴다 */
  editor?: false
  /** 브라우저 탭의 웹 페이지에 커서가 있으면 페이지에 맡긴다 */
  web?: false
}

export const SHORTCUTS = {
  newConversation: { get label() { return t('main:newChat') }, key: 'Ctrl+KeyN', terminal: false },
  newWindow: { get label() { return t('main:newWindow') }, key: 'Ctrl+Shift+KeyN' },
  openFile: { get label() { return t('main:openFile') }, key: 'Ctrl+KeyO' },
  openFolder: { get label() { return t('main:openFolder') }, key: 'Ctrl+KeyK Ctrl+KeyO', web: false },
  openRecent: { get label() { return t('main:recentProjects') }, key: 'Ctrl+KeyR', terminal: false, web: false },
  findFile: { get label() { return t('main:findFile') }, key: 'Ctrl+KeyP', terminal: false },
  save: { get label() { return t('common:save') }, key: 'Ctrl+KeyS', web: false },
  closeTab: { get label() { return t('main:closeTab') }, key: 'Ctrl+KeyW' },
  reopenTab: { get label() { return t('main:reopenTab') }, key: 'Ctrl+Shift+KeyT' },
  nextTab: { get label() { return t('main:nextTab') }, key: 'Ctrl+Tab' },
  previousTab: { get label() { return t('main:previousTab') }, key: 'Ctrl+Shift+Tab' },
  split: { get label() { return t('main:split') }, key: 'Ctrl+Backslash' },
  sidebar: { get label() { return t('main:sidebar') }, key: 'Ctrl+KeyB' },
  explorer: { get label() { return t('main:explorer') }, key: 'Ctrl+Shift+KeyE' },
  search: { get label() { return t('main:search') }, key: 'Ctrl+Shift+KeyF' },
  git: { label: 'Git', key: 'Ctrl+Shift+KeyG' },
  terminal: { get label() { return t('main:terminal') }, key: 'Ctrl+Backquote' },
  build: { get label() { return t('main:build') }, key: 'Ctrl+Shift+KeyB', terminal: false, web: false },
  devTools: { get label() { return t('main:devTools') }, key: 'F12' },
  stopAi: { get label() { return t('main:stopAi') }, key: 'Escape', terminal: false, editor: false, web: false }
} as const satisfies Record<string, Shortcut>

export type ShortcutId = keyof typeof SHORTCUTS
/** 사용자가 바꾼 키만 담는다. null은 키를 없앤 것 */
export type ShortcutKeys = Partial<Record<ShortcutId, string | null>>
export type ShortcutPlace = 'app' | 'terminal' | 'editor' | 'web'
export const SHORTCUT_IDS = Object.keys(SHORTCUTS) as ShortcutId[]

type Pressed = { code: string; ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }

/** 누른 키를 적는 글자로. Windows 키와 함께 누른 것은 쓰지 않는다 */
export function strokeOf(key: Pressed): string | undefined {
  if (key.meta || !key.code || /^(Control|Shift|Alt|Meta)/.test(key.code)) return
  return `${key.ctrl ? 'Ctrl+' : ''}${key.alt ? 'Alt+' : ''}${key.shift ? 'Shift+' : ''}${key.code}`
}

export function keyOf(id: ShortcutId, keys: ShortcutKeys): string | null {
  const own = keys[id]
  return own === undefined ? SHORTCUTS[id].key : own
}

/** 누른 키와 커서 위치에 맞는 단축키. before는 바로 앞에 누른 키 */
export function findShortcut(stroke: string | undefined, keys: ShortcutKeys, place: ShortcutPlace = 'app', before?: string): ShortcutId | undefined {
  if (!stroke) return
  const match = (key: string) => SHORTCUT_IDS.find(id => keyOf(id, keys) === key &&
    !(place !== 'app' && keys[id] === undefined && (SHORTCUTS[id] as Shortcut)[place] === false))
  return (before && match(`${before} ${stroke}`)) || match(stroke)
}

/** 이어 누르는 단축키의 첫 키인지 */
export const startsChord = (stroke: string, keys: ShortcutKeys): boolean => SHORTCUT_IDS.some(id => keyOf(id, keys)?.startsWith(`${stroke} `))

// 글자 편집·목록 이동처럼 어디서나 쓰는 기본 키는 단축키로 쓰지 못한다
const FIXED = new Set(['Ctrl+KeyA', 'Ctrl+KeyC', 'Ctrl+KeyV', 'Ctrl+KeyX', 'Ctrl+KeyY', 'Ctrl+KeyZ', 'Ctrl+Shift+KeyZ', 'F2', 'Alt+F4'])
const STROKE = /^(Ctrl\+)?(Alt\+)?(Shift\+)?([A-Za-z][A-Za-z0-9]*)$/

/** 단축키로 쓸 수 없으면 그 까닭 */
export function keyProblem(key: string): string | undefined {
  const strokes = key.split(' ')
  if (strokes.length > 2) return t('main:tooManyKeys')
  for (const stroke of strokes) {
    const [, ctrl, alt, , code] = STROKE.exec(stroke) ?? []
    if (!code) return t('main:invalidKey')
    if (FIXED.has(stroke) || code === 'Enter') return t('main:reservedKey', { key: keyLabel(stroke) })
    if (!ctrl && !alt && !/^F\d+$/.test(code)) return t('main:modifier')
  }
}

/** 같은 키이거나, 하나가 다른 하나의 첫 키라서 함께 쓸 수 없는 단축키 */
export function conflictsOf(id: ShortcutId, key: string, keys: ShortcutKeys): ShortcutId[] {
  return SHORTCUT_IDS.filter(other => {
    const used = other !== id && keyOf(other, keys)
    return used && (used === key || used.startsWith(`${key} `) || key.startsWith(`${used} `))
  })
}

/** id의 키를 바꾼 결과. key가 undefined면 기본값으로 되돌린다. 겹치는 단축키의 키는 없어진다 */
export function assignKey(id: ShortcutId, key: string | null | undefined, keys: ShortcutKeys): ShortcutKeys {
  const value = key === undefined ? SHORTCUTS[id].key : key
  const next: ShortcutKeys = { ...keys, [id]: value }
  if (value) for (const other of conflictsOf(id, value, keys)) next[other] = null
  return cleanKeys(next)
}

/** 저장된 값에서 모르는 이름·쓸 수 없는 키·기본값과 같은 것을 뺀다 */
export function cleanKeys(value: unknown): ShortcutKeys {
  const keys: ShortcutKeys = {}
  if (!value || typeof value !== 'object') return keys
  for (const id of SHORTCUT_IDS) {
    const key = (value as Record<string, unknown>)[id]
    if (key === null || (typeof key === 'string' && key !== SHORTCUTS[id].key && !keyProblem(key))) keys[id] = key
  }
  return keys
}

const NAMES: Record<string, string> = {
  Backquote: '`', Backslash: '\\', BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'",
  Minus: '-', Equal: '=', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→'
}
/** 화면에 보이는 키 이름 */
export function keyLabel(key: string): string {
  return key.split(' ').map(stroke => stroke.split('+').map(part => NAMES[part] ?? part.replace(/^(Key|Digit)(?=.$)/, '')).join('+')).join(' ')
}
