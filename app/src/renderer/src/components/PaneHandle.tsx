// 칸 경계(끌기 손잡이): 끌어서 폭 바꾸기, 두 번 눌러 기본 폭, 초점이 있으면 ←→로 조절
import { t } from '../../../shared/i18n'
import { useState } from 'react'
import { PANE_STEP } from '@shared/panes'
import type { PaneWidths } from '@shared/ipc-types'

export function PaneHandle({ which, widths, move, reset, save }: {
  which: 'sidebar' | 'chat'; widths: PaneWidths
  move: (which: 'sidebar' | 'chat', delta: number, from?: PaneWidths, commit?: boolean) => PaneWidths; reset: () => void; save: (w: PaneWidths) => void
}) {
  const [dragging, setDragging] = useState(false)
  const label = which === 'sidebar' ? t('workspace:resizeExplorer') : t('workspace:resizeChat')
  const style = which === 'sidebar' ? { left: widths.sidebar } : { left: `calc(100% - ${widths.chat}px)` }
  return <div role="separator" aria-orientation="vertical" aria-label={label} title={t('workspace:resizeHint', { label })} tabIndex={0}
    aria-valuenow={which === 'sidebar' ? widths.sidebar : widths.chat}
    className={`pane-handle pane-${which} ${dragging ? 'dragging' : ''}`} style={style}
    onPointerDown={e => {
      if (e.button !== 0) return
      e.preventDefault()
      const start = e.clientX, from = widths, target = e.currentTarget
      target.setPointerCapture(e.pointerId)
      setDragging(true); document.body.classList.add('pane-resizing')
      let last = from
      const onMove = (ev: PointerEvent) => { last = move(which, ev.clientX - start, from) }
      const onUp = () => {
        target.removeEventListener('pointermove', onMove); target.removeEventListener('pointerup', onUp); target.removeEventListener('pointercancel', onUp)
        setDragging(false); document.body.classList.remove('pane-resizing')
        if (last !== from) save(last)
      }
      target.addEventListener('pointermove', onMove); target.addEventListener('pointerup', onUp); target.addEventListener('pointercancel', onUp)
    }}
    onDoubleClick={reset}
    onKeyDown={e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      move(which, (e.key === 'ArrowRight' ? 1 : -1) * PANE_STEP * (e.shiftKey ? 4 : 1), undefined, true)
    }} />
}
