import { t } from '../../../shared/i18n'
import type { CSSProperties, ReactNode } from 'react'
import type { ModNode, ModTree } from '../../../shared/modTree'
import type { ModAction } from '../../../shared/claudePlugins'
import { classifyLink } from '../../../shared/presentation'
import { api } from '../api'
import { MarkdownReply } from './MarkdownReply'
const palette: Record<string, string> = { cyan: 'var(--accent)', blue: 'var(--accent)', green: 'var(--ok)', red: 'var(--error)', yellow: 'var(--hwangto)', gray: 'var(--muted)', grey: 'var(--muted)', white: 'var(--fg)', black: 'var(--fg)' }
const color = (v: unknown) => typeof v === 'string' && /^(#[0-9a-f]{3,8}|[a-z]+|rgba?\([\d.,% ]+\))$/i.test(v) ? palette[v] ?? v : undefined
function style(n: ModNode): CSSProperties {
  const p = n.props, box = n.type === 'Box' || n.type === 'div'
  const s: CSSProperties = { color: color(p.color), backgroundColor: color(p.backgroundColor), opacity: p.dimColor === true ? .65 : undefined, fontWeight: p.bold === true || n.type === 'b' ? 700 : undefined, fontStyle: p.italic === true ? 'italic' : undefined, whiteSpace: 'pre-wrap', textDecoration: [p.underline ? 'underline' : '', p.strikethrough ? 'line-through' : ''].filter(Boolean).join(' ') || undefined }
  if (box) {
    s.display = p.display === 'none' ? 'none' : 'flex'; s.flexDirection = ['row', 'column', 'row-reverse', 'column-reverse'].includes(p.flexDirection) ? p.flexDirection : 'row'; s.flexWrap = ['wrap', 'nowrap', 'wrap-reverse'].includes(p.flexWrap) ? p.flexWrap : String(s.flexDirection).startsWith('row') ? 'wrap' : undefined // 공식 확장과 같게: flexWrap 값을 따르고, 없으면 row만 wrap
    if (['flex-start', 'flex-end', 'center', 'stretch', 'baseline'].includes(p.alignItems)) s.alignItems = p.alignItems
    if (['flex-start', 'flex-end', 'center', 'space-between', 'space-around', 'space-evenly'].includes(p.justifyContent)) s.justifyContent = p.justifyContent
    for (const key of ['flexGrow', 'flexShrink'] as const) if (typeof p[key] === 'number') s[key] = p[key]
    for (const key of ['width', 'minWidth', 'height', 'minHeight', 'gap', 'rowGap', 'columnGap', 'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'padding', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight'] as const) {
      const v = p[key]; if (typeof v === 'number' && Number.isFinite(v)) s[key] = `${v}${/height|top|bottom|row/i.test(key) ? 'lh' : 'ch'}`
      else if (typeof v === 'string' && /^\d+(?:\.\d+)?%$/.test(v)) s[key] = v
    }
    if (typeof p.borderStyle === 'string') { s.border = `1px solid ${color(p.borderColor) ?? 'var(--border)'}`; if (p.borderStyle === 'round') s.borderRadius = 6 }
    if (p.overflow === 'hidden') s.overflow = 'hidden'
  }
  return s
}
export function ClaudeModTree({ tree, action, component, instanceId }: { tree: ModTree; action: (r: ModAction) => void; component: string; instanceId: string }): ReactNode {
  if (tree === null || typeof tree === 'string') return tree
  const p = tree.props, children = tree.children.map((node, i) => <ClaudeModTree key={i} tree={node} action={action} component={component} instanceId={instanceId} />)
  const press = tree.press ? { ...tree.press, ...(typeof p.key === 'string' ? { key: p.key } : {}) } : undefined
  switch (tree.type) {
    case 'Box': case 'div': return <div style={style(tree)}>{children}</div>
    case 'Text': case 'span': case 'b': return <span style={style(tree)}>{children}</span>
    case 'fragment': return <>{children}</>
    case 'Link': return typeof p.href === 'string' && classifyLink(p.href) === 'web' ? <a href={p.href} onClick={e => { e.preventDefault(); void api.invoke('links.openWeb', p.href).catch(e => console.warn(e)) }}>{children.length ? children : p.label ?? p.href}</a> : <span>{children}</span>
    case 'Code': return <pre><code>{p.source}</code></pre>
    case 'Button': return <button data-mod-plugin={press?.plugin} data-mod-key={p.key} type="button" onClick={() => press && action({ action: 'press', ...press })}>{p.label ?? children}</button>
    case 'Input': return <form onSubmit={e => { e.preventDefault(); const input = e.currentTarget.elements.namedItem('value') as HTMLInputElement; if (press) action({ action: 'input', ...press, kind: 'submit', value: input.value, component, instanceId }) }}><label>{p.label}<input key={p.value} name="value" data-mod-plugin={press?.plugin} data-mod-key={p.key} defaultValue={p.value ?? ''} placeholder={p.placeholder} aria-label={p.label ?? p.placeholder ?? t('settings:pluginInput')} maxLength={16384} onChange={e => press && action({ action: 'input', ...press, kind: 'change', value: e.target.value, component, instanceId })} /></label>{p.submitLabel && <button>{p.submitLabel}</button>}</form>
    case 'Select': return <label>{p.label}<select data-mod-plugin={press?.plugin} data-mod-key={p.key} aria-label={p.label ?? t('settings:pluginSelect')} value={p.value ?? p.options[0]?.value ?? ''} onChange={e => press && action({ action: 'select', ...press, value: e.target.value, component, instanceId })}>{p.options.map((o: { value: string; label?: string }) => <option key={o.value} value={o.value}>{o.label ?? o.value}</option>)}</select></label>
    case 'Markdown': return <MarkdownReply text={p.text} onFile={() => undefined} onError={e => console.warn(e)} />
    case 'Svg': return <img alt={p.alt ?? ''} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(p.source)}`} />
    default: return null
  }
}
