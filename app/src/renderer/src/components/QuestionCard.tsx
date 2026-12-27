import { t } from '../../../shared/i18n'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import type { ClaudeQuestion, InputQuestion, PermissionAnswer } from '../../../main/adapters/types'

export function QuestionHistory({ question, pending }: { question: ClaudeQuestion; pending: boolean }) {
  const missingAnswer = pending ? t('chat:awaitingAnswer') : t('chat:endedUnanswered')
  return <div className="chat-activity question-history">
    {question.questions.map((q, index) => <div key={index}>
      <strong>{q.question}</strong>
      <div>{question.cancelled ? t('chat:answerCancelled') : question.answers?.[q.question] ?? missingAnswer}</div>
    </div>)}
  </div>
}

export function questionKey(key: string, selected: boolean, ready: boolean, editing: boolean, composing: boolean) {
  if (composing) return
  if (key === 'Escape') return 'cancel'
  if (editing) return key === 'Enter' ? 'next' : undefined
  if (key === '1' && ready) return 'submit'
  if (key === 'Enter') return selected ? ready ? 'submit' : 'next' : 'select'
  if (key === ' ') return 'toggle'
  if (key === 'ArrowUp' || key === 'ArrowDown') return 'focus'
  if (key === 'ArrowLeft' || key === 'ArrowRight') return 'tab'
}

interface QuestionProps {
  questions: InputQuestion[]
  onAnswer: (answer: PermissionAnswer) => Promise<void>
}

function initialChoice(q: InputQuestion, answer: string | undefined) {
  const options = q.options ?? []
  const selected: number[] = []
  let other = typeof answer === 'string' ? answer : ''
  while (other) {
    const row = options.findIndex(option => other === option.label || q.multiSelect && other.startsWith(option.label + ', '))
    if (row < 0) {
      selected.push(options.length)
      break
    }
    selected.push(row)
    other = other.slice(options[row].label.length + 2)
  }
  return { selected, other }
}

export function restoreQuestionFocus(card: HTMLElement, owned: boolean, input: HTMLTextAreaElement | null) {
  const doc = card.ownerDocument
  if (!owned || !input || (doc.activeElement !== doc.body && !card.contains(doc.activeElement))) return
  if (doc.querySelector('.claude-question[data-folded="false"]')) return
  const permission = doc.querySelector<HTMLElement>('.permission-modal')
  const target = permission ? permission.querySelector<HTMLElement>('button:enabled, input:enabled, textarea:enabled') : input
  target?.focus({ preventScroll: true })
}

export function ClaudeQuestionCard({ questions, onAnswer, visible, error, initialAnswers, composer }: QuestionProps & {
  visible: boolean; error: string; initialAnswers?: Record<string, string>
  composer?: RefObject<HTMLTextAreaElement | null>
}) {
  const [initial] = useState(() => questions.map(q => initialChoice(q, initialAnswers?.[q.question])))
  const [tab, setTab] = useState(0)
  const [folded, setFolded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState(() => initial.map(choice => choice.selected))
  const [other, setOther] = useState(() => initial.map(choice => choice.other))
  const [focused, setFocused] = useState(selected[0]?.[0] ?? 0)
  const [hovered, setHovered] = useState<number>()
  const optionsRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const ownsFocus = useRef(false)
  const otherRef = useRef<HTMLInputElement>(null)
  const question = questions[tab]
  const options = question?.options ?? []
  const choices = selected[tab] ?? []
  const preview = options[hovered ?? focused]?.preview
  const answers = questions.map((q, index) => selected[index].map(row => q.options?.[row]?.label ?? other[index]).filter(value => value.trim()))
  const ready = answers.length > 0 && answers.every(value => value.length > 0)

  // 접기와 제거 모두 DOM 변경이 끝나 입력창이 다시 보일 때 초점을 돌려준다.
  useEffect(() => {
    const card = cardRef.current
    if (folded || !card) return
    return () => restoreQuestionFocus(card, ownsFocus.current, composer?.current ?? null)
  }, [folded, composer])

  useLayoutEffect(() => {
    if (!visible || folded) return
    setHovered(undefined)
    const rows = optionsRef.current?.querySelectorAll<HTMLElement>('.question-choice')
    rows?.[choices[0] ?? 0]?.focus()
  }, [tab, folded, visible])

  const send = async (cancel: boolean) => {
    // 전송 중 버튼과 입력칸이 비활성화돼도 카드가 초점을 유지한다.
    if (ownsFocus.current) cardRef.current?.focus({ preventScroll: true })
    setBusy(true)
    try {
      await onAnswer(cancel ? { decision: 'deny', message: 'User cancelled the question' } : {
        decision: 'allow', answers: Object.fromEntries(questions.map((q, i) => [q.question, answers[i]]))
      })
    } finally { setBusy(false) }
  }
  const advance = () => {
    if (tab < questions.length - 1) setTab(tab + 1)
  }
  const choose = (row: number, toggle: boolean) => {
    const picked = choices.includes(row)
    const next = picked && (toggle || question.multiSelect) ? choices.filter(value => value !== row)
      : question.multiSelect ? [...choices, row] : [row]
    setSelected(selected.map((value, i) => i === tab ? next : value))
    if (row === options.length && next.includes(row)) {
      if (picked) otherRef.current?.focus()
    } else if (!question.multiSelect && next.length) advance()
  }
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    const rows = Array.from(optionsRef.current?.querySelectorAll<HTMLElement>('.question-choice') ?? [])
    const row = rows.indexOf(target)
    const editing = target === otherRef.current
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const action = questionKey(event.key, choices.includes(row), ready, editing, event.nativeEvent.isComposing || event.keyCode === 229)
    if (!action || busy || folded && action !== 'cancel') return
    if (row < 0 && !editing && ['select', 'toggle', 'next'].includes(action)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat && action !== 'focus' && action !== 'tab') return
    const direction = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1
    if (action === 'cancel') void send(true)
    else if (action === 'submit') void send(false)
    else if (action === 'focus') rows[(row + direction + rows.length) % rows.length]?.focus()
    else if (action === 'tab') setTab(Math.max(0, Math.min(questions.length - 1, tab + direction)))
    else if (action === 'next') {
      if (answers[tab].length) advance()
    } else choose(row, action === 'toggle')
  }

  return <div ref={cardRef} tabIndex={-1} className="claude-question" role="dialog" aria-label={t('chat:claudeQuestion')}
    data-folded={folded} onKeyDown={keyDown} onFocusCapture={() => { ownsFocus.current = true }}
    onBlurCapture={event => { ownsFocus.current = event.currentTarget.contains(event.relatedTarget) }}>
    <div className="question-header">
      <div role="tablist" aria-label={t('chat:questions')}>
        {questions.map((q, index) => <button key={index} type="button" role="tab" aria-selected={index === tab}
          disabled={busy} onClick={() => { setTab(index); setFolded(false) }}>
          {answers[index].length > 0 && <span aria-label={t('chat:answered')}>✓ </span>}{q.header || q.question}
        </button>)}
      </div>
      <button type="button" className="icon-btn" aria-expanded={!folded} disabled={busy}
        aria-label={folded ? t('chat:expandQuestion') : t('chat:collapseQuestion')} onClick={() => setFolded(!folded)}>{folded ? '⌃' : '⌄'}</button>
      <button type="button" className="icon-btn" disabled={busy} aria-label={t('common:cancel')} title={t('common:cancel')} onClick={() => void send(true)}>×</button>
    </div>
    {!folded && <>
      <div className="question-content" key={tab} role="tabpanel">
        {question ? <>
          <strong>{question.question}</strong>
          <div ref={optionsRef} role={question.multiSelect ? 'group' : 'radiogroup'} aria-label={question.question}>
            {[...options, { label: t('chat:otherAnswer') }].map((option, row) => <div key={row} className="question-choice"
              role={question.multiSelect ? 'checkbox' : 'radio'} aria-checked={choices.includes(row)} aria-disabled={busy}
              tabIndex={busy ? -1 : 0} onClick={() => { if (!busy) choose(row, false) }}
              onFocus={() => { setFocused(row); setHovered(undefined) }} onMouseEnter={() => setHovered(row)}
              onMouseLeave={() => setHovered(undefined)}>
              <span className="question-mark" aria-hidden="true">{choices.includes(row) ? question.multiSelect ? '✓' : '●' : ''}</span>
              <div>{option.label}{option.description && <small>{option.description}</small>}
                {row === options.length && choices.includes(row) && <input ref={otherRef} autoFocus disabled={busy}
                  aria-label={t('chat:otherAnswer')} autoComplete="off" value={other[tab]} onClick={event => event.stopPropagation()}
                  onChange={event => setOther(other.map((value, i) => i === tab ? event.target.value : value))} />}
              </div>
            </div>)}
          </div>
          {typeof preview === 'string' && preview.trim() && <pre className="question-preview">{preview}</pre>}
        </> : <p>{t('chat:noQuestions')}</p>}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="question-actions">
        {tab < questions.length - 1
          ? <button type="button" disabled={busy || !answers[tab].length} onClick={advance}>{t('chat:next')}</button>
          : <button type="button" className="primary" disabled={busy || !ready} onClick={() => void send(false)}>{t('chat:sendAnswer')}</button>}
      </div>
    </>}
  </div>
}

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
        {(provider === 'claude' || q.isOther || !q.options?.length) && <label className="question-other">{t('chat:otherAnswer')}
          <input type={q.isSecret ? 'password' : 'text'} autoComplete="off" value={other[key] ?? ''} onChange={e => { setOther(s => ({ ...s, [key]: e.target.value })); if (!q.multiSelect) setSelected(s => ({ ...s, [key]: [] })) }} />
        </label>}
      </fieldset>
    })}
    <div className="dialog-actions"><button type="button" disabled={busy} onClick={() => void submit({ decision: 'deny', message: 'User cancelled the question' })}>{t('common:cancel')}</button><button disabled={busy || !questions.length || questions.some(q => !values(q).length)}>{t('chat:sendAnswer')}</button></div>
  </form>
}
