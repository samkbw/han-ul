// 가운데 위에 뜨는 고르기 창(파일 찾기·최근 프로젝트)
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import './quickOpen.css'

export type PickItem = { key: string; title: string; detail: string }

export function QuickPick({ label, placeholder, query, onQuery, items, status, onChoose, onClose }: {
  label: string; placeholder: string; query: string; onQuery: (query: string) => void
  items: PickItem[]; status?: ReactNode; onChoose: (key: string) => void; onClose: () => void
}) {
  const [index, setIndex] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const [previous] = useState(() => document.activeElement as HTMLElement | null)
  useEffect(() => () => { if (document.activeElement === document.body) previous?.focus() }, [previous])
  useEffect(() => { setIndex(0) }, [query])
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [index])
  const choose = (item?: PickItem) => { if (item) { onClose(); onChoose(item.key) } }
  return createPortal(<div className="quick-open-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="quick-open" role="dialog" aria-modal="true" aria-label={label}>
      <input autoFocus aria-label={placeholder} placeholder={placeholder} value={query} onChange={event => onQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); return }
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') { event.preventDefault(); choose(items[index]) }
          else if (items.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            setIndex((index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length)
          }
        }} />
      <div className="quick-open-list" role="listbox" aria-label={label} ref={list}>
        {items.map((item, i) => <button key={item.key} type="button" role="option" tabIndex={-1} aria-selected={i === index} title={item.detail}
          onClick={() => choose(item)}><span>{item.title}</span><span>{item.detail}</span></button>)}
      </div>
      {!items.length && status && <p role="status">{status}</p>}
    </div>
  </div>, document.body)
}
