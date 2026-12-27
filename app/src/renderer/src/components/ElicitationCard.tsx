import { t } from '../../../shared/i18n'
import { useMemo, useState } from 'react'
import type { ElicitationCard as Card, PermissionAnswer } from '../../../main/adapters/types'
import { elicitationContent, elicitationFields, type FieldValues } from '../elicitation'

/** MCP 서버의 입력 요청(공식 elicitation). 칸은 AI가 준 schema로만 만들고, 입력값은 기록하지 않는다 */
export function ElicitationCard({ card, onAnswer }: { card: Card; onAnswer: (answer: PermissionAnswer) => Promise<void> }) {
  const fields = useMemo(() => card.mode === 'form' ? elicitationFields(card) : [], [card])
  const [values, setValues] = useState<FieldValues>({})
  const [busy, setBusy] = useState(false)
  const content = card.mode === 'form' ? elicitationContent(fields, values) : null
  const submit = async (answer: PermissionAnswer) => { setBusy(true); try { await onAnswer(answer) } finally { setBusy(false) } }
  const set = (key: string, value: string | boolean | string[]) => setValues(s => ({ ...s, [key]: value }))
  const decline = <button type="button" disabled={busy} onClick={() => void submit({ decision: 'deny' })}>{t('chat:deny')}</button>
  return <form className="question-card elicitation-card" onSubmit={e => { e.preventDefault(); if (card.mode === 'url') { if (/^https?:/i.test(card.url ?? '')) window.open(card.url, '_blank'); void submit({ decision: 'allow' }) } else if (content) void submit({ decision: 'allow', content }) }}>
    <p className="elicitation-server">{card.serverName}</p>
    <p className="elicitation-message">{card.message}</p>
    {card.mode === 'url' && <p><a href={card.url} target="_blank" rel="noreferrer">{card.url}</a></p>}
    {fields.map(f => {
      const v = values[f.key] ?? f.initial
      return <fieldset key={f.key} disabled={busy}>
        <legend>{f.title}{f.required ? ' *' : ''}</legend>
        {f.description && <p>{f.description}</p>}
        {f.kind === 'text' && <input aria-label={f.title} type={f.inputType} autoComplete="off" value={typeof v === 'string' ? v : ''} onChange={e => set(f.key, e.target.value)} />}
        {f.kind === 'number' && <input aria-label={f.title} type="number" step={f.integer ? 1 : 'any'} min={f.minimum} max={f.maximum} value={typeof v === 'string' ? v : ''} onChange={e => set(f.key, e.target.value)} />}
        {f.kind === 'boolean' && <label className="question-option"><input type="checkbox" checked={v === true} onChange={e => set(f.key, e.target.checked)} /><span>{f.title}</span></label>}
        {f.kind === 'select' && <select aria-label={f.title} value={typeof v === 'string' ? v : ''} onChange={e => set(f.key, e.target.value)}>
          <option value="">-</option>{f.options!.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>}
        {f.kind === 'multi' && f.options!.map(o => <label className="question-option" key={o.value}>
          <input type="checkbox" checked={Array.isArray(v) && v.includes(o.value)} onChange={e => set(f.key, e.target.checked ? [...(Array.isArray(v) ? v : []), o.value] : (Array.isArray(v) ? v : []).filter(x => x !== o.value))} /><span>{o.label}</span>
        </label>)}
        {f.kind === 'unsupported' && <p role="alert">{t('chat:unsupportedInput')}</p>}
      </fieldset>
    })}
    <div className="dialog-actions">{decline}<button disabled={busy || card.mode === 'form' && !content}>{card.mode === 'url' ? t('chat:openAndContinue') : t('chat:send')}</button></div>
  </form>
}
