// 여러 창(VS Code처럼): 창마다 프로젝트 하나. 프로젝트·대화 이벤트는 그 프로젝트를 보이는 창으로, 앱 전체 이벤트는 모든 창으로 보낸다.
import { log } from './log'

export interface RoutedWindow {
  readonly id: number
  isDestroyed(): boolean; isFocused(): boolean; isMinimized(): boolean; isVisible?(): boolean
  restore(): void; show(): void; focus(): void
  webContents: { readonly id: number; send(channel: string, payload: unknown): void }
}
type Entry<W> = { win: W; projectId: string | null; exclusive: boolean; restore: boolean; aux: boolean }

export class WindowRegistry<W extends RoutedWindow> {
  private entries = new Map<number, Entry<W>>()
  private focusOrder: number[] = []
  constructor(private readonly deferFocus: (win: W) => boolean = () => false) {}

  /** restore: 다음 실행 때처럼 마지막 프로젝트를 다시 여는 창(앱의 첫 본창만). aux: 앱 전체 알림만 받고 권한 창·알림 대상이 되지 않는 창(설정 창). focused: 최근 포커스 순서에 넣는다(숨긴 채 만들어 두는 미니 창은 false) */
  add(win: W, restore = false, aux = false, focused = true): void {
    this.entries.set(win.id, { win, projectId: null, exclusive: false, restore, aux })
    if (!aux && focused) this.markFocused(win)
    log.info('window', `open ${win.id} restore=${restore}${aux ? ' aux' : ''} count=${this.entries.size}`)
  }
  remove(win: W | number): void {
    const id = typeof win === 'number' ? win : win.id
    if (!this.entries.delete(id)) return
    this.focusOrder = this.focusOrder.filter(x => x !== id)
    log.info('window', `close ${id} count=${this.entries.size}`)
  }
  get(id: number | undefined): W | undefined { const e = id === undefined ? undefined : this.entries.get(id); return e && !e.win.isDestroyed() ? e.win : undefined }
  all(): W[] { return [...this.entries.values()].map(e => e.win).filter(w => !w.isDestroyed()) }
  fromSender(sender: { id: number } | undefined): W | undefined { return sender ? this.all().find(w => w.webContents.id === sender.id) : undefined }
  restores(win: W | undefined): boolean { return !!win && this.entries.get(win.id)?.restore === true }
  markFocused(win: W): void { if (!this.entries.get(win.id)?.aux) this.focusOrder = [win.id, ...this.focusOrder.filter(x => x !== win.id)] }
  /** 최근에 포커스된 순서(설정 창 제외) */
  recent(): W[] { return this.focusOrder.map(id => this.get(id)).filter((w): w is W => !!w) }
  /** 숨겨진 창은 권한 요청의 대상이 될 수 없다. 최소화된 창은 대상에 남긴다. */
  eligible(win: W | undefined): win is W {
    return !!win && !win.isDestroyed() && !this.entries.get(win.id)?.aux && (win.isVisible?.() !== false || win.isMinimized())
  }
  /** 지금 포커스된 창, 없으면 마지막으로 포커스된 창(설정·숨긴 창 제외) */
  focusedOrLast(): W | undefined {
    const all = this.all().filter(w => this.eligible(w))
    return all.find(w => w.isFocused()) ?? this.recent().find(w => this.eligible(w)) ?? all[all.length - 1]
  }
  projectOf(win: W | undefined): string | null { return win ? this.entries.get(win.id)?.projectId ?? null : null }
  /** 고급 모드로 이 창이 차지한 프로젝트(다음 실행에 다시 열 프로젝트) */
  ownedProject(win: W): string | null { const e = this.entries.get(win.id); return e?.exclusive ? e.projectId : null }
  /** exclusive(고급 모드 프로젝트): 다른 창이 이미 그 프로젝트를 보이면 그 창을 앞으로 가져오고 그 창을 돌려준다(이 창은 바꾸지 않음). */
  setProject(win: W, projectId: string | null, exclusive: boolean): W | undefined {
    const entry = this.entries.get(win.id)
    if (!entry) return undefined
    if (projectId && exclusive) {
      const other = [...this.entries.values()].find(e => e.win.id !== win.id && e.exclusive && e.projectId === projectId && !e.win.isDestroyed())
      if (other) { log.info('window', `project ${projectId} already open in ${other.win.id}; focusing it instead of ${win.id}`); this.focus(other.win); return other.win }
    }
    if (entry.projectId !== projectId) log.info('window', `route ${win.id} -> project ${projectId ?? 'none'}${exclusive ? '' : ' (shared)'}`)
    entry.projectId = projectId; entry.exclusive = exclusive && !!projectId
    return undefined
  }
  windowsFor(projectId: string | undefined | null): W[] {
    if (!projectId) return []
    return [...this.entries.values()].filter(e => e.projectId === projectId && !e.win.isDestroyed()).map(e => e.win)
  }
  /** 권한 창 등 한 창에만 보일 것: 그 프로젝트 창, 없으면 포커스된(마지막 포커스) 창 */
  targetFor(projectId: string | undefined | null): W | undefined { return this.windowsFor(projectId).find(w => this.eligible(w)) ?? this.focusedOrLast() }
  focus(win: W): void {
    if (win.isDestroyed() || this.deferFocus(win)) return
    if (win.isMinimized()) win.restore()
    win.show(); win.focus()
  }
  send(targets: W[], channel: string, payload: unknown): void {
    for (const w of targets) if (!w.isDestroyed()) w.webContents.send(channel, payload)
  }
  broadcast(channel: string, payload: unknown): void { this.send(this.all(), channel, payload) }
  /** 프로젝트를 보이는 창으로. 그런 창이 없거나 프로젝트를 모르면 모든 창(화면이 대화 번호로 걸러낸다) */
  sendToProject(projectId: string | undefined | null, channel: string, payload: unknown): void {
    const targets = this.windowsFor(projectId)
    this.send(targets.length ? targets : this.all(), channel, payload)
  }
}
