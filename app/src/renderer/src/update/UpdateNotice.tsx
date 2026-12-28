import { i18n, t } from '../../../shared/i18n'
import { formatNumber } from '../../../shared/i18n/format'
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
  const text = releaseNotesFor(fullText, i18n.language)
  return <dialog ref={dialog} className="modal update-dialog" aria-modal="true" aria-labelledby="release-title" {...backdrop}
    onCancel={event => { event.preventDefault(); request() }}>
    <main className="update-window">
      <DialogHead onClose={close}><h2 id="release-title">{t('update:notes', { version: notes.version })}</h2></DialogHead>
      <div className="update-release-notes">{!text.trim() ? <p>{t('update:notesHint')}</p> : html ? <p style={{ whiteSpace: 'pre-wrap' }}>{text}</p> : <Markdown skipHtml components={{ a: ({ children }) => <span>{children}</span>, img: () => null }}>{text}</Markdown>}</div>
      <button type="button" className="update-release" onClick={() => void api.openUpdateRelease().catch(e => setError(errText(e)))}>{t('update:viewNotes')}</button>
      {error && <p role="alert" className="update-error">{error}</p>}
      <div className="update-actions"><button ref={closeButton} type="button" onClick={close}>{t('common:close')}</button></div>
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
    <DialogHead onClose={() => run(api.closeUpdateWindow)} disabled={restarting}><h2 id="update-title">{ready ? (state.installerFallback ? t('update:stageFailed') : t('update:ready')) : t('update:check')}</h2></DialogHead>
    {ready ? <>
      <p className="update-versions">{t('update:version', { current: state.currentVersion, next: state.version ?? '' })}</p>
      <p>{state.installerFallback ? t('update:useInstaller') : t('update:restartHint')}</p>
      <p>{t('update:restartStops')}</p>
    </> : <>
      <p className="update-versions">{t('update:current', { version: state?.currentVersion ?? '…' })}</p>
      {state?.version && <p>{t('update:newVersion', { version: state.version })}</p>}
      <div role="status" aria-live="polite">
        {(!state || state.status === 'idle' || state.status === 'checking') && <p>{t('update:checking')}</p>}
        {state?.status === 'development' && <p>{t('update:development')}</p>}
        {state?.status === 'latest' && <p>{t('update:latest')}</p>}
        {state.status === 'staging' && <p>{t('update:staging')}</p>}
        {downloading && <div className="update-progress">
          <p>{t('update:download', { progress: state.percent === undefined ? '' : `${formatNumber(Math.floor(state.percent))}%` })}</p>
          <progress max={100} value={state.percent} aria-label={t('update:progress')} />
        </div>}
      </div>
    </>}
    {state?.version && <button type="button" className="update-release" onClick={() => run(api.openUpdateRelease)}>{t('update:changes')}</button>}
    {state?.message && <p className="update-error" role="alert">{state.message}</p>}
    {error && <p className="update-error" role="alert">{error}</p>}
    {restarting && <p role="status">{t('update:preparing')}</p>}
    <div className="update-actions">
      {ready ? <>
        <button ref={closeButton} type="button" disabled={restarting} onClick={() => run(api.deferUpdate)}>{t('update:later')}</button>
        <button type="button" className="update-primary" disabled={restarting} onClick={restart}>{state.installerFallback ? t('update:installer') : t('update:restart')}</button>
      </> : <button ref={closeButton} type="button" onClick={() => run(api.closeUpdateWindow)}>{t('common:close')}</button>}
    </div>
    </main>
  </dialog>
}
