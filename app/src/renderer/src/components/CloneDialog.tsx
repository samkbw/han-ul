// Git 리포지토리 복제: 주소·받을 폴더 → 진행 줄 → 끝나면 프로젝트로 연다
import { useEffect, useReducer, useRef, useState } from 'react'
import type { Project } from '@shared/ipc-types'
import { api, errText } from '../api'
import { CLONE_IDLE, cloneReducer, looksLikeGitUrl } from '../uiLogic'
import { useBackdropDismiss } from '../useBackdropDismiss'
import { DialogHead } from './DialogHead'

const GIT_DOWNLOAD = 'https://git-scm.com/download/win'

export function CloneDialog({ onClose, onCloned }: { onClose: () => void; onCloned: (p: Project) => void }) {
  const [available, setAvailable] = useState<boolean | null>(null)
  const [url, setUrl] = useState('')
  const [parent, setParent] = useState('')
  const [error, setError] = useState('')
  const [state, dispatch] = useReducer(cloneReducer, CLONE_IDLE)
  const log = useRef<HTMLPreElement>(null)
  useEffect(() => { void api.invoke('git.available').then(setAvailable).catch(e => { setError(errText(e)); setAvailable(false) }) }, [])
  useEffect(() => api.onGitClone(e => dispatch({ t: 'event', e })), [])
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }) }, [state.lines])
  useEffect(() => {
    if (state.status === 'done' && state.project) { console.info('[복제] 완료', state.project.path); onCloned(state.project) }
    if (state.status === 'error') console.error('[복제] 실패', state.error)
  }, [state.status])
  const running = state.status === 'running'
  const dismiss = useBackdropDismiss(onClose, { disabled: running })
  const start = async () => {
    setError('')
    try {
      console.info('[복제] 시작')
      dispatch({ t: 'start', cloneId: await api.invoke('git.clone', url.trim(), parent) })
    } catch (e) { setError(errText(e)) }
  }
  const cancel = () => { if (state.cloneId) void api.invoke('git.cancelClone', state.cloneId).catch(e => setError(errText(e))); dispatch({ t: 'cancel' }) }
  return <div className="modal-backdrop" {...dismiss.backdrop}>
    <div className="modal clone-modal" role="dialog" aria-modal="true" aria-labelledby="clone-title">
      <DialogHead onClose={onClose} disabled={running}><h3 id="clone-title">Git 리포지토리 복제</h3></DialogHead>
      {available === null && <div className="skeleton-lines"><span /><span /></div>}
      {available === false && <div className="callout">
        <p>이 PC에 Git이 설치되어 있지 않아 복제할 수 없습니다.</p>
        <p>Git을 내려받아 설치한 뒤 한울을 다시 열어 주세요. 설치할 때 선택 사항은 기본값 그대로 두면 됩니다.</p>
        <button className="primary" onClick={() => void api.invoke('links.openWeb', GIT_DOWNLOAD).catch(e => setError(errText(e)))}>Git 내려받기 페이지 열기</button>
      </div>}
      {available && <>
        <label className="field"><span>리포지토리 주소</span>
          <input autoFocus value={url} disabled={running} onChange={e => setUrl(e.target.value)} placeholder="https://github.com/이름/저장소.git" /></label>
        <label className="field"><span>받을 폴더</span>
          <span className="field-row"><input readOnly value={parent} placeholder="폴더를 골라 주세요." className="mono" />
            <button disabled={running} onClick={() => void api.invoke('git.pickParent').then(p => { if (p) setParent(p) }).catch(e => setError(errText(e)))}>고르기…</button></span></label>
        <p className="muted small-text">PC에 있는 Git과 기존 로그인을 그대로 씁니다. 한울은 비밀번호를 받거나 저장하지 않습니다.</p>
        {state.status !== 'idle' && <pre ref={log} className="clone-log" aria-live="polite">{state.lines.join('\n') || '시작하는 중…'}</pre>}
        {state.status === 'error' && <p role="alert" className="error-text">{state.error}</p>}
        {state.status === 'cancelled' && <p className="muted">복제를 취소했습니다.</p>}
      </>}
      {error && <p role="alert" className="error-text">{error}</p>}
      <div className="dialog-actions">
        {running ? <button onClick={cancel}>복제 취소</button> : <button onClick={onClose}>닫기</button>}
        {available && <button className="primary" disabled={running || !looksLikeGitUrl(url) || !parent} onClick={() => void start()}>{running ? <><span className="spinner" /> 복제 중…</> : '복제'}</button>}
      </div>
    </div>
  </div>
}
