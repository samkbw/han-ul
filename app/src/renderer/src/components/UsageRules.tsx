// 설정 > 규칙: 사용량 규칙(리드에게 팀·단독 모두 전달). 파일은 메인이 관리한다.
import { t } from '../../../shared/i18n'
import { useEffect, useLayoutEffect, useState } from 'react'
import { api, errText } from '../api'
import type { IpcChannels, Provider } from '@shared/ipc-types'

type Rules = ReturnType<IpcChannels['rules.getUsage']>
type Review = ReturnType<IpcChannels['rules.reviewUsage']>
const ruleLine = /^(\s*(?:\d+[.)]|[-*])\s+)(.*)$/

export function usageRulesChanged(loaded: string | null, body: string): boolean {
  return loaded !== null && body !== loaded
}

export function UsageRules({ projectId, leadProvider, onApplied, onDirtyChange }: { projectId: string | null; leadProvider?: Provider; onApplied?: () => void; onDirtyChange: (dirty: boolean) => void }) {
  const [file, setFile] = useState('')
  const [body, setBody] = useState('')
  const [loaded, setLoaded] = useState<string | null>(null)
  const [provider, setProvider] = useState<Provider>(leadProvider ?? 'codex')
  const [busy, setBusy] = useState<'load' | 'review' | 'save' | null>('load')
  const [review, setReview] = useState<{ result: Review; defaults: boolean } | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const dirty = usageRulesChanged(loaded, body)
  const defaultsChanged = !!review?.defaults && (usageRulesChanged(loaded, review.result.body) || review.result.edits.length > 0)
  const unsaved = dirty || defaultsChanged
  const canApply = review !== null && review.result.unresolved.length === 0 && (review.defaults ? defaultsChanged : dirty)
  useLayoutEffect(() => {
    onDirtyChange(unsaved)
    return () => onDirtyChange(false)
  }, [unsaved, onDirtyChange])
  const load = (rules: Rules) => { setFile(rules.file); setBody(rules.body); setLoaded(rules.body) }
  useEffect(() => {
    void api.invoke('rules.getUsage').then(load).catch(e => setError(errText(e))).finally(() => setBusy(null))
  }, [])
  const inspect = async (draft: string | null) => {
    if (busy || (draft !== null && !dirty)) return
    setBusy('review'); setError(''); setNote(''); setReview(null)
    try { setReview({ result: await api.invoke('rules.reviewUsage', projectId, provider, draft), defaults: draft === null }) }
    catch (e) { setError(errText(e)) }
    finally { setBusy(null) }
  }
  const apply = async () => {
    if (busy || !review || !canApply) return
    setBusy('save'); setError('')
    try {
      load(await api.invoke('rules.applyUsage', review.result.id))
      onApplied?.()
      setNote(t('rules:saved'))
    } catch (e) { setError(errText(e)) }
    finally { setReview(null); setBusy(null) }
  }
  const lines = body.split(/(\r?\n)/)
  const entries = lines.flatMap((line, index) => {
    const match = index % 2 === 0 && ruleLine.exec(line)
    return match ? [{ index, prefix: match[1], text: match[2] }] : []
  })
  const edit = (text: string) => { setReview(null); setNote(''); setBody(text) }
  const editRule = (index: number, prefix: string, text: string) => {
    lines[index] = prefix + text.replace(/\r?\n/g, ' ')
    edit(lines.join(''))
  }
  const editor = <textarea className="rules-direct-editor" aria-label={t('rules:usageBody')} value={body} onChange={e => edit(e.target.value)} disabled={!!busy} />
  return <div className="rules-pair">
    <h4>{t('rules:usage')}</h4>
    <p className="muted">{t('rules:usageHint')}</p>
    {busy && !file && <p className="muted">{t('rules:reading')}</p>}
    {file && <form className="rules-details" onSubmit={e => { e.preventDefault(); void inspect(body) }}>
      {entries.length > 0 ? <>
        <ol className="usage-rule-list">{entries.map(({ index, prefix, text }, ordinal) => <li key={index}>
          <textarea rows={2} aria-label={t('rules:usageRule', { number: ordinal + 1 })} value={text} disabled={!!busy}
            onChange={e => editRule(index, prefix, e.target.value)} />
        </li>)}</ol>
        <details><summary>{t('rules:editFile')}</summary><p className="worker-rules-path mono small-text">{file}</p>{editor}</details>
      </> : <><p className="worker-rules-path mono small-text">{file}</p>{editor}</>}
      <div className="card-row">
        <label>{t('rules:reviewProvider')} <select value={provider} disabled={!!busy} onChange={e => { setReview(null); setProvider(e.target.value as Provider) }}>
          <option value="codex">Codex</option><option value="claude">Claude</option>
        </select></label>
        <button type="submit" className="primary" disabled={!!busy || !dirty}>{t('rules:reviewChanges')}</button>
        {unsaved && !review && <span role="status" className="rules-unsaved">{t('rules:unsaved')}</span>}
        <button type="button" disabled={!!busy} onClick={() => void inspect(null)}>{t('rules:reviewDefaults')}</button>
      </div>
      <p className="muted">{projectId ? t('rules:compareProjectHint') : t('rules:compareHint')}</p>
      {busy === 'review' && <p role="status">{t('rules:comparing')}</p>}
      {review && <section className="rules-details" aria-label={t('rules:usageResults')}>
        <h5>{review.defaults ? t('rules:defaultResults') : t('rules:changeResults')}</h5>
        {(['duplicates', 'conflicts'] as const).map(key =>
          <div key={key}><strong>{t(`rules:${key}`, { count: review.result[key].length })}</strong>
            {!!review.result[key].length && <ul>{review.result[key].map((finding, i) => <li key={i}>
              <p>{finding.rule}</p><p className="muted">{finding.source} · {finding.existing}</p><p>{finding.reason}</p>
            </li>)}</ul>}
          </div>
        )}
        {review.result.edits.length > 0 && <div><strong>{t('rules:otherEdits', { count: review.result.edits.length })}</strong>
          <ul className="usage-rule-edits">{review.result.edits.map((edit, i) => <li key={i}>
            <p className="muted">{edit.source}</p><p><del>{edit.existing}</del></p><p>{edit.replacement ? <ins>{edit.replacement}</ins> : <em>{t('rules:removeLine')}</em>}</p><p className="muted">{edit.reason}</p>
          </li>)}</ul></div>}
        <details open={review.defaults}><summary>{t('rules:contentToSave')}</summary><pre className="rules-file-preview">{review.result.body || t('rules:noRules')}</pre></details>
        {review.defaults && <button type="button" disabled={!!busy} onClick={() => edit(review.result.body)}>{t('rules:editDefaults')}</button>}
        {review.result.unresolved.length > 0 && <p role="alert">{t('rules:unresolved', { count: review.result.unresolved.length })}</p>}
        <div className="card-row">
          {review.result.unresolved.length === 0 && <button type="button" className="primary" disabled={!!busy || !canApply} onClick={() => void apply()}>
            {review.defaults ? t('rules:restoreDefaults') : t('rules:saveReviewed')}{review.result.edits.length ? t('rules:editsSuffix', { count: review.result.edits.length }) : ''}
          </button>}
          {unsaved && <span role="status" className="rules-unsaved">{t('rules:unsaved')}</span>}
          <button type="button" disabled={!!busy} onClick={() => setReview(null)}>{t('common:cancel')}</button>
        </div>
      </section>}
    </form>}
    {note && <p role="status" className="note-text">{note}</p>}{error && <p role="alert" className="error-text">{error}</p>}
  </div>
}
