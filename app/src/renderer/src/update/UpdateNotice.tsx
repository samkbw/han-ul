import { useLayoutEffect, useRef, useState } from 'react'
import { api, errText } from '../api'
import { useBackdropDismiss } from '../useBackdropDismiss'
import { DialogHead } from '../components/DialogHead'
import { releaseNotesFor, type UpdateState } from '@shared/update'
import { useUpdateState } from './useUpdateState'
import Markdown from 'react-markdown'
import './update.css'

export function UpdateWindow() {
  const state = useUpdateState(true)
  useLayoutEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const dialog = document.querySelector<HTMLDialogElement>('dialog.update-dialog:modal')
      if (!dialog || !(event.target instanceof Node) || !dialog.contains(event.target)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      dialog.requestClose()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [])
  return state?.releaseNotes ? <ReleaseNotesDialog state={state} /> : state?.popup ? <UpdateDialog state={state} /> : null
}

function ReleaseNotesDialog({ state }: { state: UpdateState }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [error, setError] = useState('')
  const close = () => void api.closeUpdateWindow().catch(e => setError(errText(e)))
  const { request, backdrop } = useBackdropDismiss(close, { confirmTyped: false })
  useLayoutEffect(() => {
    const box = dialog.current
    box?.showModal()
    closeButton.current?.focus()
    return () => box?.close()
  }, [])
  const notes = state.releaseNotes!
  const html = /<\/?(?:p|div|ul|ol|li|h[1-6]|br|a|strong|em|pre|code)\b/i.test(notes.notes)
  const fullText = html ? new DOMParser().parseFromString(notes.notes.replace(/<\/(?:p|div|li|h[1-6]|pre)>|<br\s*\/?>/gi, '$&\n'), 'text/html').body.textContent ?? '' : notes.notes
  const text = releaseNotesFor(fullText, navigator.language)
  return <dialog ref={dialog} className="modal update-dialog" aria-modal="true" aria-labelledby="release-title" {...backdrop}
    onCancel={event => { event.preventDefault(); request() }}>
    <main className="update-window">
      <DialogHead onClose={close}><h2 id="release-title">한울 {notes.version}의 새로운 기능</h2></DialogHead>
      <div className="update-release-notes">{!text.trim() ? <p>GitHub 릴리스 노트에서 변경 내용을 확인해 주세요.</p> : html ? <p style={{ whiteSpace: 'pre-wrap' }}>{text}</p> : <Markdown skipHtml components={{ a: ({ children }) => <span>{children}</span>, img: () => null }}>{text}</Markdown>}</div>
      <button type="button" className="update-release" onClick={() => void api.openUpdateRelease().catch(e => setError(errText(e)))}>GitHub 릴리스 노트 보기</button>
      {error && <p role="alert" className="update-error">{error}</p>}
      <div className="update-actions"><button ref={closeButton} type="button" onClick={close}>닫기</button></div>
    </main>
  </dialog>
}

function UpdateDialog({ state }: { state: UpdateState }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [error, setError] = useState('')
  const [restartRequested, setRestartRequested] = useState(false)
  const restarting = restartRequested || state.preparing === true
  const ready = state?.status === 'ready'
  const downloading = state?.status === 'downloading'
  const run = (action: () => Promise<void>) => {
    setError('')
    void action().catch(e => setError(errText(e)))
  }
  const restart = () => {
    setError('')
    setRestartRequested(true)
    void api.restartForUpdate().catch(e => {
      setError(errText(e))
    }).finally(() => setRestartRequested(false))
  }
  const { request, backdrop } = useBackdropDismiss(() => run(api.closeUpdateWindow), { confirmTyped: false, disabled: restarting })
  useLayoutEffect(() => {
    const box = dialog.current
    box?.showModal()
    closeButton.current?.focus()
    return () => box?.close()
  }, [])

  return <dialog ref={dialog} className="modal update-dialog" aria-modal="true" aria-labelledby="update-title" {...backdrop}
    onCancel={event => { event.preventDefault(); request() }}>
    <main className="update-window">
    <DialogHead onClose={() => run(api.closeUpdateWindow)} disabled={restarting}><h2 id="update-title">{ready ? (state.installerFallback ? '한울 미리 설치 실패' : '한울 업데이트 준비 완료') : '한울 업데이트 확인'}</h2></DialogHead>
    {ready ? <>
      <p className="update-versions">버전 {state.currentVersion} → {state.version}</p>
      <p>{state.installerFallback ? '설치 파일로 업데이트할 수 있습니다.' : '한울을 다시 시작하면 새 버전이 설치됩니다.'}</p>
    </> : <>
      <p className="update-versions">현재 버전 {state?.currentVersion ?? '…'}</p>
      {state?.version && <p>새 버전 {state.version}</p>}
      <div role="status" aria-live="polite">
        {(!state || state.status === 'idle' || state.status === 'checking') && <p>업데이트 확인 중…</p>}
        {state?.status === 'development' && <p>개발 버전에서는 업데이트를 사용할 수 없습니다.</p>}
        {state?.status === 'latest' && <p>최신 버전을 사용 중입니다</p>}
        {state.status === 'staging' && <p>미리 설치 중…</p>}
        {downloading && <div className="update-progress">
          <p>새 버전 다운로드 중… {state.percent === undefined ? '' : `${Math.floor(state.percent)}%`}</p>
          <progress max={100} value={state.percent} aria-label="다운로드 진행률" />
        </div>}
      </div>
    </>}
    {state?.version && <button type="button" className="update-release" onClick={() => run(api.openUpdateRelease)}>변경 내용 보기</button>}
    {state?.message && <p className="update-error" role="alert">{state.message}</p>}
    {error && <p className="update-error" role="alert">{error}</p>}
    {restarting && <p role="status">업데이트 준비 중…</p>}
    <div className="update-actions">
      {ready ? <>
        <button ref={closeButton} type="button" disabled={restarting} onClick={() => run(api.deferUpdate)}>나중에</button>
        <button type="button" className="update-primary" disabled={restarting} onClick={restart}>{state.installerFallback ? '설치 파일로 업데이트' : '지금 다시 시작'}</button>
      </> : <button ref={closeButton} type="button" onClick={() => run(api.closeUpdateWindow)}>닫기</button>}
    </div>
    </main>
  </dialog>
}
