// 지금 화면에 붙어 있는 브라우저·Preview 탭의 webview. AI가 볼 탭을 고를 때 쓴다.
import { t } from '../../../shared/i18n'
import type { WebviewTag } from 'electron'
import type { Tab, WorkspaceState } from './types'

const views = new Map<string, WebviewTag>()
export function addBrowserView(id: string, view: WebviewTag): void { views.set(id, view) }
export function removeBrowserView(id: string, view: WebviewTag): void { if (views.get(id) === view) views.delete(id) }

export async function reloadBrowserView(id: string, waitForLoad: boolean): Promise<number | undefined> {
  const view = views.get(id)
  if (!view) return
  const contentsId = view.getWebContentsId()
  if (!waitForLoad) {
    view.reload()
    return contentsId
  }
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      view.removeEventListener('did-stop-loading', loaded)
    }
    const loaded = () => { cleanup(); resolve() }
    const timer = setTimeout(() => { cleanup(); reject(new Error(t('workspace:browserReloadTimeout'))) }, 8000)
    view.addEventListener('did-stop-loading', loaded)
    try { view.reload() } catch (error) { cleanup(); reject(error) }
  })
  return views.get(id) === view ? contentsId : undefined
}

/** AI가 볼 수 있는 탭(웹 주소를 연 브라우저, Preview) */
const isWebTab = (tab: Tab | undefined): tab is Tab => {
  if (!tab?.state) return false
  const info = tab.state as { url?: string; view?: string; image?: string }
  const web = /^https?:\/\//i.test(info.url ?? '')
  return tab.kind === 'browser' ? web : tab.kind === 'preview' ||
    tab.kind === 'activity' && (info.view === 'preview' || info.view === 'browser' && web && !info.image)
}

/** 볼 탭: 지정한 탭, 없으면 보고 있는 탭 */
export function webTab(state: WorkspaceState, id?: string): Tab | undefined {
  if (id) return isWebTab(state.tabs[id]) ? state.tabs[id] : undefined
  const { kinds, outer } = state
  for (const kind of [...new Set([outer.active, 'activity', 'browser', 'preview'] as const)]) {
    const { groups, focusedGroup } = kinds[kind]
    for (const group of [groups[focusedGroup], ...Object.values(groups)]) {
      const tab = group?.active ? state.tabs[group.active] : undefined
      if (isWebTab(tab)) return tab
    }
  }
  for (const group of Object.values(kinds.activity.groups)) {
    const tab = group.tabs.map(id => state.tabs[id]).find(isWebTab)
    if (tab) return tab
  }
  return undefined
}

export function browserTabByContents(contentsId: number): string | undefined {
  for (const [id, view] of views) {
    try { if (view.getWebContentsId() === contentsId) return id } catch { /* 아직 연결되기 전 */ }
  }
}

/** 탭의 webview가 화면에 붙을 때까지 기다린다 */
export async function browserViewReady(id: string, timeoutMs = 8000): Promise<number | null> {
  const until = Date.now() + timeoutMs
  do {
    const view = views.get(id)
    if (view) { try { return view.getWebContentsId() } catch { /* 아직 안 붙음 */ } }
    await new Promise(ok => setTimeout(ok, 100))
  } while (Date.now() < until)
  return null
}
