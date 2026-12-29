// 작업 영역 브라우저 탭은 화면(renderer)의 <webview>다. 메인은 보안 설정과 새 창·파일 저장만 맡는다.
// Electron 보안 안내대로 web-contents-created → will-attach-webview에서 설정을 강제하고 주소를 검사한다.
import { t } from '../../shared/i18n'
import { app, session, webContents, type BrowserWindow, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { browserPermissions } from './permissions'
import { browserUrl, protocolOf } from './url'
import { log } from '../log'
import { findShortcut, strokeOf, type ShortcutKeys } from '../../shared/shortcuts'
import { BROWSER_EVENT, type BrowserEvent, type OpenResultRequest, type ResultTarget, type TabPlace } from '../../shared/ipc-types'
import { PageMessages } from './pageMessages'
import { LocalPreviews } from './localPreview'
import { PREVIEW_PARTITION, PREVIEW_SCHEME } from './previewPaths'
import type { AddonPages } from '../addons/pages'

export const BROWSER_PARTITION = 'persist:hanul-browser'
/** 브라우저 탭 아래 칸의 개발자 도구를 그리는 빈 webview(Electron 공식 setDevToolsWebContents 방식) */
export const DEVTOOLS_PARTITION = 'hanul-devtools'

/** AI가 볼 탭: webview, 또는 한울 화면에 그린 Preview */
export type ViewTab = { guest: WebContents } | Extract<TabPlace, { pane: unknown }>

export class BrowserTabs {
  readonly local = new LocalPreviews()
  /** AI가 키를 누르는 중인 탭: 그 키는 한울 단축키로 보지 않는다 */
  readonly ignoreShortcuts = new Set<number>()
  /** 한울 창마다 사용자가 마지막으로 키를 누른 때 */
  private readonly typedAt = new WeakMap<WebContents, number>()
  readonly messages = new PageMessages()
  /** 탭이 다른 페이지로 갔거나(주소) 닫혔다(undefined) */
  onPage: (guestId: number, address?: string) => void = () => undefined
  private readonly tabRequests = new Map<string, { sender: WebContents; finish: (place: TabPlace | null) => void }>()
  private readonly resultRequests = new Map<string, { sender: WebContents; projectId: string; finish: (tabId: string | null) => void }>()
  /** window: 부른 창(없으면 포커스된 창) */
  private readonly registerPermissions: ReturnType<typeof browserPermissions>
  constructor(private window: () => BrowserWindow | null, private shortcutKeys: () => ShortcutKeys, private addons: AddonPages, private askPermission: (host: WebContents, message: string) => Promise<boolean>) {
    const browser = session.fromPartition(BROWSER_PARTITION)
    browser.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, (_, done) => done({ cancel: true }))
    this.registerPermissions = browserPermissions(browser)
    app.on('web-contents-created', (_e, contents) => {
      if (contents.getType() !== 'window') return
      this.local.guardHtmlFrames(contents)
      contents.on('before-input-event', () => { this.typedAt.set(contents, Date.now()) })
      contents.on('will-attach-webview', (event, prefs, params) => {
        delete prefs.preload
        prefs.nodeIntegration = false
        prefs.contextIsolation = true
        prefs.sandbox = true
        prefs.nodeIntegrationInSubFrames = false
        prefs.webSecurity = true
        // webview는 기본이 투명이라 한울 테마색이 비친다. 배경은 브라우저 기본값과 페이지가 정하게 한다
        prefs.transparent = false
        // 화면이 준 위험 속성은 버린다. 새 창 요청은 BrowserTab의 allowpopups 태그 속성으로 받아(여기서 넣으면 늦다) 아래 setWindowOpenHandler가 새 탭으로 연다(Codex 데스크톱 앱과 같은 방식)
        delete params.disablewebsecurity
        delete params.webpreferences
        try {
          if (params.partition === DEVTOOLS_PARTITION) {
            if (params.src !== 'about:blank') throw new Error('devtools host must start empty')
            prefs.partition = DEVTOOLS_PARTITION
            delete params.allowpopups
            return
          }
          if (this.addons?.attach(params, prefs)) return
          const local = params.src.startsWith(`${PREVIEW_SCHEME}:`)
          if (local && !this.local.allows(new URL(params.src), contents)) throw new Error('preview not authorized')
          params.partition = prefs.partition = local ? PREVIEW_PARTITION : BROWSER_PARTITION
          prefs.plugins = local
          if (local) delete params.allowpopups
          else params.src = browserUrl(params.src)
        } catch { log.warn('browser', `attach blocked ${protocolOf(params.src)}`); event.preventDefault() }
      })
      contents.on('did-attach-webview', (_e, guest) => { if (guest.session !== session.fromPartition(DEVTOOLS_PARTITION)) this.guard(guest, contents) })
    })
  }
  send(event: BrowserEvent, target?: BrowserWindow): void { const win = target ?? this.window(); if (win && !win.isDestroyed()) win.webContents.send(BROWSER_EVENT, event) }
  openResult(win: BrowserWindow, projectId: string, target: ResultTarget, source: OpenResultRequest['source']): Promise<string> {
    return new Promise((resolve, reject) => {
      const sender = win.webContents
      const requestId = randomUUID()
      const closed = () => finish(null)
      const finish = (tabId: string | null) => {
        clearTimeout(timer)
        sender.removeListener('destroyed', closed)
        this.resultRequests.delete(requestId)
        if (tabId) resolve(tabId)
        else reject(new Error(t('main:resultTabFailed')))
      }
      const timeout = 10000
      const timer = setTimeout(closed, timeout)
      this.resultRequests.set(requestId, { sender, projectId, finish })
      sender.once('destroyed', closed)
      try { sender.send(BROWSER_EVENT, { type: 'openResult', source, requestId, projectId, expiresAt: Date.now() + timeout, target } satisfies OpenResultRequest) }
      catch { finish(null) }
    })
  }
  resultOpened(sender: WebContents, projectId: string | null, requestId: string, tabId: string | null): void {
    const pending = this.resultRequests.get(requestId)
    if (pending?.sender === sender) pending.finish(projectId === pending.projectId && typeof tabId === 'string' ? tabId : null)
  }
  /** 화면에 물어 AI가 볼 탭(그 창에 붙은 것만)을 찾는다. 가려져 있으면 화면이 앞으로 꺼낸다 */
  async viewTab(win: BrowserWindow, projectId: string, tabId?: string, use = false): Promise<ViewTab> {
    const requestId = randomUUID(), sender = win.webContents
    const place = await new Promise<TabPlace | null>(resolve => {
      const closed = () => finish(null)
      const finish = (found: TabPlace | null) => {
        clearTimeout(timer)
        sender.removeListener('destroyed', closed)
        this.tabRequests.delete(requestId)
        resolve(found)
      }
      const timer = setTimeout(closed, 10000)
      this.tabRequests.set(requestId, { sender, finish })
      sender.once('destroyed', closed)
      try { sender.send(BROWSER_EVENT, { type: 'viewTab', requestId, projectId, tabId, use } satisfies BrowserEvent) } catch { finish(null) }
    })
    if (place && 'pane' in place) return place
    const guest = place ? webContents.fromId(place.contentsId) : undefined
    if (!guest || guest.isDestroyed() || guest.hostWebContents !== sender) throw new Error('No tab to view. Open one with open_url or open_preview first.')
    return { guest }
  }
  async followFrame(sender: WebContents, contentsId: number) {
    const guest = webContents.fromId(contentsId)
    if (!guest || guest.isDestroyed() || guest.hostWebContents !== sender) return
    const url = guest.getURL(), title = guest.getTitle()
    const frame = await guest.capturePage(undefined, { stayHidden: true })
    if (guest.isDestroyed() || guest.getURL() !== url || frame.isEmpty()) return
    const image = frame.getSize().width > 1280 ? frame.resize({ width: 1280 }) : frame
    return { url, title, image: `data:image/jpeg;base64,${image.toJPEG(80).toString('base64')}` }
  }
  /** 브라우저 탭의 개발자 도구를 같은 탭 아래 칸(host)에 연다. host가 null이면 닫는다. 둘 다 이 창의 탭이어야 한다 */
  devTools(sender: WebContents, pageId: number, hostId: number | null): void {
    const own = (id: number) => { const guest = webContents.fromId(id); return guest && !guest.isDestroyed() && guest.hostWebContents === sender ? guest : undefined }
    const page = own(pageId)
    if (!page) throw new Error(t('main:browserTabMissing'))
    if (hostId === null) { if (page.isDevToolsOpened()) page.closeDevTools(); log.info('browser', `devtools close ${pageId}`); return }
    const host = own(hostId)
    if (!host || host.session !== session.fromPartition(DEVTOOLS_PARTITION)) throw new Error(t('main:devToolsMissing'))
    page.setDevToolsWebContents(host)
    page.openDevTools()
    log.info('browser', `devtools open ${pageId} in ${hostId}`)
  }
  tabReady(sender: WebContents, requestId: string, place: TabPlace | null): void {
    const pending = this.tabRequests.get(requestId)
    if (pending?.sender === sender) pending.finish(place)
  }
  /** 사용자가 채팅 등에 치는 중이면 멈출 때까지 기다린다(너무 길면 그냥 진행) */
  async typingPaused(win: BrowserWindow): Promise<void> {
    const until = Date.now() + 5000
    while (!win.isDestroyed() && Date.now() < until && Date.now() - (this.typedAt.get(win.webContents) ?? 0) < 800) await new Promise(ok => setTimeout(ok, 100))
  }
  private guard(guest: WebContents, host: WebContents): void {
    let started = performance.now()
    const addon = this.addons?.guard(guest, host) === true
    const local = addon || guest.session === this.local.session
    log.info('browser', `attach ${guest.id}`)
    this.messages.watch(guest)
    if (!local) {
      this.registerPermissions(guest, message => this.askPermission(host, message))
      const { id } = guest
      guest.on('did-navigate', (_e, url) => this.onPage(id, url))
      guest.once('destroyed', () => this.onPage(id))
    }
    // 웹 페이지에 커서가 있어도 한울 단축키는 한울이 받는다
    guest.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || host.isDestroyed() || this.ignoreShortcuts.has(guest.id)) return
      const id = findShortcut(strokeOf({ code: input.code, ctrl: input.control, shift: input.shift, alt: input.alt, meta: input.meta }), this.shortcutKeys(), 'web')
      if (!id) return
      event.preventDefault()
      log.info('browser', `shortcut ${id} from page ${guest.id}`)
      if (!input.isAutoRepeat) host.send(BROWSER_EVENT, { type: 'shortcut', id } satisfies BrowserEvent)
    })
    // 새 창은 같은 창의 새 탭으로 연다
    guest.setWindowOpenHandler(({ url }) => {
      try { if (!local && !host.isDestroyed()) host.send(BROWSER_EVENT, { type: 'open', url: browserUrl(url) } satisfies BrowserEvent) } catch { log.warn('browser', `open blocked ${protocolOf(url)}`) }
      return { action: 'deny' }
    })
    const check = (e: { preventDefault(): void }, url: string) => {
      try {
        if (addon) return // 이동은 AddonPages.guard가 막는다
        if (!local) browserUrl(url)
        else if (!this.local.allows(new URL(url), host)) throw new Error('preview navigation blocked')
      } catch { log.warn('browser', `navigate blocked ${protocolOf(url)}`); e.preventDefault() }
    }
    guest.on('will-navigate', (e, url) => check(e, url))
    guest.on('will-redirect', (e, url, _sameDocument, mainFrame) => { if (!local || mainFrame) check(e, url) })
    let loading = true
    guest.on('did-start-navigation', details => {
      if (!details.isMainFrame || details.isSameDocument) return
      started = performance.now()
      loading = true
    })
    const elapsed = () => Math.round(performance.now() - started)
    const site = (url: string) => URL.parse(url)?.host ?? ''
    guest.on('did-finish-load', () => {
      if (!loading) return
      loading = false
      if (local) log.info('preview', `load complete ${guest.id} ${elapsed()}ms`)
      else log.info('browser', `load complete ${guest.id} ${site(guest.getURL())} ${elapsed()}ms`)
    })
    guest.on('did-fail-load', (_e, code, description, url, mainFrame) => {
      if (!mainFrame || code === -3 || !loading) return
      loading = false
      log.error('browser', `load error ${guest.id} ${site(url)} ${description} ${elapsed()}ms`)
    })
    guest.once('destroyed', () => log.info('browser', `detach ${guest.id}`))
  }
}
