// AI가 볼 탭이 화면 어디에 있는지 본체에 알려 준다.
import type { TabPlace } from '@shared/ipc-types'
import type { FilePreviewState } from '../preview/files'
import { browserViewReady } from './browserViews'
import type { Tab } from './types'

/** Markdown·Mermaid처럼 한울 화면에 바로 그린 Preview인지(webview가 아님) */
function drawnHere(tab: Tab): boolean {
  if (tab.kind !== 'preview' && !(tab.kind === 'activity' && (tab.state as { view?: string } | undefined)?.view === 'preview')) return false
  const state = tab.state as FilePreviewState | { sourceUrl?: string }
  return 'format' in state && state.format !== 'web'
}

/** Preview가 다 그려질 때까지 기다려 자리와 글을 알려 준다 */
async function paneReady(id: string, timeoutMs = 8000): Promise<TabPlace | null> {
  const until = Date.now() + timeoutMs
  let before: string | undefined
  do {
    await new Promise(ok => setTimeout(ok, 300))
    const pane = document.querySelector<HTMLElement>(`[data-preview-pane="${CSS.escape(id)}"]`)
    const { x, y, width, height } = pane?.getBoundingClientRect() ?? { x: 0, y: 0, width: 0, height: 0 }
    if (!pane || !width || !height || pane.querySelector('[role="status"]')) { before = undefined; continue }
    // 그림까지 그려져 더 바뀌지 않으면 다 된 것으로 본다
    const now = `${pane.innerText}\n${pane.querySelectorAll('img').length}`
    if (now === before) return { pane: { x, y, width, height }, text: pane.innerText }
    before = now
  } while (Date.now() < until)
  return null
}

export async function tabPlace(tab: Tab): Promise<TabPlace | null> {
  if (drawnHere(tab)) return paneReady(tab.id)
  const contentsId = await browserViewReady(tab.id)
  return contentsId === null ? null : { contentsId }
}
