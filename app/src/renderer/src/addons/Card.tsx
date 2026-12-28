import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { type AddonManifest } from '@shared/addons'
import { SidebarIcon } from '../components/SidebarIcon'

const base = `
.card{box-sizing:border-box;width:100%;height:100%;display:flex;align-items:center;gap:7px;padding:0 9px;
--line:var(--border);--ac:var(--accent);border:1px solid var(--border);border-radius:var(--radius-lg);
background:var(--bg-soft);color:var(--fg);font:inherit;cursor:pointer}
.icon{font-size:20px;display:flex}.icon svg{width:20px;height:20px}
.name{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.card:hover{border-color:var(--accent);background:var(--bg-hover)}
.card:active{transform:scale(.97)}.card:focus-visible{outline:2px solid var(--accent);outline-offset:-3px}`

export function Card({ item, disabled, onClick }: { item: AddonManifest; disabled?: boolean; onClick?: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const [root, setRoot] = useState<ShadowRoot>()
  useLayoutEffect(() => {
    const el = host.current!
    setRoot(el.shadowRoot ?? el.attachShadow({ mode: 'open' }))
  }, [])
  useLayoutEffect(() => {
    if (!root) return
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(item.card?.css ?? '')
    root.adoptedStyleSheets = [sheet]
  }, [root, item])
  return <div className="addon-clip" style={{ height: item.card?.height ?? 52 }} title={item.name}><div ref={host}>{root && createPortal(<>
    <style>{base}</style><button type="button" aria-label={item.name} className="card" disabled={disabled} onClick={onClick}>
      <span className="icon">{item.icon || <SidebarIcon name="addons" />}</span><span className="name">{item.name}</span>
    </button></>, root)}</div></div>
}
