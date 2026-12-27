// 일반 모드 가운데 칸: 편집기 + 터미널 패널(아래쪽·오른쪽·편집기 탭). 위치·크기는 저장한다.
// 위치를 바꿔도 터미널 패널은 같은 자리(같은 React 요소)에 두어 터미널이 끊기지 않게 하고, 배치는 CSS로 바꾼다.
import { t } from '../../../shared/i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ProjectTaskTerminal, TerminalLayout } from '@shared/ipc-types'
import { clampTerminal, DEFAULT_TERMINAL } from '@shared/terminalLayout'
import { api, errText } from '../api'
import { TerminalPanel } from './TerminalPanel'

export function CenterArea({ editor, revealSidebar, projectId, open, onOpen, onError, revealEditor, launched, onTaskAttached }: {
  editor: React.ReactNode; revealSidebar?: React.ReactNode; projectId: string | null; open: boolean; onOpen: (open: boolean) => void; onError: (message: string) => void; revealEditor: number; launched?: ProjectTaskTerminal
  onTaskAttached?: (terminal: ProjectTaskTerminal) => void
}) {
  const [layout, setLayout] = useState<TerminalLayout>(DEFAULT_TERMINAL)
  const [tab, setTab] = useState<'editor' | 'terminal'>('terminal')
  const [dragging, setDragging] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { void api.invoke('terminal.layout').then(l => setLayout(clampTerminal(l))).catch(e => console.error('[터미널] 위치 읽기 오류', e)) }, [])
  const save = (next: TerminalLayout) => {
    const started = performance.now()
    setLayout(next)
    void api.invoke('terminal.setLayout', next).then(() => console.info(`[터미널] 위치 저장 ${next.position} ${next.size}px ${Math.round(performance.now() - started)}ms`))
      .catch(e => console.error('[터미널] 위치 저장 오류', e))
  }
  useEffect(() => { if (open && layout.position === 'tab') setTab('terminal') }, [open, layout.position, launched])
  useLayoutEffect(() => { if (revealEditor) setTab('editor') }, [revealEditor])
  const shown = open && !!projectId
  const pos = layout.position
  const style = shown && pos === 'bottom' ? { gridTemplateRows: `minmax(0, 1fr) ${layout.size}px` }
    : shown && pos === 'right' ? { gridTemplateColumns: `minmax(0, 1fr) ${layout.size}px` } : undefined
  const editorHidden = shown && pos === 'tab' && tab === 'terminal'
  return <div className={`center-area${revealSidebar ? ' sidebar-closed' : ''} term-${shown ? pos : 'none'}`} ref={box} style={style}>
    {revealSidebar && <div className="center-sidebar-toggle">{revealSidebar}</div>}
    {shown && pos === 'tab' && <div className="center-tabs" role="tablist">
      <button role="tab" aria-selected={tab === 'editor'} className={tab === 'editor' ? 'on' : ''} onClick={() => setTab('editor')}>{t('workspace:editor')}</button>
      <button role="tab" aria-selected={tab === 'terminal'} className={tab === 'terminal' ? 'on' : ''} onClick={() => setTab('terminal')}>{t('workspace:terminal')}</button>
    </div>}
    <div className="center-editor" style={{ display: editorHidden ? 'none' : undefined }}>{editor}</div>
    {projectId && <TerminalPanel projectId={projectId} visible={shown && (pos !== 'tab' || tab === 'terminal')} position={pos} launched={launched} onTaskAttached={onTaskAttached}
      onPosition={p => save({ ...layout, position: p })} onHide={() => onOpen(false)} onError={onError} />}
    {shown && pos !== 'tab' && <div role="separator" aria-orientation={pos === 'bottom' ? 'horizontal' : 'vertical'} aria-label={t('workspace:resizeTerminal')} tabIndex={0}
      title={t('workspace:resizeTerminalHint')} className={`terminal-handle ${pos} ${dragging ? 'dragging' : ''}`}
      style={pos === 'bottom' ? { bottom: layout.size } : { right: layout.size }}
      onPointerDown={e => {
        if (e.button !== 0) return
        e.preventDefault()
        const target = e.currentTarget, from = layout, start = pos === 'bottom' ? e.clientY : e.clientX
        const total = (pos === 'bottom' ? box.current?.clientHeight : box.current?.clientWidth) ?? 800
        target.setPointerCapture(e.pointerId); setDragging(true); document.body.classList.add(pos === 'bottom' ? 'row-resizing' : 'pane-resizing')
        let last = from
        const onMove = (ev: PointerEvent) => {
          const delta = start - (pos === 'bottom' ? ev.clientY : ev.clientX)
          last = clampTerminal({ ...from, size: Math.min(from.size + delta, total - 120) }); setLayout(last)
        }
        const onUp = () => {
          target.removeEventListener('pointermove', onMove); target.removeEventListener('pointerup', onUp); target.removeEventListener('pointercancel', onUp)
          setDragging(false); document.body.classList.remove('row-resizing', 'pane-resizing')
          if (last !== from) save(last)
        }
        target.addEventListener('pointermove', onMove); target.addEventListener('pointerup', onUp); target.addEventListener('pointercancel', onUp)
      }} />}
  </div>
}
