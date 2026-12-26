import { useEffect, useState } from 'react'
import { api, errText } from '../api'
import { UpdateWindow } from '../update/UpdateNotice'
import { checkUpdates } from './actions'
import { useUpdateState } from '../update/useUpdateState'
import { updateMenuLabel, type UpdateSettings } from '@shared/update'

export function VersionSettings() {
  const [version, setVersion] = useState('')
  const [error, setError] = useState('')
  const update = useUpdateState()
  const settings = update?.settings
  const save = (patch: Partial<UpdateSettings>) => {
    setError('')
    void api.updateSettings(patch).catch(e => setError(errText(e)))
  }
  useEffect(() => {
    void api.invoke('help.info').then(info => setVersion(info.version)).catch(e => setError(errText(e)))
  }, [])
  return <section className="settings-section">
    <h3>업데이트</h3>
    <div className="card-row">
      <span>버전 {version}</span>
      <button type="button" disabled={settings?.mode === 'none'} onClick={() => void checkUpdates()}>{updateMenuLabel(update)}</button>
    </div>
    {settings && <>
      <label className="field"><span>업데이트 방식</span>
        <select value={settings.mode} onChange={e => save({ mode: e.target.value as UpdateSettings['mode'] })}>
          <option value="default">자동</option>
          <option value="start">시작할 때 확인</option>
          <option value="manual">수동으로 확인</option>
          <option value="none">끄기</option>
        </select>
      </label>
      <label className="switch"><input type="checkbox" checked={settings.allowPrerelease} onChange={e => save({ allowPrerelease: e.target.checked })} /><span className="switch-track" />시험판 업데이트 사용</label>
      <p className="muted">정식 출시 전 버전도 업데이트로 받습니다. 문제가 있을 수 있습니다.</p>
      <label className="switch"><input type="checkbox" checked={settings.enableWindowsBackgroundUpdates} onChange={e => save({ enableWindowsBackgroundUpdates: e.target.checked })} /><span className="switch-track" />업데이트를 미리 설치해 두기</label>
      <p className="muted">한울을 쓰는 동안 설치해 두고, 종료하거나 다시 켤 때 바로 적용됩니다. 끄면 "다시 시작하여 업데이트"를 누를 때 설치합니다.</p>
      <label className="switch"><input type="checkbox" checked={settings.showReleaseNotes} onChange={e => save({ showReleaseNotes: e.target.checked })} /><span className="switch-track" />업데이트 후 새로운 기능 보기</label>
    </>}
    {new URLSearchParams(window.location.search).get('view') === 'settings' && <UpdateWindow />}
    {error && <p role="alert" className="error-text">{error}</p>}
  </section>
}
