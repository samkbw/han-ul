// 일반 모드 머리줄의 글자 메뉴와 가운데 프로젝트 이름
import { t } from '../../../shared/i18n'
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import type { Project } from '@shared/ipc-types'
import { SHORTCUTS, type ShortcutId } from '@shared/shortcuts'
import type { ZoomAction } from '@shared/display'
import { api, errText } from '../api'
import { hasShortcut, runShortcut, useKeyHint, useKeyLabel, useShortcut } from '../shortcuts'
import { RecentProjects } from './RecentProjects'
import { holdTitleBar } from '../menuDismiss'
import { AboutDialog } from '../help/AboutDialog'
import { OpenSourceLicensesDialog } from '../help/OpenSourceLicensesDialog'
import { checkUpdates, openLogs, openGithub } from '../help/actions'
import { useUpdateState } from '../update/useUpdateState'
import { updateInProgress, updateMenuLabel } from '@shared/update'
import '../update/update.css'
import './menuBar.css'

const MENUS = ['file', 'view', 'terminal', 'help'] as const
type MenuName = typeof MENUS[number]
/** 동작이 없는 항목은 지금 쓸 수 없는 것으로 흐리게 보인다 */
export type FileMenuActions = Partial<Record<'newConversation' | 'newWindow' | 'openFile' | 'openFolder' | 'clone' | 'save' | 'closeFolder' | 'shortcuts' | 'settings' | 'build' | 'rebuild' | 'test' | 'runTask' | 'configureBuild', () => void>>

function Key({ id }: { id: ShortcutId }) {
  const label = useKeyLabel(id)
  return label ? <kbd>{label}</kbd> : null
}
function Item({ label, shortcut, keys, action, onRun, title, busy }: {
  /** keys: 바꿀 수 없는 고정 키(확대/축소처럼 본체가 받는 키) */
  label: string; shortcut?: ShortcutId; keys?: string; action?: () => void; onRun: (fn: () => void) => void; title?: string; busy?: boolean
}) {
  return <button type="button" role="menuitem" className="open-menu-entry" disabled={!action} title={title} onClick={() => action && onRun(action)}>
    <span>{label}{busy && <span className="spinner update-menu-progress" aria-hidden="true" />}</span>{shortcut ? <Key id={shortcut} /> : keys && <kbd>{keys}</kbd>}
  </button>
}
const separator = <div className="menu-sep" role="separator" />

export function MenuBar({ current, recent, onOpen, onRemove, actions }: {
  current: Project | null; recent: Project[] | null; onOpen: (p: Project) => void; onRemove: (p: Project) => void; actions: FileMenuActions
}) {
  const update = useUpdateState()
  const [open, setOpen] = useState<MenuName | null>(null)
  const [recentOpen, setRecentOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const [about, setAbout] = useState(false)
  const [licenses, setLicenses] = useState(false)
  const [fly, setFly] = useState(0) // 최근 프로젝트 목록을 펼칠 높이
  const bar = useRef<HTMLElement>(null)
  const recentButton = useRef<HTMLButtonElement>(null)
  const recentList = useRef<HTMLDivElement>(null)
  useEffect(() => { setRecentOpen(false) }, [open])
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(null)
    const outside = (e: PointerEvent) => { if (!bar.current?.contains(e.target as Node)) close() }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      close()
      bar.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', escape)
    window.addEventListener('blur', close)
    const release = holdTitleBar()
    return () => {
      release()
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape)
      window.removeEventListener('blur', close)
    }
  }, [open])
  const run = (fn: () => void) => { setOpen(null); fn() }
  useShortcut('openFile', () => { if (!actions.openFile) return false; run(actions.openFile) })
  useShortcut('openFolder', () => { if (!actions.openFolder) return false; run(actions.openFolder) })
  useShortcut('openRecent', target => {
    // 브라우저 탭의 주소칸 등에서는 그 페이지를 새로 고친다
    const webview = target?.closest('.browser-tab')?.querySelector<Element & { reload: () => void }>('webview')
    if (webview) webview.reload()
    else run(() => setPicking(true))
  })
  const focusFirst = () => requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>('.project-menu-list [role="menuitem"]:not(:disabled)')?.focus())
  const showRecent = (focus = false) => {
    const button = recentButton.current
    setFly(button ? button.offsetTop - (button.parentElement?.scrollTop ?? 0) : 0)
    setRecentOpen(true)
    if (focus) requestAnimationFrame(() => recentList.current?.querySelector('button')?.focus())
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const at = event.target as HTMLElement
    const top = MENUS.indexOf(at.dataset.menu as MenuName)
    const inRecent = !!recentList.current?.contains(at)
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[event.key]
    if (!step) return
    event.preventDefault()
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (step > 0 && at === recentButton.current) { showRecent(true); return }
      if (step < 0 && inRecent) { setRecentOpen(false); recentButton.current?.focus(); return }
      const from = open ? MENUS.indexOf(open) : top
      const next = MENUS[(from + step + MENUS.length) % MENUS.length]
      bar.current?.querySelector<HTMLElement>(`[data-menu="${next}"]`)?.focus()
      if (open) { setOpen(next); if (top < 0) focusFirst() }
      return
    }
    if (top >= 0) { setOpen(MENUS[top]); focusFirst(); return }
    const items = [...at.closest('.project-menu-list')!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')]
    items[(items.indexOf(at.closest('.project-row')?.querySelector<HTMLButtonElement>('.project-name') ?? at as HTMLButtonElement) + step + items.length) % items.length]?.focus()
  }

  const item = (label: string, name: keyof FileMenuActions, shortcut?: ShortcutId, title?: string) =>
    <Item label={label} shortcut={shortcut} title={title} action={actions[name]} onRun={run} />
  const command = (id: ShortcutId) => <Item label={SHORTCUTS[id].label} shortcut={id} onRun={run}
    action={hasShortcut(id) ? () => { runShortcut(id, null) } : undefined} />
  // 확대/축소: 본체가 모든 창에 적용·저장한다(Ctrl +/-/0과 같음)
  const zoom = (action: ZoomAction) => void api.invoke('settings.zoom', action).catch(e => console.error(`[메뉴] 확대/축소 오류: ${errText(e)}`))
  const contents: Record<MenuName, () => ReactNode> = {
    file: () => <>
      {item(t('main:newChat'), 'newConversation', 'newConversation')}
      {item(t('main:newWindow'), 'newWindow', 'newWindow')}
      {separator}
      {item(t('menu:openFile'), 'openFile', 'openFile', t('menu:openFileHint'))}
      {item(t('menu:openFolder'), 'openFolder', 'openFolder')}
      <button type="button" role="menuitem" ref={recentButton} className="open-menu-entry" aria-haspopup="menu" aria-expanded={recentOpen}
        onMouseEnter={() => showRecent()} onClick={event => showRecent(!event.detail)}>
        <span>{t('main:recentProjects')}</span><Key id="openRecent" /><span className="project-menu-more" aria-hidden="true">▸</span>
      </button>
      {item(t('menu:cloneRepository'), 'clone')}
      {separator}
      {item(t('common:save'), 'save', 'save')}
      {separator}
      {item(t('menu:closeFolder'), 'closeFolder')}
      {item(t('menu:shortcuts'), 'shortcuts')}
      {item(t('menu:settings'), 'settings')}
    </>,
    view: () => <>
      {command('findFile')}
      {separator}
      {command('sidebar')}{command('terminal')}{command('split')}
      {separator}
      {command('nextTab')}{command('reopenTab')}
      {separator}
      <Item label={t('menu:zoomIn')} keys="Ctrl+=" action={() => zoom('in')} onRun={run} />
      <Item label={t('menu:zoomOut')} keys="Ctrl+-" action={() => zoom('out')} onRun={run} />
      <Item label={t('menu:resetZoom')} keys="Ctrl+0" action={() => zoom('reset')} onRun={run} />
    </>,
    terminal: () => <>
      {command('terminal')}
      {separator}
      {item(t('main:build'), 'build', 'build')}
      {item(t('menu:rebuild'), 'rebuild')}
      {item(t('menu:runTest'), 'test')}
      {item(t('menu:runTask'), 'runTask')}
      {separator}
      {item(t('menu:configureBuild'), 'configureBuild')}
    </>,
    help: () => <>
      <Item label={t('menu:github')} action={() => void openGithub('home')} onRun={run} />
      <Item label={t('menu:reportIssue')} action={() => void openGithub('issue')} onRun={run} />
      <Item label={t('menu:openLogs')} action={() => void openLogs()} onRun={run} />
      {separator}
      <Item label={updateMenuLabel(update)} busy={updateInProgress(update)} action={update?.settings?.mode === 'none' ? undefined : () => void checkUpdates()} onRun={run} />
      <Item label={t('menu:licenses')} action={() => setLicenses(true)} onRun={run} />
      <Item label={t('menu:about')} action={() => setAbout(true)} onRun={run} />
    </>
  }
  return <><nav className="menu-bar" ref={bar} role="menubar" aria-label={t('menu:menu')} onKeyDown={onKeyDown}>
    {MENUS.map(name => <span key={name} className="project-menu">
      <button type="button" role="menuitem" className="menu-bar-btn" data-menu={name} aria-haspopup="menu" aria-expanded={open === name}
        onMouseEnter={() => { if (open) setOpen(name) }}
        onClick={event => {
          setOpen(open === name ? null : name)
          if (open !== name && !event.detail) focusFirst()
        }}>{t(`menu:${name}`)}{name === 'help' && update?.status === 'ready' && update.settings?.mode !== 'none' && <span className="update-menu-dot" aria-label={t('menu:updateReady')} />}{name === 'help' && updateInProgress(update) && <span className="spinner update-menu-progress" role="img" aria-label={updateMenuLabel(update)} title={updateMenuLabel(update)} />}</button>
      {open === name && <div role="menu" aria-label={t(`menu:${name}`)} className="tree-menu project-menu-list"
        onMouseOver={event => {
          const button = (event.target as Element).closest('button')
          if (button && button !== recentButton.current) setRecentOpen(false)
        }}>{contents[name]()}</div>}
      {open === name && name === 'file' && recentOpen && <div ref={recentList} role="menu" aria-label={t('main:recentProjects')} className="tree-menu project-menu-list project-recent-list" style={{ marginTop: fly }}>
        {recent === null && <div className="skeleton-lines"><span /><span /></div>}
        {recent?.length === 0 && <div className="tree-info">{t('menu:noRecent')}</div>}
        {recent?.map(p => <div key={p.id} className={`project-row ${p.missing ? 'muted' : ''} ${p.id === current?.id ? 'active' : ''}`}>
          <button type="button" role="menuitem" className="open-menu-entry project-name" title={p.path} onClick={() => run(() => onOpen(p))}>
            <span>{p.name}{p.missing && t('menu:missingSuffix')}<small>{p.path}</small></span>
          </button>
          <button type="button" className="icon" title={t('menu:removeRecentHint')} aria-label={t('menu:removeRecent', { name: p.name })}
            onClick={e => {
              e.stopPropagation()
              const row = e.currentTarget.parentElement!
              const adjacent = row.nextElementSibling ?? row.previousElementSibling
              const next = adjacent?.querySelector<HTMLButtonElement>('.project-name')
              if (next) next.focus()
              else {
                setRecentOpen(false)
                recentButton.current?.parentElement?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"] ~ [role="menuitem"]:not(:disabled)')?.focus()
              }
              onRemove(p)
            }}>✕</button>
        </div>)}
      </div>}
    </span>)}
    {picking && <RecentProjects recent={recent} onOpen={onOpen} onClose={() => setPicking(false)} />}
  </nav>
    {licenses && <OpenSourceLicensesDialog onClose={() => setLicenses(false)} />}
    {about && <AboutDialog onClose={() => setAbout(false)} />}
  </>
}

/** 머리줄 가운데 프로젝트 이름. 누르면 파일 찾기(프로젝트가 없으면 최근 프로젝트) */
export function ProjectTitle({ project }: { project: Project | null }) {
  const findHint = useKeyHint('findFile')
  const usable = project && !project.missing
  return <button type="button" className="project-title" title={project ? `${project.path}${usable ? `\n${t('main:findFile')}${findHint}` : ''}` : t('main:recentProjects')}
    onClick={() => runShortcut(usable ? 'findFile' : 'openRecent', null)}>
    <span className="project-menu-name">{project?.name ?? t('menu:openProject')}</span>
  </button>
}
