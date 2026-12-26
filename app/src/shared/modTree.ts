export interface ModNode { type: string; props: Record<string, any>; children: ModTree[]; press?: { plugin: string; handle: number } }
export type ModTree = string | ModNode | null
export function modTree(value: unknown, warn: (name: string) => void, depth = 0, budget = { nodes: 4000, chars: 262144 }): ModTree {
  if (value === null) return null
  if (typeof value === 'string' || typeof value === 'number') { const text = String(value); budget.chars -= text.length; return budget.chars >= 0 ? text : null }
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 40 || --budget.nodes < 0) { warn('tree'); return null }
  const node = value as Record<string, any>, props = node.props ?? {}
  if (!props || typeof props !== 'object' || Array.isArray(props) || !['Box', 'div', 'Text', 'span', 'b', 'fragment', 'Link', 'Code', 'Button', 'Input', 'Select', 'Markdown', 'Svg', 'engine', 'Client'].includes(node.type)) { warn('tree type'); return null }
  const children = Array.isArray(node.children) ? node.children.map((v: unknown) => modTree(v, warn, depth + 1, budget)).filter((v: ModTree) => v !== null) : []
  const press = node.press && typeof node.press.plugin === 'string' && Number.isSafeInteger(node.press.handle) && node.press.handle >= 0 ? node.press : undefined
  if (['Button', 'Input', 'Select'].includes(node.type) && !press) { warn('tree action'); return null }
  if (node.type === 'Select' && (!Array.isArray(props.options) || !props.options.every((o: any) => o && typeof o.value === 'string' && (o.label === undefined || typeof o.label === 'string')))) { warn('Select'); return null }
  if (['Code', 'Markdown', 'Svg'].includes(node.type) && typeof props[node.type === 'Markdown' ? 'text' : 'source'] !== 'string') { warn(node.type); return null }
  for (const key of ['key', 'label', 'placeholder', 'value', 'submitLabel', 'href', 'language', 'alt']) if (props[key] !== undefined && typeof props[key] !== 'string') { warn(`tree ${key}`); return null }
  return { type: node.type, props, children, ...(press ? { press: { plugin: press.plugin, handle: press.handle } } : {}) }
}
