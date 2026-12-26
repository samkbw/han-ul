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

  const status = state?.status === 'connected' ? '연결됨'
    : state?.status === 'connecting' ? '연결 중…'
    : state?.status === 'error' ? '연결 오류' : '꺼짐'
  return <div className="settings-card">
    <div className="card-head"><strong>이 PC 제어</strong></div>
    <p className="muted">다른 기기에서 이 PC의 로컬 Codex 대화에 연결할 수 있습니다.</p>
    {state?.available && <>
      <label className="switch"><input type="checkbox" role="switch" checked={state.status !== 'disconnected'} disabled={saving}
        onChange={event => void setEnabled(event.currentTarget.checked)} /><span className="switch-track" />리모트 연결</label>
      <p role="status">{status}{state.serverName && ` · ${state.serverName}`}</p>
    </>}
    {!state && !error && <p role="status" className="muted">리모트 연결 상태를 읽는 중…</p>}
    {state && !state.available && !state.error && <p className="muted">설치된 Codex에서 리모트 연결을 사용할 수 없습니다.</p>}
    {(error || state?.error) && <p role="alert" className="error-text">{error || state?.error}</p>}
  </div>
}
