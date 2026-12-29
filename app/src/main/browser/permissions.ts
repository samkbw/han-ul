import type { Session, WebContents } from 'electron'
import { t } from '../../shared/i18n'

const automatic = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write'])
function origin(url: string): string | undefined {
  try {
    const site = new URL(url)
    if (site.protocol === 'https:' || site.protocol === 'http:') return site.origin
  } catch { return undefined }
}

function names(permission: string, media?: string[]) {
  switch (permission) {
    case 'media':
      if (!media?.length || media.some(kind => kind !== 'video' && kind !== 'audio')) return []
      return media.map(kind => kind === 'video' ? 'camera' as const : 'microphone' as const).sort()
    case 'geolocation':
    case 'geolocation-approximate': return ['location'] as const
    case 'notifications': return ['notifications'] as const
    case 'clipboard-read':
    case 'deprecated-sync-clipboard-read': return ['clipboardRead'] as const
    default: return []
  }
}

type Answer = (ok: boolean) => void
type Tab = {
  site?: string
  allowed: Set<string>
  pending: Map<string, Answer[]>
  ask: (message: string) => Promise<boolean>
}

export function browserPermissions(session: Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>) {
  const tabs = new WeakMap<WebContents, Tab>()
  function find(guest: WebContents | null, url: string) {
    if (!guest || guest.isDestroyed()) return
    const tab = tabs.get(guest)
    if (tab?.site && tab.site === origin(url) && tab.site === origin(guest.getURL())) return tab
  }
  session.setPermissionCheckHandler((guest, permission, url, details) => {
    if (automatic.has(permission)) return true
    const tab = find(guest, details.securityOrigin ?? url)
    const keys = names(permission, details.mediaType && [details.mediaType])
    return !!tab && keys.length > 0 && keys.every(key => tab.allowed.has(key))
  })
  session.setPermissionRequestHandler((guest, permission, answer, details) => {
    if (automatic.has(permission)) return answer(true)
    const tab = find(guest, ('securityOrigin' in details && details.securityOrigin) || details.requestingUrl)
    const keys = names(permission, 'mediaTypes' in details ? details.mediaTypes : undefined)
    if (!tab || !keys.length) return answer(false)
    const missing = keys.filter(key => !tab.allowed.has(key))
    if (!missing.length) return answer(true)
    const id = missing.join(',')
    const pending = tab.pending.get(id)
    if (pending) { pending.push(answer); return }
    const callbacks = [answer]
    tab.pending.set(id, callbacks)
    const finish = (ok: boolean) => {
      if (tab.pending.get(id) !== callbacks) return
      tab.pending.delete(id)
      const allow = ok && find(guest, details.requestingUrl) === tab
      if (allow) for (const key of missing) tab.allowed.add(key)
      for (const callback of callbacks) callback(allow)
    }
    const permissionNames = missing.map(key => t(`main:browser_${key}` as const)).join(', ')
    void tab.ask(t('main:browserPermissionMessage', { site: tab.site!, permission: permissionNames })).then(finish, () => finish(false))
  })
  return (guest: WebContents, ask: Tab['ask']) => {
    const tab: Tab = { site: origin(guest.getURL()), allowed: new Set(), pending: new Map(), ask }
    tabs.set(guest, tab)
    const cancel = () => {
      const requests = [...tab.pending.values()]
      tab.pending.clear()
      for (const callbacks of requests) for (const answer of callbacks) answer(false)
    }
    guest.on('did-start-navigation', event => {
      if (event.isMainFrame && !event.isSameDocument) cancel()
    })
    guest.on('did-navigate', (_, url) => {
      cancel()
      const site = origin(url)
      if (site !== tab.site) tab.allowed.clear()
      tab.site = site
    })
    guest.once('destroyed', () => { tabs.delete(guest); cancel() })
  }
}
