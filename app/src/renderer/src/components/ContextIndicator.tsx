import { t } from '../../../shared/i18n'
import { formatNumber } from '../../../shared/i18n/format'
import { contextLabel } from '@shared/presentation'
import { useRef, useState } from 'react'
import { useMenuDismiss } from '../useMenuDismiss'
import { DialogHead } from './DialogHead'
import { createPortal } from 'react-dom'
import type { ContextUsage, Provider } from '@shared/ipc-types'

export function ContextIndicator({ provider, context }: { provider: Provider; context: ContextUsage }) {
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const [position, setPosition] = useState({ right: 8, bottom: 8 })
  const place = () => {
    const bounds = anchor.current!.getBoundingClientRect()
    // 대화 칸 안에 들어오게 둔다(왼쪽 편집기·브라우저 칸에 가려지지 않게)
    const chat = anchor.current!.closest('.chat')?.getBoundingClientRect()
    const width = Math.min(300, (chat ? chat.width : window.innerWidth) - 16)
    const right = chat ? Math.min(window.innerWidth - bounds.right, window.innerWidth - chat.left - width - 8) : window.innerWidth - bounds.right
    setPosition({ right: Math.max(8, right), bottom: window.innerHeight - bounds.top + 4 })
  }
  // 바깥을 누르거나 Esc를 누르면 닫는다(다른 팝업과 같게)
  useMenuDismiss(open, () => setOpen(false), '.context-usage-pop, .context-usage-toggle')
  const { label, title } = contextLabel(provider, context)
  const detail = provider === 'claude' ? context.breakdown : undefined
  if (!detail) return <span ref={anchor}>
    <span className="muted small-text" title={title} tabIndex={provider === 'codex' ? 0 : undefined} onMouseEnter={() => { place(); setHovered(true) }} onMouseLeave={() => setHovered(false)} onFocus={() => { place(); setHovered(true) }} onBlur={() => setHovered(false)}>{label}</span>
    {provider === 'codex' && hovered && createPortal(<span role="tooltip" style={{ position: 'fixed', ...position, zIndex: 1000, whiteSpace: 'nowrap', padding: 8, background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8 }}>{title}</span>, document.body)}
  </span>
  return <span ref={anchor}>
    <button type="button" className="muted small-text context-usage-toggle" title={title} aria-expanded={open} onClick={() => { place(); setOpen(!open) }}>{label}</button>
    {open && createPortal(<div role="dialog" className="context-usage-pop" aria-label={t('chat:contextUsage')} style={{ position: 'fixed', ...position, zIndex: 1000, width: 300, maxWidth: (anchor.current?.closest('.chat')?.getBoundingClientRect().width ?? window.innerWidth) - 16, maxHeight: 360, overflow: 'auto', padding: 12, background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 4px 16px #0002' }}>
      <DialogHead onClose={() => setOpen(false)}><strong>{t('chat:contextUsage')}</strong></DialogHead>
      <div>{t('chat:contextTokens', { used: formatNumber(detail.totalTokens), max: formatNumber(detail.maxTokens), percent: detail.percentage })}</div>
      {detail.categories.map((category, index) => <div key={index} style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}><span>{category.name}</span><span>{formatNumber(category.tokens)}</span></div>)}
      <button type="button" onClick={() => setOpen(false)}>{t('common:close')}</button>
    </div>, document.body)}
  </span>
}
