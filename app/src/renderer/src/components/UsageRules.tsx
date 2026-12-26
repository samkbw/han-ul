// 설정 > 규칙: 사용량 규칙(리드에게 팀·단독 모두 전달). 파일은 메인이 관리한다.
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
      setNote('저장했습니다.')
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
  const editor = <textarea className="rules-direct-editor" aria-label="사용량 규칙 본문" value={body} onChange={e => edit(e.target.value)} disabled={!!busy} />
  return <div className="rules-pair">
    <h4>사용량</h4>
    <p className="muted">전역 규칙 안의 "# 사용량" 묶음입니다. 저장하면 겹치는 다른 규칙(전역·프로젝트·팀)도 함께 고칩니다.</p>
    {busy && !file && <p className="muted">읽는 중…</p>}
    {file && <form className="rules-details" onSubmit={e => { e.preventDefault(); void inspect(body) }}>
      {entries.length > 0 ? <>
        <ol className="usage-rule-list">{entries.map(({ index, prefix, text }, ordinal) => <li key={index}>
          <textarea rows={2} aria-label={`사용량 규칙 ${ordinal + 1}`} value={text} disabled={!!busy}
            onChange={e => editRule(index, prefix, e.target.value)} />
        </li>)}</ol>
        <details><summary>규칙 파일 직접 편집</summary><p className="worker-rules-path mono small-text">{file}</p>{editor}</details>
      </> : <><p className="worker-rules-path mono small-text">{file}</p>{editor}</>}
      <div className="card-row">
        <label>검토할 AI <select value={provider} disabled={!!busy} onChange={e => { setReview(null); setProvider(e.target.value as Provider) }}>
          <option value="codex">Codex</option><option value="claude">Claude</option>
        </select></label>
        <button type="submit" className="primary" disabled={!!busy || !dirty}>변경 내용 검토</button>
        {unsaved && !review && <span role="status" className="rules-unsaved">저장하지 않은 변경 있음</span>}
        <button type="button" disabled={!!busy} onClick={() => void inspect(null)}>기본값 복원 검토</button>
      </div>
      <p className="muted">전역·팀 규칙{projectId ? '과 현재 프로젝트 규칙' : ''}을 비교합니다. 같은 내용의 검토 결과는 다시 사용합니다.</p>
      {busy === 'review' && <p role="status">규칙을 비교하는 중…</p>}
      {review && <section className="rules-details" aria-label="사용량 규칙 검토 결과">
        <h5>{review.defaults ? '기본값 복원 검토 결과' : '변경 내용 검토 결과'}</h5>
        {([['duplicates', '중복'], ['conflicts', '충돌']] as const).map(([key, label]) =>
          <div key={key}><strong>{label} {review.result[key].length}건</strong>
            {!!review.result[key].length && <ul>{review.result[key].map((finding, i) => <li key={i}>
              <p>{finding.rule}</p><p className="muted">{finding.source} · {finding.existing}</p><p>{finding.reason}</p>
            </li>)}</ul>}
          </div>
        )}
        {review.result.edits.length > 0 && <div><strong>함께 고칠 다른 규칙 {review.result.edits.length}건</strong>
          <ul className="usage-rule-edits">{review.result.edits.map((edit, i) => <li key={i}>
            <p className="muted">{edit.source}</p><p><del>{edit.existing}</del></p><p>{edit.replacement ? <ins>{edit.replacement}</ins> : <em>이 줄을 뺍니다</em>}</p><p className="muted">{edit.reason}</p>
          </li>)}</ul></div>}
        <details open={review.defaults}><summary>저장할 내용</summary><pre className="rules-file-preview">{review.result.body || '규칙 없음'}</pre></details>
        {review.defaults && <button type="button" disabled={!!busy} onClick={() => edit(review.result.body)}>기본 규칙 수정</button>}
        {review.result.unresolved.length > 0 && <p role="alert">고칠 방법이 없는 충돌 {review.result.unresolved.length}건이 있습니다. 사용량 규칙을 고친 뒤 다시 검토해 주세요.</p>}
        <div className="card-row">
          {review.result.unresolved.length === 0 && <button type="button" className="primary" disabled={!!busy || !canApply} onClick={() => void apply()}>
            {review.defaults ? '기본값으로 되돌리기' : '검토한 변경 저장'}{review.result.edits.length ? ` (다른 규칙 ${review.result.edits.length}건 함께 고침)` : ''}
          </button>}
          {unsaved && <span role="status" className="rules-unsaved">저장하지 않은 변경 있음</span>}
          <button type="button" disabled={!!busy} onClick={() => setReview(null)}>취소</button>
        </div>
      </section>}
    </form>}
    {note && <p role="status" className="note-text">{note}</p>}{error && <p role="alert" className="error-text">{error}</p>}
  </div>
}
