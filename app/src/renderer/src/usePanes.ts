// 일반 모드 칸 폭: 저장된 값을 읽고, 끌기·화살표로 바꾸고, 놓을 때 저장한다.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PaneWidths } from '@shared/ipc-types'
import { clampPanes, DEFAULT_PANES, fitPanes, movePane } from '@shared/panes'
import { api } from './api'

export function usePanes(enabled: boolean, body: React.RefObject<HTMLElement | null>) {
  const [widths, setWidths] = useState<PaneWidths>(DEFAULT_PANES)
  const latest = useRef(widths)
  latest.current = widths
  // 사용자가 정한 폭(저장값). 보이는 폭은 매번 이 값에서 창 폭에 맞춰 줄이므로, 창을 다시 키우면 돌아온다
  const chosen = useRef<PaneWidths>(DEFAULT_PANES)
  useEffect(() => {
    if (!enabled) return
    void api.invoke('settings.paneWidths').then(w => { chosen.current = clampPanes(w); setWidths(clampPanes(w, body.current?.clientWidth)) }).catch(e => console.error('[칸 폭] 읽기 오류', e))
    // 창을 줄이면 편집기 최소 폭이 남도록 보이는 폭만 줄인다(저장은 하지 않는다)
    const fit = () => setWidths(fitPanes(chosen.current, body.current?.clientWidth))
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [enabled])
  const save = useCallback((w: PaneWidths) => {
    chosen.current = w
    const started = performance.now()
    void api.invoke('settings.setPaneWidths', w).then(() => console.info(`[칸 폭] 저장 ${w.sidebar}/${w.chat} ${Math.round(performance.now() - started)}ms`)).catch(e => console.error('[칸 폭] 저장 오류', e))
  }, [])
  /** delta만큼 옮긴다. commit=true면 저장 */
  const move = useCallback((which: 'sidebar' | 'chat', delta: number, from = latest.current, commit = false) => {
    const next = movePane(from, which, delta, body.current?.clientWidth)
    setWidths(next)
    chosen.current = next
    if (commit) save(next)
    return next
  }, [save])
  const reset = useCallback(() => { const next = clampPanes(DEFAULT_PANES, body.current?.clientWidth); setWidths(next); save(next) }, [save])
  return { widths, move, reset, save }
}
