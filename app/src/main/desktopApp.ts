import type { Provider } from '../shared/ipc-types'
import { desktopLink, DESKTOP_SCHEMES } from '../shared/desktopLink'
import { appUrl } from './browser/url'
import { log } from './log'

export type DesktopDeps = { protocolApp: (scheme: string) => string; openExternal: (url: string) => Promise<void> }
/** 공식 딥 링크로 데스크톱 앱을 연다. 링크가 등록 안 됐으면 알림 문구를 돌려준다. */
export async function openDesktopApp(provider: Provider, folder: string, deps: DesktopDeps): Promise<{ opened: boolean; notice?: string }> {
  const started = Date.now()
  const link = desktopLink(provider, folder)
  if (!link) throw new Error('이 AI는 데스크톱 앱 링크가 없습니다.')
  const url = appUrl(link.url, DESKTOP_SCHEMES)
  log.info('app', `desktop open start ${provider} ${link.scheme}://`)
  if (!deps.protocolApp(link.scheme)) {
    log.warn('app', `desktop app not registered: ${link.scheme}://`)
    return { opened: false, notice: `${link.name} 데스크톱 앱이 설치되어 있지 않습니다.` }
  }
  try { await deps.openExternal(url) } catch (e) { log.error('app', `desktop open error ${provider}: ${String(e)}`); throw e }
  log.info('app', `desktop open done ${provider} ${Date.now() - started}ms`)
  return { opened: true }
}
