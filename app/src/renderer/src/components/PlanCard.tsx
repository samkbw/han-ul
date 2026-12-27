import { t } from '../../../shared/i18n'
import { useState } from 'react'
import type { PermissionAnswer } from '../../../main/adapters/types'

export function PlanCard({ input, onAnswer }: { input: Record<string, unknown>; onAnswer: (answer: PermissionAnswer) => Promise<void> }) {
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (answer: PermissionAnswer) => { setBusy(true); try { await onAnswer(answer) } finally { setBusy(false) } }
  return <div className="plan-card">
    <pre>{typeof input.plan === 'string' ? input.plan : JSON.stringify(input, null, 2)}</pre>
    {typeof input.planFilePath === 'string' && <p>{input.planFilePath}</p>}
    <label>{t('chat:planFeedback')}<textarea value={feedback} disabled={busy} onChange={e => setFeedback(e.target.value)} /></label>
    <div className="dialog-actions"><button disabled={busy} onClick={() => void submit({ decision: 'deny', message: feedback || 'Keep planning' })}>{t('chat:keepPlanning')}</button><button disabled={busy} onClick={() => void submit({ decision: 'allow' })}>{t('chat:approve')}</button></div>
  </div>
}
