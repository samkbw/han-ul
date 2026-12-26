import { useState } from 'react'
import type { InputQuestion, PermissionAnswer } from '../../../main/adapters/types'

export function QuestionCard({ questions, provider, onAnswer }: { questions: InputQuestion[]; provider: 'claude' | 'codex'; onAnswer: (answer: PermissionAnswer) => Promise<void> }) {
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [other, setOther] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const keyOf = (q: InputQuestion) => provider === 'codex' ? q.id! : q.question
  const values = (q: InputQuestion) => [...(selected[keyOf(q)] ?? []), ...(other[keyOf(q)]?.trim() ? [other[keyOf(q)]] : [])]
  const submit = async (answer: PermissionAnswer) => { setBusy(true); try { await onAnswer(answer) } finally { setBusy(false) } }
  return <form className="question-card" onSubmit={e => { e.preventDefault(); void submit({ decision: 'allow', answers: Object.fromEntries(questions.map(q => [keyOf(q), values(q)])) }) }}>
    {questions.map(q => {
      const key = keyOf(q)
      return <fieldset key={key} disabled={busy}>
        <legend>{q.header}</legend><p>{q.question}</p>
        {q.options?.map(option => <label className="question-option" key={option.label}>
          <input type={q.multiSelect ? 'checkbox' : 'radio'} name={key} checked={(selected[key] ?? []).includes(option.label)} onChange={e => {
            setSelected(s => ({ ...s, [key]: q.multiSelect ? e.target.checked ? [...(s[key] ?? []), option.label] : (s[key] ?? []).filter(v => v !== option.label) : [option.label] }))
            if (!q.multiSelect) setOther(s => ({ ...s, [key]: '' }))
          }} /><span>{option.label}{option.description && <small>{option.description}</small>}</span>
        </label>)}
        {(provider === 'claude' || q.isOther || !q.options?.length) && <label className="question-other">기타 답변
          <input type={q.isSecret ? 'password' : 'text'} autoComplete="off" value={other[key] ?? ''} onChange={e => { setOther(s => ({ ...s, [key]: e.target.value })); if (!q.multiSelect) setSelected(s => ({ ...s, [key]: [] })) }} />
        </label>}
      </fieldset>
    })}
    <div className="dialog-actions"><button type="button" disabled={busy} onClick={() => void submit({ decision: 'deny', message: 'User cancelled the question' })}>취소</button><button disabled={busy || !questions.length || questions.some(q => !values(q).length)}>답변 보내기</button></div>
  </form>
}
