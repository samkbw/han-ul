import { t } from '../../../shared/i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, errText } from '../api'
import { confirmDialog } from '../confirm'
import type { IpcChannels } from '@shared/ipc-types'
import { RuleChat } from './RuleChat'

type Rules = ReturnType<IpcChannels['rules.getWorker']>
type LoadedRules = Omit<Rules, 'file'>

const editorText = (body: string) => body.replace(/\r\n?/g, '\n')

export function workerRulesChanged(loaded: LoadedRules | null, margin: string, stop: string, warn: string, freeFirst: boolean, unlimitedFirst: boolean, body: string): boolean {
  return loaded !== null && (margin === '' || Number(margin) !== loaded.leadMarginPercent ||
    stop === '' || Number(stop) !== loaded.teammateStopPercent ||
    warn === '' || Number(warn) !== loaded.weeklyWarnPercent || freeFirst !== loaded.freeAccountsFirst || unlimitedFirst !== loaded.unlimitedAccountsFirst || body !== editorText(loaded.body))
}

export function WorkerRules({ refreshVersion, onDirtyChange }: { refreshVersion: number; onDirtyChange: (dirty: boolean) => void }) {
  const [file, setFile] = useState('')
  const [margin, setMargin] = useState('')
  const [stop, setStop] = useState('')
  const [warn, setWarn] = useState('')
  const [freeFirst, setFreeFirst] = useState(false)
  const [unlimitedFirst, setUnlimitedFirst] = useState(false)
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [chatOpen, setChatOpen] = useState(false)

  const [loaded, setLoaded] = useState<LoadedRules | null>(null)
  const readVersion = useRef<number | null>(null)
  const dirty = workerRulesChanged(loaded, margin, stop, warn, freeFirst, unlimitedFirst, body)
  useLayoutEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])
  const load = (rules: Rules) => {
    setLoaded({ leadMarginPercent: rules.leadMarginPercent, teammateStopPercent: rules.teammateStopPercent, weeklyWarnPercent: rules.weeklyWarnPercent, freeAccountsFirst: rules.freeAccountsFirst, unlimitedAccountsFirst: rules.unlimitedAccountsFirst, body: rules.body })
    setFile(rules.file)
    setMargin(String(rules.leadMarginPercent))
    setStop(String(rules.teammateStopPercent))
    setWarn(String(rules.weeklyWarnPercent))
    setFreeFirst(rules.freeAccountsFirst)
    setUnlimitedFirst(rules.unlimitedAccountsFirst)
    setBody(editorText(rules.body))
  }
  useEffect(() => {
    if (busy || dirty || chatOpen || readVersion.current === refreshVersion) return
    readVersion.current = refreshVersion
    setBusy(true); setError('')
    void api.invoke('rules.getWorker').then(load).catch(e => setError(errText(e))).finally(() => setBusy(false))
  }, [busy, dirty, chatOpen, refreshVersion])

  const work = async (operation: () => Promise<Rules>) => {
    setBusy(true); setError(''); setNote('')
    try { load(await operation()); setNote(t('rules:saved')) }
    catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }

  const applyDraft = async (proposed: LoadedRules, current: LoadedRules) => {
    const ok = await confirmDialog({
      title: t('rules:applyTeammate'),
      message: dirty ? t('rules:discardForDraft') : t('rules:saveDraft'),
      confirmLabel: t('common:save'), danger: dirty
    })
    if (!ok) return false
    const saved = await api.invoke('rules.saveWorker', proposed, current)
    setError('')
    load(await api.invoke('rules.getWorker').catch(cause => { setError(errText(cause)); return saved }))
    setNote(t('rules:saved'))
    return true
  }

  return <div className="rules-pair">
    <h4>{t('rules:teammateRules')}</h4>
    <p className="muted rule-scope">{t('rules:teamScope')}</p>
    {!file && !error && <p className="muted">{t('rules:reading')}</p>}
    {file && <form className="rules-details worker-rules-form" onSubmit={e => {
      e.preventDefault()
      if (busy || !dirty || !loaded) return
      const nextBody = body === editorText(loaded.body) ? loaded.body : body
      void work(() => api.invoke('rules.saveWorker', { leadMarginPercent: Number(margin), teammateStopPercent: Number(stop), weeklyWarnPercent: Number(warn), freeAccountsFirst: freeFirst, unlimitedAccountsFirst: unlimitedFirst, body: nextBody }, loaded))
    }}>
      <p className="worker-rules-path mono small-text">{file}</p>
      <label>{t('rules:leadMargin')} <input type="number" min="0" max="100" step="any" required
        value={margin} onChange={e => { setMargin(e.target.value); setNote('') }} disabled={busy} /></label>
      <label>{t('rules:stopThreshold')} <input type="number" min="0" max="100" step="any" required
        value={stop} onChange={e => { setStop(e.target.value); setNote('') }} disabled={busy} /></label>
      <label>{t('rules:weeklyThreshold')} <input type="number" min="0" max="100" step="any" required
        value={warn} onChange={e => { setWarn(e.target.value); setNote('') }} disabled={busy} /></label>
      <label className="switch"><input type="checkbox" role="switch" checked={freeFirst} onChange={e => { setFreeFirst(e.target.checked); setNote('') }} disabled={busy} /><span className="switch-track" />{t('rules:freeFirstHint')}</label>
      <label className="switch"><input type="checkbox" role="switch" checked={unlimitedFirst} onChange={e => { setUnlimitedFirst(e.target.checked); setNote('') }} disabled={busy} /><span className="switch-track" />{t('rules:unlimitedFirstHint')}</label>
      <textarea className="rules-direct-editor" aria-label={t('rules:teammateBody')} value={body} onChange={e => { setBody(e.target.value); setNote('') }} disabled={busy} />
      <div className="card-row">
        <button type="submit" className="primary" disabled={busy || !dirty}>{t('common:save')}</button>
        {dirty && <span role="status" className="rules-unsaved">{t('rules:unsaved')}</span>}
        <button type="button" disabled={busy} onClick={() => setChatOpen(true)}>{t('rules:editWithAi')}</button>
        <button type="button" disabled={busy} onClick={() => void confirmDialog({ title: t('rules:restoreDefaults'), message: t('rules:resetConfirm'), confirmLabel: t('rules:restore'), danger: true })
          .then(ok => { if (ok) void work(() => api.invoke('rules.resetWorker')) })}>{t('rules:resetDefaults')}</button>
      </div>
    </form>}
    {chatOpen && <RuleChat title={t('rules:teammateRules')} projectId={null} merging={false} onApplyWorker={applyDraft} onClose={() => setChatOpen(false)} />}
    {note && <p role="status" className="note-text">{note}</p>}{error && <p role="alert" className="error-text">{error}</p>}
  </div>
}
