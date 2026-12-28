// 애드온 화면: 애드온마다 따로 둔 세션에서 자기 폴더만 읽는 주소로 연다. 세션이 곧 애드온이라 요청한 쪽을 화면이 속일 수 없다.
import path from 'node:path'
import { session, type IpcMainInvokeEvent, type Session, type WebContents, type WebPreferences } from 'electron'
import { addonPath, type Addon } from '../../shared/addons'
import { t } from '../../shared/i18n'
import { errMsg, log } from '../log'

export const ADDON_SCHEME = 'hanul-addon'
const PARTITION = 'hanul-addon-'

/** 허용한 내용 그대로를 메모리에 두고 연다. 디스크가 바뀌어도 열린 화면은 바뀌지 않는다 */
export type OpenedAddon = { addon: Addon; files: Map<string, Buffer> }
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', wasm: 'application/wasm',
  mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm', txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8'
}

/** 본체가 뜨기 전에 다른 전용 주소와 함께 등록한다(registerSchemesAsPrivileged는 한 번만 부를 수 있다) */
export const ADDON_SCHEME_PRIVILEGES: Electron.CustomScheme = { scheme: ADDON_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }

export class AddonPages {
  /** 허용을 거쳐 연 애드온. 내용이 바뀌면 지워서 다시 열 때까지 화면·기능을 막는다 */
  private readonly opened = new Map<string, OpenedAddon>()
  private readonly sessions = new Map<Session, string>()
  /** 화면마다 글을 받을 한울 창과 그 화면이 열린 내용. 고친 뒤 다시 허용해도 옛 화면은 새 허용을 쓰지 못한다 */
  private readonly views = new WeakMap<WebContents, { host: WebContents; opened?: OpenedAddon }>()
  private css = ''
  private sheets = new Map<WebContents, Promise<string>>()

  theme(values: Record<string, string>) {
    const colors = ['bg','fg','accent','bg-soft','border','muted'].map(key => {
      const value = values[key]
      if (typeof value !== 'string' || !/^[#\w.,%() /-]+$/.test(value)) throw new Error(t('main:addonInvalid', { field: key }))
      return '--' + key + ':' + value
    })
    if (typeof values.font !== 'string' || /[{};@\\]/.test(values.font)) throw new Error(t('main:addonInvalid', { field: 'font' }))
    if (values.scheme !== 'light' && values.scheme !== 'dark') throw new Error(t('main:addonInvalid', { field: 'color-scheme' }))
    this.css = ':root{' + colors.join(';') + ';color-scheme:' + values.scheme + ';font-family:' + values.font + ';color:var(--fg);background:var(--bg)}' +
      // 사용자 출처 CSS는 기본 부품의 고유 모양을 끄지 못해 배경·테두리가 무시된다. 체크칸·범위 등은 고유 모양을 둔다
      'button,textarea,input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=file]){appearance:none;font:inherit;background:var(--bg-soft);color:inherit;border:1px solid var(--border);border-radius:6px;padding:5px 9px}' +
      'button:hover{border-color:var(--accent)}table{border-collapse:collapse}th,td{border:1px solid var(--border);padding:6px}th{background:var(--bg-soft)}'
    for (const contents of this.sheets.keys()) this.applyTheme(contents)
  }

  private applyTheme(contents: WebContents) {
    const previous = this.sheets.get(contents)
    const next = contents.insertCSS(this.css, { cssOrigin: 'user' })
    this.sheets.set(contents, next)
    void next.then(async () => {
      if (previous && !contents.isDestroyed()) await contents.removeInsertedCSS(await previous)
    }).catch(e => log.warn('addons', errMsg(e)))
  }

  constructor(private preload: string) {}

  partition(id: string): string { return PARTITION + id }

  /** 허용된 애드온을 열 수 있게 하고 주소를 돌려준다 */
  open(next: OpenedAddon): string {
    const { id, revision, entry } = next.addon
    this.prepare(id)
    if (this.opened.get(id)?.addon.revision !== revision) this.opened.set(id, next)
    return `${ADDON_SCHEME}://${id}/${entry!.split('/').map(encodeURIComponent).join('/')}`
  }
  revoke(id: string): void { this.opened.delete(id) }

  private prepare(id: string): Session {
    const isolated = session.fromPartition(this.partition(id))
    if (this.sessions.has(isolated)) return isolated
    this.sessions.set(isolated, id)
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    isolated.setPermissionCheckHandler(() => false)
    isolated.on('will-download', event => { event.preventDefault(); log.warn('addons', `내려받기 막음 ${id}`) })
    isolated.webRequest.onBeforeRequest((details, callback) => {
      const allowed = this.allowsRequest(id, details.url)
      if (!allowed) log.warn('addons', `인터넷 막음 ${id} ${details.url.slice(0, 80)}`)
      callback({ cancel: !allowed })
    })
    isolated.protocol.handle(ADDON_SCHEME, async request => this.serve(id, request))
    return isolated
  }

  private allowsRequest(id: string, address: string): boolean {
    const url = new URL(address)
    if (['data:', 'blob:', 'devtools:'].includes(url.protocol)) return true
    if (url.protocol === `${ADDON_SCHEME}:`) return url.hostname === id
    const origin = url.origin.replace(/^wss:/, 'https:')
    return this.opened.get(id)?.addon.uses.web.includes(origin) === true
  }

  private serve(id: string, request: Request): Response {
    const url = new URL(request.url), opened = this.opened.get(id)
    if (!opened || url.hostname !== id || !['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 403 })
    try {
      const file = addonPath(decodeURIComponent(url.pathname.slice(1)))
      const data = opened.files.get(file)
      if (!data) return new Response(null, { status: 404 })
      const headers = new Headers({ 'Content-Type': TYPES[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream' })
      const web = opened.addon.uses.web.flatMap(origin => [origin, origin.replace(/^https:/, 'wss:')]).join(' ')
      headers.set('Cache-Control', 'no-store')
      headers.set('X-DNS-Prefetch-Control', 'off')
      headers.set('Content-Security-Policy', `default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: ${web}; form-action 'none'; base-uri 'none'; object-src 'none'`)
      return new Response(new Uint8Array(data), { headers })
    } catch (e) {
      log.warn('addons', `파일 오류 ${id} ${url.pathname} ${errMsg(e)}`)
      return new Response(null, { status: 404 })
    }
  }

  readonly webPreferences = (id: string): WebPreferences => ({
    preload: this.preload, session: this.prepare(id), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true
  })

  /** 가운데 탭 webview가 붙을 때: 애드온이면 전용 세션·preload를 준다. 아니면 false */
  attach(params: Record<string, string>, prefs: WebPreferences): boolean {
    if (!params.src.startsWith(`${ADDON_SCHEME}:`)) {
      if (params.partition?.startsWith(PARTITION)) throw new Error('addon partition for another page')
      return false
    }
    const id = new URL(params.src).hostname
    if (!this.opened.has(id)) throw new Error('addon not opened')
    params.partition = prefs.partition = this.partition(id)
    prefs.preload = this.preload
    delete params.allowpopups
    return true
  }

  /** 애드온 화면이면 자기 주소 밖으로 못 나가게 하고, 글을 받을 한울 창을 기억한다 */
  guard(contents: WebContents, host: WebContents): boolean {
    const id = this.sessions.get(contents.session)
    if (!id) return false
    this.views.set(contents, { host, opened: this.opened.get(id) })
    contents.on('dom-ready', () => { this.sheets.delete(contents); this.applyTheme(contents) })
    contents.once('destroyed', () => this.sheets.delete(contents))
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const check = (event: { preventDefault(): void }, url: string) => {
      if (!url.startsWith(`${ADDON_SCHEME}://${id}/`)) { event.preventDefault(); log.warn('addons', `이동 막음 ${id} ${url.slice(0, 80)}`) }
    }
    contents.on('will-navigate', (event, url) => check(event, url))
    contents.on('will-redirect', (event, url) => check(event, url))
    return true
  }

  /** 이미 열린 창을 다른 한울 창에서 다시 열면 글은 그 창으로 간다. 옛 내용의 화면이면 false */
  rehost(contents: WebContents, host: WebContents): boolean {
    const view = this.views.get(contents), id = this.sessions.get(contents.session)
    if (!view || !id || view.opened !== this.opened.get(id)) return false
    view.host = host
    return true
  }

  /** window.hanul을 부른 애드온. 맨 위 화면이 자기 주소에 있을 때만 인정한다 */
  caller(event: IpcMainInvokeEvent): { addon: Addon; host: WebContents } {
    const id = this.sessions.get(event.sender.session)
    const view = this.views.get(event.sender), opened = id && this.opened.get(id)
    if (!opened || view?.opened !== opened || event.senderFrame !== event.sender.mainFrame || !event.senderFrame?.url.startsWith(`${ADDON_SCHEME}://${id}/`)) throw new Error(t('main:addonNotOpen'))
    return { addon: opened.addon, host: view.host }
  }
}

export const addonPreload = (dir: string): string => path.join(dir, '../preload/addon.js')
