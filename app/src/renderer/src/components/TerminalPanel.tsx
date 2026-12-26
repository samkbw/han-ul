// 터미널 패널(일반 모드): 프로젝트 폴더의 셸을 여러 개(탭) 연다. 머리줄 메뉴로 아래쪽·오른쪽·편집기 탭으로 옮긴다.
import { useKeyHint } from '../shortcuts'
import { useEffect, useRef, useState } from 'react'
import type { ProjectTaskTerminal, TerminalPosition } from '@shared/ipc-types'
import { api, errText } from '../api'
import { forgetTerminal, watchTerminals } from '../terminalBus'
import { useMenuDismiss } from '../useMenuDismiss'
import { XtermView } from './XtermView'

type Tab = { id: string; title: string; task?: true; exit?: number; stopped?: true; stopping?: boolean }
const POSITION_LABEL: Record<TerminalPosition, string> = { bottom: '아래쪽', right: '오른쪽', tab: '편집기 탭' }

function tabStatus(tab: Tab): string {
  if (!tab.task) return tab.exit === undefined ? '' : ' (끝남)'
  if (tab.stopped) return ' (중지됨)'
  if (tab.exit === undefined) return ' (실행 중)'
  return tab.exit === 0 ? ' (성공)' : ' (실패)'
}

export function TerminalPanel({ projectId, visible, position, onPosition, onHide, onError, launched, onTaskAttached }: {
  projectId: string; visible: boolean; position: TerminalPosition; launched?: ProjectTaskTerminal
  onTaskAttached?: (terminal: ProjectTaskTerminal) => void
  onPosition: (p: TerminalPosition) => void; onHide: () => void; onError: (message: string) => void
}) {
  const [tabs, setTabs] = useState<Tab[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const count = useRef(0)
  const hint = useKeyHint('terminal')
  const opening = useRef(new Set<string>())
  const mountedProject = useRef<string | null>(projectId)
  useEffect(() => {
    mountedProject.current = projectId
    return () => { mountedProject.current = null }
  }, [projectId])
  useMenuDismiss(menu, () => setMenu(false), '.terminal-menu')
  const add = async () => {
    if (opening.current.has(projectId)) return
    opening.current.add(projectId)
    const started = performance.now()
    try {
      watchTerminals()
      const { terminalId } = await api.invoke('terminal.open', projectId)
      if (mountedProject.current !== projectId) {
        await api.invoke('terminal.close', terminalId).finally(() => forgetTerminal(terminalId))
        return
      }
      const title = `터미널 ${++count.current}`
      setTabs(list => [...list, { id: terminalId, title }])
      setActive(terminalId)
      console.info(`[터미널] 열기 ${title} ${Math.round(performance.now() - started)}ms`)
    } catch (e) { console.error('[터미널] 열기 오류', e); onError(`터미널을 열지 못했습니다: ${errText(e)}`) }
    finally { opening.current.delete(projectId) }
  }
  const close = (id: string) => {
    void api.invoke('terminal.close', id).catch(e => console.error('[터미널] 닫기 오류', e)).finally(() => forgetTerminal(id))
    setTabs(list => {
      const next = list.filter(t => t.id !== id)
      setActive(a => a === id ? next[next.length - 1]?.id ?? null : a)
      if (!next.length) onHide()
      return next
    })
  }
  // 패널을 처음 보일 때 터미널이 없으면 하나 연다
  useEffect(() => { if (visible && !tabs.length && !launched) void add() }, [visible])
  // 프로젝트를 바꾸면 그 폴더의 터미널로 새로 시작한다(이전 프로젝트 터미널은 닫는다)
  const project = useRef(projectId)
  useEffect(() => {
    if (project.current === projectId) return
    project.current = projectId
    setTabs(list => { list.forEach(t => { void api.invoke('terminal.close', t.id).catch(() => undefined).finally(() => forgetTerminal(t.id)) }); return [] })
    setActive(null)
    if (visible && !launched) void add()
  }, [projectId])
  useEffect(() => {
    if (!launched || launched.projectId !== projectId) return
    const { terminalId: id, title } = launched
    setTabs(list => list.some(t => t.id === id) ? list : [...list, { id, title, task: true }])
    setActive(id)
    onTaskAttached?.(launched)
  }, [launched, projectId])
  // 화면이 닫히면(모드 바꾸기 등) 터미널 프로세스도 끝낸다
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  useEffect(() => () => { tabsRef.current.forEach(t => { void api.invoke('terminal.close', t.id).catch(() => undefined); forgetTerminal(t.id) }) }, [])

  const activeTask = tabs.find(t => t.id === active && t.task && t.exit === undefined)
  const stopTask = (id: string) => {
    setTabs(list => list.map(t => t.id === id ? { ...t, stopping: true } : t))
    void api.invoke('projectTasks.stop', id).catch(error => {
      setTabs(list => list.map(t => t.id === id ? { ...t, stopping: false } : t))
      onError(errText(error))
    })
  }

  return <section className={`terminal-panel pos-${position}`} style={{ display: visible ? undefined : 'none' }} aria-label="터미널">
    <div className="terminal-head">
      <div className="terminal-tabs" role="tablist">
        {tabs.map(t => <span key={t.id} role="tab" aria-selected={t.id === active} className={`terminal-tab ${t.id === active ? 'on' : ''}`} onClick={() => setActive(t.id)}>
          <span>{t.title}{tabStatus(t)}</span>
          <button className="icon" aria-label={`${t.title} 닫기`} title="닫기" onClick={e => { e.stopPropagation(); close(t.id) }}>✕</button>
        </span>)}
        <button className="icon terminal-add" aria-label="새 터미널" title="새 터미널" onClick={() => void add()}>＋</button>
      </div>
      <div className="terminal-menu">
        {activeTask && <button className="ghost small" disabled={activeTask.stopping} onClick={() => stopTask(activeTask.id)}>작업 중지</button>}
        <button className="ghost small" aria-haspopup="menu" aria-expanded={menu} title="터미널 위치" onClick={() => setMenu(m => !m)}>위치: {POSITION_LABEL[position]} ▾</button>
        {menu && <div className="menu terminal-position-menu" role="menu">
          {(Object.keys(POSITION_LABEL) as TerminalPosition[]).map(p => <button key={p} role="menuitemradio" aria-checked={p === position} className={p === position ? 'on' : ''}
            onClick={() => { setMenu(false); onPosition(p) }}>{POSITION_LABEL[p]}{p === position ? ' ✓' : ''}</button>)}
        </div>}
        <button className="icon" aria-label="터미널 숨기기" title={`숨기기${hint}`} onClick={onHide}>－</button>
      </div>
    </div>
    <div className="terminal-body">
      {tabs.map(t => <XtermView key={t.id} terminalId={t.id} visible={visible && t.id === active} focusKey={position}
        onExit={(exit, stopped) => setTabs(list => list.map(x => x.id === t.id ? { ...x, exit, stopped } : x))} />)}
      {!tabs.length && <div className="muted terminal-empty">터미널을 여는 중…</div>}
    </div>
  </section>
}
