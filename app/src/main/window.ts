import { t } from '../shared/i18n'
import type { DB } from './store/db'
import type { PrepareMode, CloseAction, ScreenMode, WindowRole, WindowState } from '../shared/ipc-types'
import { readSetting, saveSetting } from './store/settings'
import { log, logOpSync } from './log'
export interface Bounds { x: number; y: number; width: number; height: number }
interface WindowPort {
  getBounds(): Bounds; setBounds(bounds: Bounds): void; setMinimumSize(width: number, height: number): void
  getContentBounds?(): Bounds
  setAlwaysOnTop(value: boolean): void; unmaximize(): void; isMaximized(): boolean; isMinimized(): boolean
  on(event: string, cb: () => void): unknown
  maximize?(): void; show?(): void; isVisible?(): boolean
}
/** 창 종류: 미니 창(하나)·본창(여러 개)·메신저 방 창(방 하나만) */
export type WindowKind = WindowRole | 'room'
/** 창 종류별 화면: 미니·방 창은 basic, 본창은 advanced */
export const kindMode = (kind: WindowKind): ScreenMode => kind === 'main' ? 'advanced' : 'basic'
// 저장 이름: 예전 모드별 저장값(basic·advanced)을 그대로 이어 쓴다
const boundsKey = (kind: WindowKind): string => kind === 'room' ? 'room' : kindMode(kind)
const DEFAULT_SIZE: Record<WindowKind, { width: number; height: number }> = { mini: { width: 400, height: 680 }, main: { width: 1280, height: 800 }, room: { width: 400, height: 640 } }
/** 창을 정해진 화면(Electron이 고른, 창이 가장 많이 걸친 화면) 안에 맞춘다 */
export function clampBounds(bounds: Bounds, display: Bounds, mode: ScreenMode): Bounds {
  const width = Math.min(display.width, Math.max(mode === 'basic' ? 340 : 680, bounds.width))
  const height = Math.min(display.height, Math.max(480, bounds.height))
  return { width, height, x: Math.max(display.x, Math.min(bounds.x, display.x + display.width - width)), y: Math.max(display.y, Math.min(bounds.y, display.y + display.height - height)) }
}

/** Windows 시작 시 실행으로 켜졌다는 표시(로그인 항목 인자) */
export const LOGIN_FLAG = '--hanul-login'
/** 다시 시작할 때 넘길 실행 인자: 옵션만 남기고 연 파일·폴더와 이번 실행에만 맞는 표시(자동 실행·업데이트 직후)는 뺀다. 개발 실행은 앱 경로를 지킨다 */
export const restartArgs = (argv: readonly string[], packaged: boolean): string[] => [
  ...(packaged ? [] : argv.slice(1, 2)),
  ...argv.slice(packaged ? 1 : 2).filter(arg => arg.startsWith('-') && arg !== LOGIN_FLAG && arg !== '--updated')
]
/** 처음 띄울 창: Windows 시작 시 실행이면 트레이만(설정을 켰으면 미니 창도), 아니면 '실행할 때 열 창'. null = 창 없이 트레이만 */
export const launchRole = (argv: readonly string[], openOnLaunch: WindowRole, loginShowMini: boolean): WindowRole | null => argv.includes(LOGIN_FLAG) ? (loginShowMini ? 'mini' : null) : openOnLaunch
interface Shown { isVisible(): boolean; isMinimized(): boolean }
/** 트레이 아이콘 클릭: 미니 창이 없으면 만들고, 보이면 숨기고, 숨었거나 최소화면 보인다 */
export function trayToggle(mini: Shown | undefined): 'create' | 'show' | 'hide' {
  if (!mini) return 'create'
  return mini.isVisible() && !mini.isMinimized() ? 'hide' : 'show'
}
/** 앞으로 가져올 창(다시 실행·[크게]·[미니]): 미니는 그 창, 본창은 가장 최근 본창. 없으면 undefined(새로 만든다) */
export const windowToBring = <W>(role: WindowRole, mini: W | undefined, recentMains: readonly W[]): W | undefined => role === 'mini' ? mini : recentMains[0]
/** ✕: 한울 끄기 설정이고 보이는 창이 이것뿐이면 끄기, 미니는 숨김, 나머지는 그 창만 닫기 */
export function closeDecision(kind: WindowKind | undefined, othersVisible: boolean, action: CloseAction, exiting: boolean): 'quit' | 'hide' | 'close' {
  if (exiting) return 'close'
  if (!othersVisible && action === 'quit') return 'quit'
  return kind === 'mini' ? 'hide' : 'close'
}

/** 창마다 종류가 정해져 있고(바꾸지 않음) 종류별로 위치·크기·최대화를 저장한다 */
export class WindowRoles {
  private wins = new Map<WindowPort, { kind: WindowKind; timer?: ReturnType<typeof setTimeout>; maximizeOnShow?: boolean }>()
  constructor(private db: DB, private displays: () => Bounds[], private matching = (_bounds: Bounds) => displays()[0],
    private willLaunch = () => true) {}
  forDisplay(state: WindowState): WindowState {
    return { ...state, launchAtLogin: state.launchAtLogin && this.willLaunch() }
  }
  kindOf(win: WindowPort | undefined): WindowKind | undefined { return win ? this.wins.get(win)?.kind : undefined }
  /** 실행할 때 열 창(권장·처음 값 본창). 저장값이 없으면 예전 '시작 화면' 값을 따른다(advanced면 본창, 다른 값이면 미니, 예전 값은 지우지 않음) */
  openOnLaunch(): WindowRole {
    const saved = readSetting(this.db, 'window.openOnLaunch')
    if (saved === 'mini' || saved === 'main') return saved
    const legacy = readSetting(this.db, 'window.startMode')
    return legacy === undefined || legacy === 'advanced' ? 'main' : 'mini'
  }
  state(win?: WindowPort): WindowState {
    // Windows 시작 시 실행 기본 켬, ✕는 기본 트레이에 남기기(2026-12-08 결정)
    return { mode: kindMode(this.kindOf(win) ?? 'mini'), pinned: readSetting(this.db, 'window.pinned') === '1', openOnLaunch: this.openOnLaunch(),
      launchAtLogin: readSetting(this.db, 'window.launchAtLogin') !== '0', loginShowMini: readSetting(this.db, 'window.loginShowMini') === '1', closeAction: (readSetting(this.db, 'window.closeAction') === 'quit' ? 'quit' : 'tray') as CloseAction }
  }
  setOpenOnLaunch(role: WindowRole, win?: WindowPort): WindowState {
    if (role !== 'mini' && role !== 'main') throw new Error(t('main:startupWindow'))
    saveSetting(this.db, 'window.openOnLaunch', role); log.info('window', `open on launch ${role}`); return this.state(win)
  }
  setLaunchAtLogin(value: boolean, win?: WindowPort): WindowState {
    saveSetting(this.db, 'window.launchAtLogin', value === true ? '1' : '0'); return this.state(win)
  }
  /** 자동 실행 때 미니 창도 띄우기(권장·처음 값 끔 = 트레이만) */
  setLoginShowMini(value: boolean, win?: WindowPort): WindowState {
    saveSetting(this.db, 'window.loginShowMini', value === true ? '1' : '0'); return this.state(win)
  }
  setCloseAction(action: CloseAction, win?: WindowPort): WindowState {
    if (!['tray', 'quit'].includes(action)) throw new Error(t('main:closeAction'))
    saveSetting(this.db, 'window.closeAction', action); return this.state(win)
  }
  /** 창을 종류에 맞게 놓는다. 같은 종류 창이 이미 있으면 조금 비켜 놓는다 */
  attach(win: WindowPort, kind: WindowKind): void {
    logOpSync('window', `attach ${kind}`, () => {
      const others = [...this.wins.values()].filter(e => e.kind === kind).length
      this.wins.set(win, { kind })
      this.place(win, kind)
      if (others) {
        const b = win.getBounds(), moved = { ...b, x: b.x + 30 * others, y: b.y + 30 * others }
        win.setBounds(clampBounds(moved, this.matching(moved), kindMode(kind)))
      }
    })
    const changed = () => { const e = this.wins.get(win); if (!e) return; clearTimeout(e.timer); e.timer = setTimeout(() => this.saveBounds(win), 200) }
    win.on('move', changed); win.on('resize', changed)
    // 닫기(✕)는 미니 창에서 숨김으로 바뀔 수 있어 위치만 저장하고, 실제로 닫힌 뒤에 뺀다
    win.on('close', () => { const e = this.wins.get(win); if (!e) return; clearTimeout(e.timer); this.saveBounds(win) })
    win.on('closed', () => { const e = this.wins.get(win); if (e) clearTimeout(e.timer); this.wins.delete(win) })
  }
  private saveBounds(win: WindowPort): void {
    const e = this.wins.get(win)
    if (!e || win.isMinimized()) return
    // 최대화 여부는 종류별로 따로 저장, 위치·크기는 최대화가 아닐 때만(최대화 해제 시 돌아갈 일반 크기)
    const max = win.isMaximized(), key = boundsKey(e.kind)
    saveSetting(this.db, `window.maximized.${key}`, max ? '1' : '0')
    if (!max) saveSetting(this.db, `window.bounds.${key}`, JSON.stringify(win.getBounds()))
  }
  /** 첫 표시: 저장된 최대화였으면 최대화로 보여 준다(BrowserWindow.maximize는 숨은 창도 보이게 한다) */
  show(win: WindowPort): void {
    const e = this.wins.get(win), max = e?.maximizeOnShow === true
    if (e) e.maximizeOnShow = false
    log.info('window', `show ${e?.kind ?? '-'} ${max ? 'maximized' : 'normal'}`)
    if (max && win.maximize) win.maximize(); else win.show?.()
  }
  private place(win: WindowPort, kind: WindowKind): void {
    const entry = this.wins.get(win), mode = kindMode(kind), key = boundsKey(kind)
    const saved = readSetting(this.db, `window.bounds.${key}`)
    const primary = this.displays()[0]
    let bounds: Bounds = { x: primary.x + 40, y: primary.y + 40, ...DEFAULT_SIZE[kind] }
    if (saved) try {
      const parsed = JSON.parse(saved)
      if (!parsed || !['x', 'y', 'width', 'height'].every(k => typeof parsed[k] === 'number' && Number.isFinite(parsed[k]))) throw new Error('Invalid window bounds')
      bounds = parsed
    } catch (e) { log.warn('window', `read bounds ${key}: ${String(e)}`) }
    const work = this.matching(bounds)
    win.setMinimumSize(mode === 'basic' ? Math.min(340, work.width) : 680, 480)
    win.setBounds(clampBounds(bounds, work, mode))
    win.setAlwaysOnTop(kind === 'mini' && this.state().pinned)
    if (entry && kind === 'main' && readSetting(this.db, `window.maximized.${key}`) === '1') entry.maximizeOnShow = true
  }
  /** 고정(항상 위)은 앱 설정: 미니 창에만 적용 */
  setPinned(value: boolean, target?: WindowPort): WindowState {
    saveSetting(this.db, 'window.pinned', value === true ? '1' : '0')
    for (const [win, e] of this.wins) win.setAlwaysOnTop(e.kind === 'mini' && value === true)
    return this.state(target)
  }
}

/** 제목줄·테두리 없는 창(Electron 공식 titleBarStyle 'hidden': Windows 기본 틀(둥근 모서리·그림자·가장자리 크기 조절·스냅)은 그대로) */
export const FRAME_OPTIONS = { titleBarStyle: 'hidden' } as const
export type WindowControl = 'minimize' | 'toggleMaximize' | 'close'
interface ControlPort { minimize(): void; maximize(): void; unmaximize(): void; isMaximized(): boolean; close(): void; id: number }
/** 머리줄 창 버튼: 부른 창에만 적용. close는 기존 창 닫기(close 이벤트)와 같은 길 */
export function controlWindow(win: ControlPort | undefined, action: WindowControl): void {
  if (!win) { log.warn('window', `control ${action}: no window`); return }
  log.info('window', `control ${action} (window ${win.id})`)
  if (action === 'minimize') win.minimize()
  else if (action === 'toggleMaximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize() }
  else if (action === 'close') win.close()
  else throw new Error(t('main:windowBehavior'))
}

// 연결된 편집기만 대상이다. 화면이 닫히거나 다시 읽히면 연결이 끝난다.
export class EditorSessions {
  private editors = new Map<number, { send: (mode: PrepareMode, token: number) => void; dirty: boolean; pending: boolean }>()
  private pending = new Map<number, { id: number; resolve: (ok: boolean) => void }>()
  private closes = new Set<Promise<void>>()
  private serial = 0

  connect(id: number, send: (mode: PrepareMode, token: number) => void) {
    this.editors.set(id, { send, dirty: false, pending: false })
  }

  /** dirty: 저장하지 않은 내용이 있음, pending: 아직 보관하거나 저장하는 중 */
  state(id: number, dirty: boolean, pending: boolean) {
    const editor = this.editors.get(id)
    if (editor) Object.assign(editor, { dirty, pending })
  }

  dirty(id: number) { return this.editors.get(id)?.dirty ?? false }

  disconnect(id: number) {
    this.editors.delete(id)
    for (const [token, p] of this.pending) if (p.id === id) this.reply(id, token, true)
  }

  reply(id: number, token: number, ok: boolean) {
    const request = this.pending.get(token)
    if (request?.id !== id) return
    this.pending.delete(token)
    request.resolve(ok === true)
  }

  prepare(id: number, ask: boolean) {
    const editor = this.editors.get(id)
    if (!editor) return Promise.resolve(true)
    return new Promise<boolean>(resolve => {
      const token = ++this.serial
      this.pending.set(token, { id, resolve })
      editor.send(ask ? 'ask' : 'backup', token)
    })
  }

  notify(mode: 'resume' | 'session') {
    for (const editor of this.editors.values()) editor.send(mode, 0)
  }

  /** 저장 질문 중인 닫기가 끝난 뒤 모두 준비한다. 보관이 끝난 창은 응답을 기다리지 않아 멈춘 화면이 종료를 막지 않는다. */
  async prepareAll() {
    await Promise.all(this.closes)
    const results = await Promise.all([...this.editors].map(([id, editor]) => {
      if (editor.pending) return this.prepare(id, false)
      editor.send('backup', 0)
      return true
    }))
    if (results.every(Boolean)) return true
    this.notify('resume')
    return false
  }

  closing(task: () => Promise<void>) {
    const close: Promise<void> = task().catch(error => log.error('window', String(error))).finally(() => this.closes.delete(close))
    this.closes.add(close)
    return close
  }
}

export const editorSessions = new EditorSessions()
