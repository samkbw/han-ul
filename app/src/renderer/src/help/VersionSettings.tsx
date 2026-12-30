import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import { api, errText } from '../api'
import { UpdateWindow } from '../update/UpdateNotice'
import { checkUpdates } from './actions'
import { useUpdateState } from '../update/useUpdateState'
import { updateInProgress, updateMenuLabel, type UpdateSettings } from '@shared/update'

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
    <h3>{t('settings:updates')}</h3>
    <div className="card-row">
      <span>{t('settings:version', { version })}</span>
      <button type="button" disabled={settings?.mode === 'none'} onClick={() => void checkUpdates()}>{updateMenuLabel(update)}{updateInProgress(update) && <span className="spinner update-menu-progress" aria-hidden="true" />}</button>
    </div>
    {settings && <>
      <label className="field"><span>{t('settings:updateMode')}</span>
        <select value={settings.mode} onChange={e => save({ mode: e.target.value as UpdateSettings['mode'] })}>
          <option value="default">{t('settings:updateAuto')}</option>
          <option value="start">{t('settings:updateStart')}</option>
          <option value="manual">{t('settings:updateManual')}</option>
          <option value="none">{t('settings:updateNone')}</option>
        </select>
      </label>
      <div className="field">
        <label className="switch"><input type="checkbox" checked={settings.allowPrerelease} onChange={e => save({ allowPrerelease: e.target.checked })} /><span className="switch-track" />{t('settings:prerelease')}</label>
        <p className="muted">{t('settings:prereleaseHint')}</p>
      </div>
      <div className="field">
        <label className="switch"><input type="checkbox" checked={settings.enableWindowsBackgroundUpdates} onChange={e => save({ enableWindowsBackgroundUpdates: e.target.checked })} /><span className="switch-track" />{t('settings:backgroundUpdates')}</label>
        <p className="muted">{t('settings:backgroundUpdatesHint')}</p>
      </div>
      <div className="field">
        <label className="switch"><input type="checkbox" checked={settings.showReleaseNotes} onChange={e => save({ showReleaseNotes: e.target.checked })} /><span className="switch-track" />{t('settings:showReleaseNotes')}</label>
      </div>
    </>}
    {new URLSearchParams(window.location.search).get('view') === 'settings' && <UpdateWindow />}
    {error && <p role="alert" className="error-text">{error}</p>}
  </section>
}
