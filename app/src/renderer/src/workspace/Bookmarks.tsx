import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../../shared/i18n'
import type { Bookmark, BookmarkChange } from '../../../shared/ipc-types'
import { bookmarkNameLimit } from '../../../shared/bookmark'
import { api, errText } from '../api'
import { useMenuDismiss } from '../useMenuDismiss'
import { BrowserIcon } from './browserIcons'
import './bookmarks.css'

export function useBookmarks(enabled: boolean, error: (message: string) => void) {
  const [items, setItems] = useState<Bookmark[]>([])
  useEffect(() => {
    if (!enabled) return
    let initial = true
    const off = api.onBrowser(event => {
      if (event.type === 'bookmarks') { initial = false; setItems(event.items) }
    })
    void api.invoke('browser.bookmarks').then(list => { if (initial) setItems(list) }).catch(e => error(errText(e)))
    return () => { initial = false; off() }
  }, [enabled, error])
  const change = (action: BookmarkChange) => {
    void api.invoke('browser.bookmarks', action).catch(e => error(errText(e)))
  }
  return { items, change }
}

type Anchor = { left: number; top: number }
function BrowserMenu({ anchor, close, children }: { anchor: Anchor; close(): void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useMenuDismiss(true, close, '.browser-popup')
  useLayoutEffect(() => {
    const menu = ref.current!
    menu.style.left = Math.max(0, Math.min(anchor.left, innerWidth - menu.offsetWidth)) + 'px'
    menu.style.top = Math.max(0, Math.min(anchor.top, innerHeight - menu.offsetHeight)) + 'px'
    menu.querySelector<HTMLElement>('input, button:enabled')?.focus()
  }, [anchor])
  return createPortal(<div className="tree-menu browser-popup" role="menu" ref={ref} onKeyDown={e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
      const index = buttons.indexOf(e.target as HTMLButtonElement)
      buttons[(index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
      e.preventDefault()
    }
  }}>{children}</div>, document.body)
}

const dragType = 'application/x-hanul-bookmark'
type Menu = Anchor & ({ kind: 'more' } | { kind: 'actions' | 'rename'; item: Bookmark })

export function BookmarkBar({ items, change, go, open }: ReturnType<typeof useBookmarks> & {
  go(url: string): void; open(url: string): void
}) {
  const row = useRef<HTMLDivElement>(null)
  const [count, setCount] = useState(items.length)
  const [menu, setMenu] = useState<Menu>()
  const close = () => setMenu(undefined)
  useLayoutEffect(() => {
    const el = row.current!
    const measure = () => {
      const widths = Array.from(el.children, node => node.getBoundingClientRect().width)
      let remaining = el.clientWidth
      if (widths.reduce((a, b) => a + b, 0) > remaining) remaining -= 28
      const first = widths.findIndex(width => (remaining -= width) < 0)
      setCount(first < 0 ? widths.length : first)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    for (const node of el.children) observer.observe(node)
    measure()
    return () => observer.disconnect()
  }, [items])
  const button = (item: Bookmark, index: number, popup = false) => {
    const actions = (left: number, top: number) => setMenu({ kind: 'actions', item, left, top })
    return <button type="button" className="bookmark" key={item.url} title={item.name}
      role={popup ? 'menuitem' : undefined} style={!popup && index >= count ? { visibility: 'hidden' } : undefined}
      onClick={e => { close(); (e.ctrlKey || e.metaKey ? open : go)(item.url) }}
      onAuxClick={e => { if (e.button === 1) { close(); open(item.url) } }}
      onContextMenu={e => { e.preventDefault(); actions(e.clientX, e.clientY) }}
      onKeyDown={e => {
        if (e.key === 'ContextMenu' || e.shiftKey && e.key === 'F10') {
          e.preventDefault()
          const rect = e.currentTarget.getBoundingClientRect()
          actions(rect.left, rect.bottom)
        }
      }}
      draggable onDragStart={e => e.dataTransfer.setData(dragType, item.url)}
      onDragOver={e => { if (e.dataTransfer.types.includes(dragType)) e.preventDefault() }}
      onDrop={e => {
        const url = e.dataTransfer.getData(dragType)
        if (url && url !== item.url) { e.preventDefault(); change({ action: 'move', url, target: item.url }); close() }
      }}>
      {item.icon ? <img src={item.icon} alt="" draggable={false} /> : <BrowserIcon name="globe" />}
      <span>{item.name}</span>
    </button>
  }
  return <nav className="bookmarks" aria-label={t('workspace:bookmarks')}>
    <div ref={row}>{items.map((item, index) => button(item, index))}</div>
    {count < items.length && <button className="icon-btn" title={t('workspace:bookmarkMore')} aria-label={t('workspace:bookmarkMore')}
      onClick={e => { const rect = e.currentTarget.getBoundingClientRect(); setMenu({ kind: 'more', left: rect.left, top: rect.bottom }) }}>»</button>}
    {menu && <BrowserMenu anchor={menu} close={close}>
      {menu.kind === 'more' ? items.slice(count).map((item, index) => button(item, index, true))
        : menu.kind === 'actions' ? <>
          <button role="menuitem" onClick={() => { close(); open(menu.item.url) }}>{t('workspace:bookmarkOpen')}</button>
          <button role="menuitem" onClick={() => setMenu({ ...menu, kind: 'rename' })}>{t('workspace:rename')}</button>
          <button role="menuitem" onClick={() => { close(); change({ action: 'remove', url: menu.item.url }) }}>{t('common:delete')}</button>
        </> : <form onSubmit={e => {
          e.preventDefault()
          const name = String(new FormData(e.currentTarget).get('name')).trim()
          if (name) { change({ action: 'rename', url: menu.item.url, name }); close() }
        }}>
          <input name="name" aria-label={t('workspace:rename')} defaultValue={menu.item.name} onFocus={e => e.target.select()} maxLength={bookmarkNameLimit} required />
          <button>{t('common:save')}</button><button type="button" onClick={close}>{t('common:cancel')}</button>
        </form>}
    </BrowserMenu>}
  </nav>
}
