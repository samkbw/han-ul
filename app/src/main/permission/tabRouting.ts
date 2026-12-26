import { TAB_PERMISSION_EVENT, type TabPermissionState } from '../../shared/ipc-types'
import type { ChatTabs } from '../chatTabs'
import type { RoutedWindow, WindowRegistry } from '../windowRegistry'
import type { PermissionQueue } from '.'

type PermissionWindow = RoutedWindow & { isVisible(): boolean; flashFrame(value: boolean): void }

export class TabPermissionRouting<W extends PermissionWindow> {
  private readonly flashing = new WeakSet<W>()
  private readonly viewing = new WeakMap<W, string | null>()

  constructor(private readonly windows: WindowRegistry<W>, private readonly tabs: ChatTabs<W>, private readonly queue: PermissionQueue,
    private readonly advanced: (win: W) => boolean, private readonly projectOf: (id: string) => string | undefined) {}

  /** 고급 탭이 아닌 창(메신저 방·미니)이 지금 보고 있는 대화 */
  setViewing(win: W, id: string | null): void { this.viewing.set(win, id) }

  /** 요청 경로 하나: 열린 탭이 있으면 대화(탭), 없고 다른 창이 보고 있으면 그 창, 어디에도 없으면 대화(목록·알림) */
  target(id: string | undefined): string | number | undefined {
    if (!id) return undefined
    if (this.windows.eligible(this.tabs.windowFor(id))) return id
    const viewer = this.windows.all().find(win => this.windows.eligible(win) && !this.advanced(win) && this.viewing.get(win) === id)
    return viewer?.id ?? id
  }

  seen(id: string): boolean {
    const win = this.tabs.windowFor(id)
    return !!win && this.tabs.selected(win)?.id === id && win.isFocused() && win.isVisible() && !win.isMinimized()
  }

  state(win: W | undefined): TabPermissionState {
    if (!win || !this.advanced(win)) return { waiting: [], conversationId: null, request: null }
    const project = this.windows.projectOf(win)
    const conversationId = this.tabs.selected(win)?.id ?? null
    const waiting = project ? this.queue.waitingConversations().filter(id => this.projectOf(id) === project) : []
    return { waiting, conversationId, request: conversationId ? this.queue.currentConversation(conversationId) : null }
  }

  flashUnread(win: W, value: boolean): void {
    if (value || (!this.flashing.has(win) && !this.tabs.hasUnread(win))) win.flashFrame(value)
  }

  changed(attentionId?: string): void {
    for (const win of this.windows.all()) this.send(win, attentionId)
  }

  send(win: W, attentionId?: string): void {
    if (win.isDestroyed() || !this.advanced(win)) return
    const state = this.state(win)
    if (attentionId && this.windows.eligible(win) && this.tabs.windowFor(attentionId) === win && !this.seen(attentionId)) {
      this.flashing.add(win)
      win.flashFrame(true)
    } else if (this.flashing.has(win) && !state.waiting.some(id => this.tabs.windowFor(id) === win && !this.seen(id))) {
      this.flashing.delete(win)
      if (!this.tabs.hasUnread(win)) win.flashFrame(false)
    }
    win.webContents.send(TAB_PERMISSION_EVENT, state)
  }
}
