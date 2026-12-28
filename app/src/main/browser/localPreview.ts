import { t } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { net, protocol, session, type Event, type WebContents, type WebContentsWillFrameNavigateEventParams } from 'electron'
import { log } from '../log'
import { ADDON_SCHEME_PRIVILEGES } from '../addons/pages'
import { realAbsolute, resolveFile } from '../projects/paths'
import { PREVIEW_PARTITION, PREVIEW_SCHEME, previewPath, samePreviewFolder } from './previewPaths'

const HTML_PREVIEW_SCHEME = 'hanul-html-preview'
const HTML_PREVIEW_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'; sandbox allow-scripts",
  'Connection-Allowlist': '()',
  'X-DNS-Prefetch-Control': 'off'
}

protocol.registerSchemesAsPrivileged([{
  scheme: PREVIEW_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, allowExtensions: true }
}, {
  scheme: HTML_PREVIEW_SCHEME,
  privileges: { standard: true, secure: true }
}, ADDON_SCHEME_PRIVILEGES])

type Entry = { host: WebContents; root: string; path: string; dependencies: Set<string>; outside: boolean }

export class LocalPreviews {
  private readonly entries = new Map<string, Entry>()
  private readonly html = new Map<string, { host: WebContents; source: string; navigating: boolean }>()
  private readonly owners = new WeakSet<WebContents>()
  readonly session = session.fromPartition(PREVIEW_PARTITION)

  constructor() {
    const isolated = this.session
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    isolated.setPermissionCheckHandler(() => false)
    isolated.webRequest.onBeforeRequest({ urls: ['file://*/*'] }, (_details, callback) => callback({ cancel: true }))
    isolated.protocol.handle(PREVIEW_SCHEME, request => this.serve(request))
    session.defaultSession.protocol.handle(HTML_PREVIEW_SCHEME, request => {
      const started = performance.now()
      const entry = this.html.get(request.url)
      if (!entry?.navigating || request.method !== 'GET') {
        log.warn('preview', `HTML document denied ${Math.round(performance.now() - started)}ms`)
        return new Response(null, { status: 403 })
      }
      entry.navigating = false
      const response = new Response(entry.source, { headers: HTML_PREVIEW_HEADERS })
      log.info('preview', `HTML document served ${Math.round(performance.now() - started)}ms`)
      return response
    })
  }

  guardHtmlFrames(host: WebContents): void {
    const isHtml = (url?: string) => url?.startsWith(`${HTML_PREVIEW_SCHEME}:`)
    const check = (event: Event<WebContentsWillFrameNavigateEventParams>) => {
      const { url, frame, initiator, isMainFrame } = event
      const entry = this.html.get(url)
      if (isHtml(frame?.url) || isHtml(initiator?.url) ||
          (isHtml(url) && (isMainFrame || frame?.parent !== host.mainFrame || initiator !== host.mainFrame || entry?.host !== host))) {
        event.preventDefault()
        log.warn('preview', 'HTML frame navigation blocked')
      } else if (entry) {
        // The custom protocol request carries no frame identity, so authorize it at navigation time.
        entry.navigating = true
      }
    }
    host.on('will-frame-navigate', check)
    host.on('will-redirect', check)
  }

  openHtml(host: WebContents, source: string): string {
    if (host.isDestroyed()) throw new Error(t('main:windowClosed'))
    const url = `${HTML_PREVIEW_SCHEME}://${randomUUID()}/`
    this.html.set(url, { host, source, navigating: false })
    this.track(host)
    return url
  }

  async open(host: WebContents, root: string, input: string, allowOutside = false): Promise<string> {
    root = realAbsolute(root)
    const file = resolveFile(root, input)
    if ((file.outside && !allowOutside) || !(await stat(file.absolutePath)).isFile()) throw new Error(t('main:checkPreviewFile'))
    if (host.isDestroyed()) throw new Error(t('main:windowClosed'))
    const id = randomUUID()
    const relative = file.outside ? path.basename(file.absolutePath) : file.relPath
    const dependency = process.platform === 'win32' ? relative.toLowerCase() : relative
    this.entries.set(id, { host, root: file.outside ? path.dirname(file.absolutePath) : root, path: relative, dependencies: new Set([dependency]), outside: file.outside })
    this.track(host)
    return `${PREVIEW_SCHEME}://${id}/${relative.split('/').map(encodeURIComponent).join('/')}`
  }

  private track(host: WebContents): void {
    if (!this.owners.has(host)) {
      this.owners.add(host)
      const release = () => {
        for (const [key, value] of this.entries) if (value.host === host) this.entries.delete(key)
        for (const [key, value] of this.html) if (value.host === host) this.html.delete(key)
      }
      host.once('destroyed', release)
      host.on('did-start-navigation', details => { if (details.isMainFrame && !details.isSameDocument) release() })
    }
  }

  allows(url: URL, host: WebContents): boolean {
    return url.protocol === `${PREVIEW_SCHEME}:` && this.entries.get(url.hostname)?.host === host
  }

  /** 이 창이 연 프로젝트 안 파일의 Preview 주소인지 */
  inProject(address: string, host: WebContents): boolean {
    try {
      const url = new URL(address)
      return this.allows(url, host) && !this.entries.get(url.hostname)!.outside
    } catch { return false }
  }

  close(host: WebContents, url: string): void {
    if (this.html.get(url)?.host === host) { this.html.delete(url); return }
    const parsed = new URL(url)
    if (this.allows(parsed, host)) this.entries.delete(parsed.hostname)
  }

  affected(host: WebContents, url: string, paths: string[]): boolean {
    const parsed = new URL(url)
    if (!this.allows(parsed, host)) return false
    const entry = this.entries.get(parsed.hostname)!
    if (!paths.some(file => entry.dependencies.has(process.platform === 'win32' ? file.toLowerCase() : file))) return false
    entry.dependencies = new Set([process.platform === 'win32' ? entry.path.toLowerCase() : entry.path])
    return true
  }

  private async serve(request: Request): Promise<Response> {
    const url = new URL(request.url), entry = this.entries.get(url.hostname)
    if (!entry || !['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 403 })
    const started = performance.now()
    try {
      const { file, requested, realPath } = previewPath(entry.root, url)
      if (entry.outside && (requested !== entry.path || realPath !== entry.path)) return new Response(null, { status: 403 })
      if (samePreviewFolder(entry.path, requested)) {
        for (const dependency of [requested, realPath]) {
          entry.dependencies.add(process.platform === 'win32' ? dependency.toLowerCase() : dependency)
        }
      }
      if (!(await stat(file)).isFile()) return new Response(null, { status: 404 })
      const response = await net.fetch(pathToFileURL(file).href, { method: request.method, headers: request.headers })
      const headers = new Headers(response.headers)
      headers.set('Cache-Control', 'no-store')
      log.debug('preview', `resource loaded ${requested} ${Math.round(performance.now() - started)}ms`)
      return new Response(response.body, { status: response.status, headers })
    } catch (e) {
      log.warn('preview', `resource error ${url.pathname} ${String(e)}`)
      return new Response(null, { status: 404 })
    }
  }
}
