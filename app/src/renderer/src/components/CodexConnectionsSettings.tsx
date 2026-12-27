import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import type { CodexRemoteSettings } from '@shared/remoteControl'
import { api, errText } from '../api'

export function CodexConnectionsSettings() {
  const [state, setState] = useState<CodexRemoteSettings>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let mounted = true
    const off = api.onChatEvent(({ event }) => {
      if (event.t === 'codexRemoteChanged') setState(event.state)
    })
    void api.invoke('settings.codexRemote').then(value => { if (mounted) setState(value) })
      .catch(error => { if (mounted) setError(errText(error)) })
    return () => { mounted = false; off() }
  }, [])

  async function setEnabled(enabled: boolean) {
    setSaving(true)
    setError('')
    try { setState(await api.invoke('settings.codexRemote', enabled)) }
    catch (error) { setError(errText(error)) }
    finally { setSaving(false) }
  }

  const status = state?.status === 'connected' ? t('settings:connected')
    : state?.status === 'connecting' ? t('settings:connectingNow')
    : state?.status === 'error' ? t('settings:connectionError') : t('settings:disconnected')
  return <div className="settings-card">
    <div className="card-head"><strong>{t('settings:controlPc')}</strong></div>
    <p className="muted">{t('settings:controlPcHint')}</p>
    {state?.available && <>
      <label className="switch"><input type="checkbox" role="switch" checked={state.status !== 'disconnected'} disabled={saving}
        onChange={event => void setEnabled(event.currentTarget.checked)} /><span className="switch-track" />{t('settings:remote')}</label>
      <p role="status">{status}{state.serverName && ` · ${state.serverName}`}</p>
    </>}
    {!state && !error && <p role="status" className="muted">{t('settings:readingRemote')}</p>}
    {state && !state.available && !state.error && <p className="muted">{t('settings:remoteUnavailable')}</p>}
    {(error || state?.error) && <p role="alert" className="error-text">{error || state?.error}</p>}
  </div>
}
