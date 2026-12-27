// Git 리포지토리 복제: 주소·받을 폴더 → 진행 줄 → 끝나면 프로젝트로 연다
import { t } from '../../../shared/i18n'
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
      <DialogHead onClose={onClose} disabled={running}><h3 id="clone-title">{t('workspace:cloneTitle')}</h3></DialogHead>
      {available === null && <div className="skeleton-lines"><span /><span /></div>}
      {available === false && <div className="callout">
        <p>{t('workspace:gitMissing')}</p>
        <p>{t('workspace:gitInstallHint')}</p>
        <button className="primary" onClick={() => void api.invoke('links.openWeb', GIT_DOWNLOAD).catch(e => setError(errText(e)))}>{t('workspace:openGitDownload')}</button>
      </div>}
      {available && <>
        <label className="field"><span>{t('workspace:repositoryUrl')}</span>
          <input autoFocus value={url} disabled={running} onChange={e => setUrl(e.target.value)} placeholder={t('workspace:repositoryUrlExample')} /></label>
        <label className="field"><span>{t('workspace:cloneFolder')}</span>
          <span className="field-row"><input readOnly value={parent} placeholder={t('workspace:chooseFolder')} className="mono" />
            <button disabled={running} onClick={() => void api.invoke('git.pickParent').then(p => { if (p) setParent(p) }).catch(e => setError(errText(e)))}>{t('workspace:choose')}</button></span></label>
        <p className="muted small-text">{t('workspace:gitCredentialsHint')}</p>
        {state.status !== 'idle' && <pre ref={log} className="clone-log" aria-live="polite">{state.lines.join('\n') || t('workspace:starting')}</pre>}
        {state.status === 'error' && <p role="alert" className="error-text">{state.error}</p>}
        {state.status === 'cancelled' && <p className="muted">{t('workspace:cloneCancelled')}</p>}
      </>}
      {error && <p role="alert" className="error-text">{error}</p>}
      <div className="dialog-actions">
        {running ? <button onClick={cancel}>{t('workspace:cancelClone')}</button> : <button onClick={onClose}>{t('common:close')}</button>}
        {available && <button className="primary" disabled={running || !looksLikeGitUrl(url) || !parent} onClick={() => void start()}>{running ? <><span className="spinner" /> {t('workspace:cloning')}</> : t('workspace:clone')}</button>}
      </div>
    </div>
  </div>
}
