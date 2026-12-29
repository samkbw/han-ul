// AI의 브라우저 도구: 보기(view_browser)·누르기(use_browser). 볼 탭을 찾고, 사이트 허용을 묻고, 사용 중 표시와 멈춤을 맡는다.
import type { BrowserWindow, WebContents } from 'electron'
import type { BrowserTabs } from './index'
import type { SiteAccess, SiteAnswer } from './siteAccess'
import { siteOf } from './siteAccess'
import { actPage, isActKind, type ActInput } from './actPage'
import { isViewKind, pageAddress, pageLoaded, viewPage, viewPane } from './viewPage'
import { PREVIEW_SCHEME } from './previewPaths'
import { webUrl } from './url'
import { log } from '../log'

type Ports = {
  browsers: BrowserTabs
  access: SiteAccess
  /** 이 프로젝트를 고급 모드로 연 창 */
  windowOf(projectId: string | undefined): BrowserWindow | undefined
  projectFile(projectId: string, address: string): boolean
  ask(win: BrowserWindow, site: string): Promise<SiteAnswer>
}
type Args = Record<string, unknown>
type Page = { win: BrowserWindow; projectId: string; guest: WebContents; check: () => void }

const STOPPED = 'The user stopped browser use. Do not try again. Finish your reply.'
const text = (value: unknown) => typeof value === 'string' && value ? value : undefined

export class AiBrowser {
  private readonly stopped = new Set<string>()
  private readonly active = new Map<number, { win: BrowserWindow; conversation: string }>()
  private readonly acting = new Map<WebContents, Promise<unknown>>()
  constructor(private ports: Ports) {}

  /** 사용자가 멈춤을 눌렀다: 다음 답변을 시작할 때까지 이 대화의 AI는 브라우저를 쓰지 못한다 */
  stop(conversation: string): void {
    this.stopped.add(conversation)
    for (const [contentsId, active] of this.active) {
      if (active.conversation !== conversation) continue
      this.ports.browsers.send({ type: 'aiUse', contentsId, phase: 'stop' }, active.win)
    }
    log.info('browser', `ai stopped ${conversation}`)
  }
  started(conversation: string): void { this.stopped.delete(conversation) }

  async call(conversation: string, name: 'view_browser' | 'use_browser', args: Args, projectId: string | undefined): Promise<unknown> {
    if (name === 'view_browser') {
      const { view } = args
      if (!isViewKind(view)) throw new Error('view must be one of screenshot, text, console.')
      const tab = await this.tab(conversation, projectId, text(args.tabId), view === 'screenshot')
      if ('pane' in tab) {
        this.running(conversation)
        const seen = await viewPane(tab.win.webContents, tab, view)
        this.running(conversation)
        log.info('browser', `ai view ${view} preview`)
        return seen
      }
      const { guest, check } = await this.page(conversation, tab.projectId, tab.win, tab.guest)
      const result = await viewPage(guest, view, this.ports.browsers.messages.of(guest.id))
      check()
      this.ports.browsers.send({ type: 'followBrowser', projectId: tab.projectId, contentsId: guest.id }, tab.win)
      log.info('browser', `ai view ${view} guest=${guest.id}`)
      return result
    }
    const { action } = args
    if (!isActKind(action)) throw new Error('action must be one of click, type, press, scroll, go.')
    // 한 조작(탭 찾기·꺼내기·입력)은 같은 창에서 하나씩: 다음 요청이 앞 입력 도중 탭을 바꾸지 못한다
    const sender = this.window(conversation, projectId).webContents
    const before = this.acting.get(sender) ?? Promise.resolve()
    const work = before.catch(() => undefined).then(async () => {
      const tab = await this.tab(conversation, projectId, text(args.tabId), true)
      if ('pane' in tab) throw new Error('This Preview is view-only. Actions work on web pages and HTML Previews.')
      const page = await this.page(conversation, tab.projectId, tab.win, tab.guest)
      return this.act(conversation, page, { ...args, action } as ActInput)
    })
    this.acting.set(sender, work)
    try { return await work } finally { if (this.acting.get(sender) === work) this.acting.delete(sender) }
  }

  private async act(conversation: string, { win, projectId, guest, check }: Page, input: ActInput): Promise<string> {
    check()
    if (input.action === 'go' && input.url !== 'reload' && pageAddress(guest).startsWith(`${PREVIEW_SCHEME}:`))
      throw new Error('A Preview cannot go to another address. Use open_url or open_preview.')
    if (input.action === 'go' && !['back', 'forward', 'reload'].includes(String(input.url))) await this.allow(conversation, win, guest, webUrl(input.url))
    const { browsers } = this.ports
    await browsers.typingPaused(win)
    check()
    const contentsId = guest.id
    const started = performance.now()
    this.active.set(contentsId, { win, conversation })
    browsers.ignoreShortcuts.add(contentsId)
    let done: string
    try {
      // 화면은 이 알림을 받으면 사용자가 치던 칸을 기억해 두고, 끝나면 그 칸으로 돌려놓는다
      browsers.send({ type: 'aiUse', contentsId, phase: 'start', conversationId: conversation }, win)
      // 키·글은 포커스가 있는 탭만 받는다(누르기는 Chromium이 스스로 옮긴다): 조작하는 동안만 이 탭에 둔다
      if (input.action === 'press') await focusTab(win, contentsId)
      check()
      done = await actPage(guest, input, { local: siteOf(pageAddress(guest))?.local === true, check })
      // 누르기·키로 시작된 이동은 페이지가 그 입력을 다 처리한 뒤 본체에 알려져 있다: 한 번 왕복해 확인한 뒤 로드를 기다린다
      if (!guest.isDestroyed() && input.action !== 'scroll') await guest.executeJavaScript('0').catch(() => undefined)
    }
    finally {
      browsers.ignoreShortcuts.delete(contentsId)
      this.active.delete(contentsId)
      browsers.send({ type: 'aiUse', contentsId, phase: 'finish' }, win)
      log.info('browser', `ai input ended guest=${contentsId} ${Math.round(performance.now() - started)}ms`)
    }
    await pageLoaded(guest)
    this.running(conversation)
    browsers.send({ type: 'followBrowser', projectId, contentsId: guest.id }, win)
    log.info('browser', `ai ${input.action} guest=${guest.id}`)
    return `${done} URL: ${pageAddress(guest)}`
  }

  private window(conversation: string, projectId: string | undefined): BrowserWindow {
    this.running(conversation)
    const win = this.ports.windowOf(projectId)
    if (!win || !projectId) throw new Error('Open this project in a Han-ul advanced mode window to use the browser.')
    return win
  }
  /** use면 따라보기와 관계없이 탭을 앞으로 꺼낸다(숨은 탭은 입력을 받지 못하고 화면도 그리지 않아 찍을 수 없다) */
  private async tab(conversation: string, projectId: string | undefined, tabId?: string, use = false) {
    const win = this.window(conversation, projectId)
    return { win, projectId: projectId as string, ...await this.ports.browsers.viewTab(win, projectId as string, tabId, use) }
  }

  private async page(conversation: string, projectId: string, win: BrowserWindow, guest: WebContents): Promise<Page> {
    const projectFile = (address: string) => this.ports.projectFile(projectId, address) || this.ports.browsers.local.inProject(address, win.webContents)
    await pageLoaded(guest)
    const address = pageAddress(guest), target = siteOf(address)
    if (target) await this.allow(conversation, win, guest, address)
    else if (!projectFile(address)) throw new Error('Only web pages and files inside the project can be viewed.')
    // 묻거나 쓰는 사이 다른 사이트로 넘어갔거나 사용자가 멈췄으면 그만둔다
    const check = () => {
      this.running(conversation)
      const now = pageAddress(guest)
      if (target ? siteOf(now)?.site !== target.site : !projectFile(now)) throw new Error('The page changed. Look again.')
    }
    check()
    return { win, projectId, guest, check }
  }
  private running(conversation: string): void { if (this.stopped.has(conversation)) throw new Error(STOPPED) }
  private async allow(conversation: string, win: BrowserWindow, guest: WebContents, address: string): Promise<void> {
    const target = siteOf(address)
    if (!target) throw new Error('Only HTTP and HTTPS URLs can be opened.')
    if (target.local) return
    if (!await this.ports.access.allowed(guest.id, conversation, target.site, () => this.ports.ask(win, target.site)))
      throw new Error('The user denied access to this site. Do not ask again.')
    this.running(conversation)
  }
}

/** 화면 안의 그 탭(webview)에 키보드 포커스를 둔다. 화면 쪽 요소라 본체에서 직접 옮길 수 없다 */
async function focusTab(win: BrowserWindow, contentsId: number): Promise<void> {
  const focused = await win.webContents.executeJavaScript(`(() => {
    const view = [...document.querySelectorAll('webview')].find(v => { try { return v.getWebContentsId() === ${contentsId} } catch { return false } })
    view?.focus()
    return !!view && document.activeElement === view
  })()`)
  if (!focused) throw new Error('Could not focus the browser tab.')
}
