import { t } from '../../../shared/i18n'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { classifyLink, localLinkPath } from '@shared/presentation'
import type { ResolvedFile } from '@shared/ipc-types'
import { api, errText } from '../api'
import { editorPreviewFormat } from '../preview/files'
import { useMenuDismiss } from '../useMenuDismiss'

export const ConversationLinkScope = createContext<{ projectId: string; advanced: boolean } | null>(null)

const labels = {
  get preview() { return t('workspace:openInPreview') }, get editor() { return t('workspace:openInEditor') }, get app() { return t('workspace:openInDefaultApp') }, get reveal() { return t('workspace:showInFolder') },
  get explorer() { return t('workspace:openInExplorer') }, get browser() { return t('workspace:openInAppBrowser') }, get external() { return t('workspace:openInExternalBrowser') }, get copy() { return t('workspace:copyUrl') }
}
type LinkAction = keyof typeof labels
type MenuAnchor = { x: number; y: number }

export function linkActions(file: ResolvedFile | null, advanced: boolean): LinkAction[] {
  if (!file) return advanced ? ['browser', 'external', 'copy'] : ['external', 'copy']
  if (file.isDirectory) return ['explorer']
  const actions: LinkAction[] = []
  if (advanced) {
    if (file.previewFormat) actions.push('preview')
    if (!file.previewFormat || editorPreviewFormat(file.absolutePath)) actions.push('editor')
  }
  return [...actions, 'app', 'reveal']
}

export function ReplyLink({ href, children, onFile, onError }: {
  href: string; children: React.ReactNode; onFile: (file: string) => void | Promise<void>; onError: (error: unknown) => void
}) {
  const scope = useContext(ConversationLinkScope)
  const anchor = useRef<HTMLAnchorElement>(null)
  const [menu, setMenu] = useState<MenuAnchor | null>(null)
  const kind = classifyLink(href)
  const input = kind === 'local' ? localLinkPath(href) : href
  const canOpenMenu = !!scope && kind !== 'blocked'
  const resolve = useCallback(() => kind === 'local' && scope
    ? api.invoke('fs.resolve', scope.projectId, input, scope.advanced)
    : Promise.resolve(null), [input, kind, scope])

  const run = async (action: LinkAction, file: ResolvedFile | null) => {
    if (action === 'external') return api.invoke('links.openWeb', input)
    if (action === 'copy') return navigator.clipboard.writeText(input)
    if (!scope) return
    const { projectId } = scope
    if (action === 'preview' || action === 'browser') return api.invoke('links.openInWorkspace', projectId, action, input)
    if (!file) return
    return api.invoke(action === 'reveal' ? 'fs.showItem' : 'fs.openExternal', projectId, file.absolutePath, file.outside)
  }
  const open = async (action?: LinkAction, file: ResolvedFile | null = null) => {
    const started = performance.now()
    try {
      if (!action && scope?.advanced) {
        file = await resolve()
        action = linkActions(file, true)[0]
      }
      action ??= kind === 'web' ? 'external' : 'editor'
      if (action === 'editor') { await onFile(input); return }
      console.info(`[대화 링크] ${action} 시작`)
      await run(action, file)
      console.info(`[대화 링크] ${action} 완료 ${Math.round(performance.now() - started)}ms`)
    } catch (error) {
      console.error(`[대화 링크] ${action ?? '경로 확인'} 오류 ${Math.round(performance.now() - started)}ms`, errText(error))
      onError(error)
    }
  }
  const openByKeyboard = () => {
    const rect = anchor.current!.getBoundingClientRect()
    setMenu({ x: rect.left, y: rect.bottom + 4 })
  }
  const close = (restoreFocus: boolean) => {
    setMenu(null)
    if (restoreFocus) anchor.current?.focus({ preventScroll: true })
  }

  return <>
    <a ref={anchor} href={kind === 'blocked' ? undefined : href} aria-haspopup={canOpenMenu ? 'menu' : undefined}
      aria-expanded={canOpenMenu ? !!menu : undefined}
      onClick={event => { event.preventDefault(); if (kind !== 'blocked') void open() }}
      onContextMenu={canOpenMenu ? event => {
        event.preventDefault()
        if (event.clientX || event.clientY) setMenu({ x: event.clientX, y: event.clientY })
        else openByKeyboard()
      } : undefined}
      onKeyDown={canOpenMenu ? event => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
        event.preventDefault()
        openByKeyboard()
      } : undefined}>{children}</a>
    {menu && scope && <LinkMenu anchor={menu} advanced={scope.advanced} resolve={resolve} onClose={close}
      onChoose={(action, file) => { close(true); void open(action, file) }} />}
  </>
}

function LinkMenu({ anchor, advanced, resolve, onClose, onChoose }: {
  anchor: MenuAnchor; advanced: boolean; resolve: () => Promise<ResolvedFile | null>; onClose: (restoreFocus: boolean) => void
  onChoose: (action: LinkAction, file: ResolvedFile | null) => void
}) {
  const [file, setFile] = useState<ResolvedFile | null>()
  const [error, setError] = useState('')
  const popup = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let active = true
    void resolve().then(result => { if (active) setFile(result) }).catch(error => {
      console.error('[대화 링크] 열기 메뉴 경로 확인 오류', errText(error))
      if (active) setError(errText(error))
    })
    return () => { active = false }
  }, [resolve])
  useMenuDismiss(true, () => onClose(!!popup.current?.contains(document.activeElement)), '.reply-link-menu')
  useLayoutEffect(() => {
    const menu = popup.current!
    menu.style.left = `${Math.max(8, Math.min(anchor.x, window.innerWidth - menu.offsetWidth - 8))}px`
    menu.style.top = `${Math.max(8, Math.min(anchor.y, window.innerHeight - menu.offsetHeight - 8))}px`
    const first = menu.querySelector('button') ?? menu
    first.focus({ preventScroll: true })
  }, [anchor, file, error])

  return createPortal(<div ref={popup} className="reply-link-menu" role="menu" aria-label={t('workspace:openLinkWith')} tabIndex={-1} onKeyDown={event => {
    if (event.key === 'Tab') { onClose(true); return }
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
    if (!keys.includes(event.key)) return
    event.preventDefault()
    const items = Array.from(event.currentTarget.querySelectorAll('button'))
    if (!items.length) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' || (event.key === 'ArrowUp' && current <= 0) ? items.length - 1
      : event.key === 'ArrowUp' ? current - 1 : (current + 1) % items.length
    items[next]?.focus()
  }}>
    {file !== undefined ? <>
      {linkActions(file, advanced).map(action => <button type="button" role="menuitem" tabIndex={-1} key={action}
        onClick={() => onChoose(action, file)}>{labels[action]}</button>)}
      {!advanced && !file?.isDirectory && <span className="reply-link-menu-note" role="menuitem" aria-disabled="true">{t('workspace:advancedOnly')}</span>}
    </> : <span className="reply-link-menu-note" role={error ? 'alert' : 'status'}>{error || t('workspace:checkingLink')}</span>}
  </div>, document.body)
}
