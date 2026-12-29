// 작업 영역 브라우저 탭: Electron <webview>(DOM 안의 페이지라 메뉴·창이 그 위에 그대로 뜬다).
// 보안 설정(분리 세션·sandbox 등)은 메인의 will-attach-webview가 강제한다. src는 처음 한 번만 주고 이후 이동은 loadURL로 한다(바꾸면 다시 읽음).
import { t } from '../../../shared/i18n'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useKeyLabel, useShortcut } from '../shortcuts'
import { BrowserIcon } from './browserIcons'
import './browser.css'
import { bookmarkNameLimit, bookmarkUrl } from '../../../shared/bookmark'
import { BookmarkBar, useBookmarks } from './Bookmarks'
import type { WebviewTag } from 'electron'
import { api, errText } from '../api'
import { addressOrSearch } from '@shared/browserUrl'
import { AiUseBar } from './AiUseBar'
import { addBrowserView, removeBrowserView } from './browserViews'
import type { Tab } from './types'

type Status = { ready: boolean; canGoBack: boolean; canGoForward: boolean }
type Failure = { description: string; url: string }
/** 그룹 ⋯ 메뉴에서 이 탭의 개발자 도구를 여닫을 때 보내는 이벤트(detail: 탭 ID) */
export const BROWSER_DEVTOOLS_EVENT = 'hanul:browser-devtools'

/** 주소창 글: 사이트는 진하게, 나머지는 흐리게 */
function addressParts(address: string): { site: string; rest: string; secure: boolean } {
  try {
    const url = new URL(address)
    if (!/^https?:$/.test(url.protocol)) return { site: address, rest: '', secure: false }
    return { site: url.host, rest: `${url.pathname === '/' ? '' : url.pathname}${url.search}${url.hash}`, secure: url.protocol === 'https:' }
  } catch { return { site: address, rest: '', secure: false } }
}
// 로딩 중인 탭. 저장되는 작업 영역 상태에는 넣지 않는다.
const loadingTabs = new Set<string>()
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function setLoading(id: string, loading: boolean) {
  if (loadingTabs.has(id) === loading) return
  if (loading) loadingTabs.add(id)
  else loadingTabs.delete(id)
  for (const listener of listeners) listener()
}
function useLoading(id: string) {
  return useSyncExternalStore(subscribe, () => loadingTabs.has(id))
}
/** 탭 아이콘(children) 자리에 로딩 중에는 도는 표시 */
export function BrowserTabIcon({ id, children }: { id: string; children: ReactNode }) {
  return useLoading(id) ? <span className="spinner browser-loading" aria-hidden="true" /> : children
}

export function BrowserTab({ tab, onUpdate, local, onOpen }: {
  onOpen?: (url: string) => void; tab: Tab; onUpdate?: (url?: string, title?: string) => void; local?: { revision: number }
}) {
  const url = (tab.state as { url: string }).url
  const restoredFile = !local && /^file:/i.test(url)
  const [src, setSrc] = useState(restoredFile ? '' : url)
  const [address, setAddress] = useState(url)
  const [status, setStatus] = useState<Status>({ ready: false, canGoBack: false, canGoForward: false })
  const [error, setError] = useState(restoredFile ? t('main:previewAddress') : '')
  const browser = !local && tab.kind === 'browser'
  const bookmarks = useBookmarks(browser, setError)
  const icon = useRef<string | undefined>(undefined)
  const loading = useLoading(tab.id)
  const current = bookmarkUrl(url)
  const saved = bookmarks.items.some(item => item.url === current)
  const starLabel = saved ? t('workspace:bookmarkRemove') : t('workspace:bookmarkAdd')
  const [failure, setFailure] = useState<Failure | null>(null)
  const [editing, setEditing] = useState(!url)
  const [devTools, setDevTools] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  // 주소 글을 누르면 숨겨 둔 입력칸을 보인 뒤 커서를 넣고 전체를 고른다
  const focusAddress = useRef(false)
  useEffect(() => {
    if (!editing || !focusAddress.current) return
    focusAddress.current = false
    input.current?.focus()
    input.current?.select()
  }, [editing])
  const view = useRef<WebviewTag | null>(null)
  const pendingAddress = useRef<string | null>(null)
  const load = (webview: WebviewTag, next: string) => {
    try {
      void webview.loadURL(next).catch(e => {
        if (!String(e).includes('ERR_ABORTED')) { console.error('[브라우저] 이동 오류', e); setError(errText(e)) }
      })
    } catch (e) {
      console.error('[브라우저] 이동 오류', e)
      setError(errText(e))
    }
  }
  const update = useRef(onUpdate)
  update.current = onUpdate
  useEffect(() => { setAddress(url) }, [url])
  useEffect(() => {
    const el = view.current; if (!el) return
    const started = performance.now()
    // webview 메서드는 페이지가 붙기 전(dom-ready 전)에 부르면 오류를 던진다
    const sync = () => { try { setStatus({ ready: true, canGoBack: el.canGoBack(), canGoForward: el.canGoForward() }) } catch { /* 아직 안 붙음 */ } }
    const loaded = () => {
      sync()
      try { update.current?.(el.getURL(), el.getTitle()) } catch { /* 아직 안 붙음 */ }
    }
    const navigated = (e: Event) => {
      const n = e as Event & { url: string; isMainFrame?: boolean }
      if (n.isMainFrame === false) return
      if (e.type === 'did-navigate') icon.current = undefined
      setError(''); setFailure(null); update.current?.(n.url); sync()
    }
    const titled = (e: Event) => update.current?.(undefined, (e as Event & { title: string }).title)
    const failed = (e: Event) => {
      const f = e as Event & { errorCode: number; errorDescription: string; isMainFrame: boolean; validatedURL: string }
      if (f.isMainFrame && f.errorCode !== -3) setFailure({ description: f.errorDescription, url: f.validatedURL })
    }
    let logged = false
    const ready = () => {
      loaded()
      addBrowserView(tab.id, el)
      if (!logged) { logged = true; console.info(`[브라우저] ${tab.id} ready ${Math.round(performance.now() - started)}ms`) }
      const next = pendingAddress.current
      pendingAddress.current = null
      if (next) load(el, next)
    }
    const events: [string, (e: Event) => void][] = [
      ['page-favicon-updated', e => { icon.current = (e as Event & { favicons: string[] }).favicons.find(url => /^(https?:|data:)/i.test(url)) }],
      ['did-start-loading', () => { if (!local) setLoading(tab.id, true) }],
      ['did-stop-loading', () => { if (!local) setLoading(tab.id, false); loaded() }],
      ['did-navigate', navigated], ['did-navigate-in-page', navigated], ['page-title-updated', titled], ['did-fail-load', failed], ['dom-ready', ready]]
    for (const [name, fn] of events) el.addEventListener(name, fn)
    return () => { removeBrowserView(tab.id, el); setLoading(tab.id, false); for (const [name, fn] of events) el.removeEventListener(name, fn) }
  }, [tab.id, !!src])
  const loadedRevision = useRef(local?.revision)
  useEffect(() => {
    if (!local || loadedRevision.current === local.revision) return
    loadedRevision.current = local.revision
    try { view.current?.reloadIgnoringCache() }
    catch (e) {
      const el = view.current
      if (!el) return
      const reload = () => {
        el.removeEventListener('dom-ready', reload)
        el.reloadIgnoringCache()
      }
      el.addEventListener('dom-ready', reload)
      return () => { el.removeEventListener('dom-ready', reload) }
    }
  }, [local?.revision])
  const go = (input: string) => {
    let next: string
    try { next = addressOrSearch(input) } catch (e) { setError(errText(e)); return }
    if (next.startsWith('file:')) { onOpen?.(next); return }
    setError('')
    console.info(`[브라우저] ${tab.id} navigate`)
    if (!src) { setSrc(next); return }
    const webview = view.current
    if (!webview) return
    if (status.ready) load(webview, next)
    else pendingAddress.current = next
  }
  const el = () => view.current
  const toolUnavailable = !src ? t('workspace:openUrlFirst') : !status.ready ? t('workspace:waitingForPage') : undefined
  const toggleDevTools = () => {
    if (toolUnavailable) return
    const next = !devTools
    console.info(`[브라우저] ${tab.id} 개발자 도구 ${next ? '열기' : '닫기'}`)
    if (!next) { try { void api.invoke('browser.devTools', el()!.getWebContentsId(), null).catch(e => setError(errText(e))) } catch { /* 페이지가 이미 떨어짐 */ } }
    setDevTools(next)
  }
  // F12: 커서가 이 탭(도구줄·페이지·개발자 도구)에 있을 때만
  useShortcut('devTools', target => {
    const at = target ?? document.activeElement
    if (local || !at || !root.current?.contains(at)) return false
    toggleDevTools()
  })
  useEffect(() => {
    const listen = (e: Event) => { if ((e as CustomEvent<string>).detail === tab.id) toggleDevTools() }
    window.addEventListener(BROWSER_DEVTOOLS_EVENT, listen)
    return () => window.removeEventListener(BROWSER_DEVTOOLS_EVENT, listen)
  })
  const devHost = useRef<WebviewTag | null>(null)
  useEffect(() => {
    const host = devHost.current
    if (!devTools || !host) return
    // 개발자 도구 화면이 실리면 dom-ready가 한 번 더 오므로 처음 한 번만 연결한다
    const opened = () => {
      host.removeEventListener('dom-ready', opened)
      try { void api.invoke('browser.devTools', el()!.getWebContentsId(), host.getWebContentsId()).catch(e => { setError(errText(e)); setDevTools(false) }) }
      catch (e) { console.error('[브라우저] 개발자 도구 연결 오류', e); setDevTools(false) }
    }
    host.addEventListener('dom-ready', opened)
    return () => { host.removeEventListener('dom-ready', opened) }
  }, [devTools])
  const devToolsKey = useKeyLabel('devTools')
  const parts = addressParts(address)
  const showText = !editing && !!src && !!address
  return <div className="browser-tab" ref={root}>{!local && tab.kind !== 'activity' && <form className="browser-toolbar" onSubmit={e => { e.preventDefault(); input.current?.blur(); go(address) }}>
    <button type="button" className="icon-btn" aria-label={t('workspace:back')} disabled={!status.canGoBack} title={status.canGoBack ? t('workspace:back') : t('workspace:noPreviousPage')} onClick={() => el()?.goBack()}><BrowserIcon name="back" /></button>
    <button type="button" className="icon-btn" aria-label={t('workspace:forward')} disabled={!status.canGoForward} title={status.canGoForward ? t('workspace:forward') : t('workspace:noNextPage')} onClick={() => el()?.goForward()}><BrowserIcon name="forward" /></button>
    <button type="button" className="icon-btn" aria-label={loading ? t('workspace:stopLoading') : t('workspace:browserReload')} disabled={!loading && !!toolUnavailable} title={loading ? t('workspace:stopLoading') : toolUnavailable ?? t('workspace:browserReload')} onClick={() => loading ? el()?.stop() : el()?.reload()}><BrowserIcon name={loading ? 'stop' : 'reload'} /></button>
    <div className="browser-address" onMouseDown={e => { if (e.target !== input.current && !(e.target as Element).closest('button')) { e.preventDefault(); focusAddress.current = true; setEditing(true); if (editing) { input.current?.focus(); input.current?.select() } } }}>
      {src && <BrowserIcon name={parts.secure ? 'lock' : 'globe'} />}
      {showText && <span className="browser-address-text" title={address}><b>{parts.site}</b>{parts.rest}</span>}
      <input ref={input} aria-label={t('workspace:address')} value={address} placeholder={t('workspace:enterUrl')} autoFocus={!src} hidden={showText} spellCheck={false}
        onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} onChange={e => setAddress(e.target.value)} />
      {browser && <button type="button" className="icon-btn bookmark-star" title={starLabel} aria-label={starLabel}
        aria-pressed={saved} disabled={!current || !status.ready} onClick={() => {
          if (!current) return
          const title = el()?.getTitle().replace(/\s+/g, ' ').trim()
          const name = (!title || title.includes('@') && title.includes('://') ? new URL(current).host : title).slice(0, bookmarkNameLimit)
          bookmarks.change(saved ? { action: 'remove', url: current } : { action: 'add', url: current, name, icon: icon.current })
        }}><BrowserIcon name="star" /></button>}
    </div>
    <button type="button" className={`icon-btn${devTools ? ' on' : ''}`} aria-label={t('workspace:developerTools')} aria-pressed={devTools} disabled={!!toolUnavailable} title={toolUnavailable ?? t('workspace:developerToolsKey', { key: devToolsKey ? ` (${devToolsKey})` : '' })} onClick={toggleDevTools}><BrowserIcon name="devTools" /></button>
    <button type="button" className="icon-btn" aria-label={t('workspace:openInDefaultBrowser')} disabled={!!toolUnavailable} title={toolUnavailable ?? t('workspace:openInDefaultBrowser')} onClick={() => { const current = el()?.getURL() || src; void api.invoke('browser.external', current).catch(e => setError(errText(e))) }}><BrowserIcon name="external" /></button>
  </form>}
    {browser && !!bookmarks.items.length && onOpen && <BookmarkBar {...bookmarks} go={go} open={onOpen} />}
    <AiUseBar view={view} />{error && <div role="alert">{error}</div>}
    <div className="browser-body"><div className="browser-page">
      {src ? <webview ref={view as never} className="browser-view" src={src} allowpopups={local ? undefined : 'true' as never} partition={local ? 'hanul-preview' : 'persist:hanul-browser'} /> : <div className="browser-view" />}
      {!src && <div className="browser-page-note"><BrowserIcon name="globe" /><strong>{t('workspace:enterUrlPrompt')}</strong><span>{t('workspace:urlExample')}</span></div>}
      {failure && <div className="browser-page-note" role="alert"><BrowserIcon name="warning" /><strong>{t('workspace:pageFailed')}</strong>
        <span>{failure.url} <code>{failure.description}</code></span>
        <button type="button" onClick={() => { setFailure(null); el()?.reload() }}>{t('workspace:retry')}</button></div>}
    </div>
      {devTools && <webview ref={devHost as never} className="browser-devtools" src="about:blank" partition="hanul-devtools" />}
    </div>
  </div>
}
