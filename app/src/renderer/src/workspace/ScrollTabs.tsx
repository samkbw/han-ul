import { t } from '../../../shared/i18n'
import { useEffect, useRef, useState, type HTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { useMenuDismiss } from '../useMenuDismiss'

export type ScrollTabItem = { id: string; label: string; select: () => void }

/** 좁으면 가로로 스크롤되는 책갈피 줄. 다 안 보일 때만 끝에 전체 목록(»)이 나온다. */
export function ScrollTabs({ items, active, children, ...list }: { items: ScrollTabItem[]; active?: string } & HTMLAttributes<HTMLDivElement>) {
  const box = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  const [menu, setMenu] = useState<{ top: number; left: number } | null>(null)
  useMenuDismiss(!!menu, () => setMenu(null), '.scroll-tabs-menu, .scroll-tabs-more')
  const measure = () => { const el = box.current; if (el) setOverflow(el.scrollWidth > el.clientWidth + 1) }
  // 탭 이름·개수는 크기 알림 없이 바뀌므로 그릴 때마다 다시 잰다
  useEffect(measure)
  useEffect(() => {
    const observer = new ResizeObserver(measure)
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, overflow])
  return <div className="scroll-tabs">
    <div {...list} ref={box} role="tablist" onWheel={e => { if (!e.deltaX && !e.shiftKey) e.currentTarget.scrollLeft += e.deltaY }}>{children}</div>
    {overflow && <button type="button" className="icon-btn scroll-tabs-more" aria-label={t('workspace:tabList')} title={t('workspace:tabList')} aria-haspopup="menu" aria-expanded={!!menu}
      onClick={e => {
        const rect = e.currentTarget.getBoundingClientRect()
        setMenu(menu ? null : { top: rect.bottom + 5, left: Math.max(8, rect.right - 270) })
      }}>»</button>}
    {overflow && menu && createPortal(<div role="menu" aria-label={t('workspace:tabList')} className="tree-menu workspace-menu scroll-tabs-menu" style={menu}>
      {items.map(item => <button key={item.id} role="menuitemradio" aria-checked={item.id === active} title={item.label}
        onClick={() => { setMenu(null); item.select() }}>{item.id === active ? '✓ ' : ''}{item.label}</button>)}
    </div>, document.body)}
  </div>
}
