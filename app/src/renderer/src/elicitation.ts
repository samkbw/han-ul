// MCP elicitation 카드용 순수 함수: AI가 준 requestedSchema만 보고 입력 칸을 만든다(목록·이름을 한울이 정하지 않는다).
import type { ElicitationCard, ElicitationValue } from '../../main/adapters/types'

export type FieldKind = 'text' | 'number' | 'boolean' | 'select' | 'multi' | 'unsupported'
export interface ElicitationField {
  key: string; title: string; description?: string; required: boolean; kind: FieldKind
  /** text 칸의 input type(schema format에서). writeOnly(JSON Schema) 칸은 가린다 */
  inputType?: 'text' | 'email' | 'url' | 'date' | 'password'
  options?: { value: string; label: string }[]; minimum?: number; maximum?: number; integer?: boolean
  initial: string | boolean | string[]
}
export type FieldValues = Record<string, string | boolean | string[]>

const str = (v: unknown): string | undefined => typeof v === 'string' ? v : undefined
const num = (v: unknown): number | undefined => typeof v === 'number' && Number.isFinite(v) ? v : undefined
const constOptions = (list: unknown): { value: string; label: string }[] | undefined =>
  Array.isArray(list) && list.every(o => typeof o?.const === 'string') ? list.map(o => ({ value: o.const, label: str(o.title) ?? o.const })) : undefined
const enumOptions = (list: unknown, names?: unknown): { value: string; label: string }[] | undefined =>
  Array.isArray(list) && list.every(v => typeof v === 'string') ? list.map((v, i) => ({ value: v, label: Array.isArray(names) && typeof names[i] === 'string' ? names[i] : v })) : undefined

export function elicitationFields(card: ElicitationCard): ElicitationField[] {
  const schema = card.schema ?? {}
  const props = (schema.properties ?? {}) as Record<string, any>
  const required = Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === 'string') : []
  const keys = [...(card.order ?? []).filter(k => k in props), ...Object.keys(props).filter(k => !card.order?.includes(k))]
  return keys.map(key => {
    const p = props[key] && typeof props[key] === 'object' ? props[key] : {}
    const base = { key, title: str(p.title) ?? key, ...(str(p.description) ? { description: p.description } : {}), required: required.includes(key) }
    if (p.type === 'boolean') return { ...base, kind: 'boolean', initial: typeof p.default === 'boolean' ? p.default : false }
    if (p.type === 'number' || p.type === 'integer') return { ...base, kind: 'number', integer: p.type === 'integer', ...(num(p.minimum) !== undefined ? { minimum: p.minimum } : {}), ...(num(p.maximum) !== undefined ? { maximum: p.maximum } : {}), initial: num(p.default) !== undefined ? String(p.default) : '' }
    if (p.type === 'array') {
      const options = constOptions(p.items?.anyOf) ?? enumOptions(p.items?.enum)
      return options ? { ...base, kind: 'multi', options, initial: Array.isArray(p.default) ? p.default.filter((v: unknown) => typeof v === 'string') : [] } : { ...base, kind: 'unsupported', initial: '' }
    }
    if (p.type === 'string') {
      const options = constOptions(p.oneOf) ?? enumOptions(p.enum, p.enumNames)
      if (options) return { ...base, kind: 'select', options, initial: str(p.default) ?? '' }
      const inputType = p.writeOnly === true ? 'password' : p.format === 'email' ? 'email' : p.format === 'uri' ? 'url' : p.format === 'date' ? 'date' : 'text'
      return { ...base, kind: 'text', inputType, initial: str(p.default) ?? '' }
    }
    return { ...base, kind: 'unsupported', initial: '' }
  }) as ElicitationField[]
}

/** 보낼 수 있으면 공식 content, 아니면 null(필수 값 없음·숫자 아님·그릴 수 없는 칸) */
export function elicitationContent(fields: ElicitationField[], values: FieldValues): Record<string, ElicitationValue> | null {
  const content: Record<string, ElicitationValue> = {}
  for (const f of fields) {
    const v = values[f.key] ?? f.initial
    if (f.kind === 'unsupported') { if (f.required) return null; continue }
    if (f.kind === 'boolean') { content[f.key] = v === true; continue }
    if (f.kind === 'multi') { const list = Array.isArray(v) ? v : []; if (!list.length && f.required) return null; if (list.length) content[f.key] = list; continue }
    const text = typeof v === 'string' ? v : ''
    if (!text.trim()) { if (f.required) return null; continue }
    if (f.kind === 'number') {
      const n = Number(text)
      if (!Number.isFinite(n) || f.integer && !Number.isInteger(n) || f.minimum !== undefined && n < f.minimum || f.maximum !== undefined && n > f.maximum) return null
      content[f.key] = n; continue
    }
    content[f.key] = text
  }
  return content
}
