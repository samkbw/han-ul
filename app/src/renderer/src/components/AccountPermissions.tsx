import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import type { PermissionSettings } from '../../../main/accounts/permissions'
import { api, errText } from '../api'

export function AccountPermissions({ id, provider }: { id: string; provider: 'claude' | 'codex' }) {
  const [settings, setSettings] = useState<PermissionSettings | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { void api.invoke('accounts.permissions', id).then(setSettings).catch(e => setMessage(errText(e))) }, [id])
  const modes = provider === 'claude' ? [['default', t('settings:askNeeded')], ['acceptEdits', t('settings:acceptEdits')], ['plan', t('settings:planOnly')], ['auto', t('settings:autoMode')], ['bypassPermissions', t('settings:bypass')], ['dontAsk', t('settings:dontAsk')]]
    : [['', t('settings:codexDefault')], ['untrusted', t('settings:untrusted')], ['on-request', t('settings:onRequest')], ['never', t('settings:neverAsk')]]
  if (settings && !modes.some(([value]) => value === settings.mode)) modes.push([settings.mode, settings.mode === 'manual' ? t('settings:askNeeded') : t('settings:customMode')])
  return <fieldset className="account-permissions"><legend>{t('settings:permissions')}</legend>
    {settings && <><p className="config-path">{settings.file}</p>
      <label>{t('settings:permissionMode')}{' '}<select aria-label={t('settings:permissionMode')} value={settings.mode} onChange={e => setSettings({ ...settings, mode: e.target.value })}>{modes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {provider === 'codex' && <label>{' '}{t('settings:sandbox')}{' '}<select aria-label={t('settings:sandbox')} value={settings.sandbox} onChange={e => setSettings({ ...settings, sandbox: e.target.value })}>
        <option value="">{t('settings:codexDefault')}</option><option value="read-only">{t('settings:readOnly')}</option><option value="workspace-write">{t('settings:workspaceWrite')}</option><option value="danger-full-access">{t('settings:fullAccess')}</option>
      </select></label>}
      <p>{t('settings:permissionsHint')}</p>
      <button disabled={busy} onClick={() => { setBusy(true); setMessage(''); void api.invoke('accounts.savePermissions', id, settings.mode, settings.sandbox).then(s => { setSettings(s); setMessage(t('settings:saved')) }).catch(e => setMessage(errText(e))).finally(() => setBusy(false)) }}>{t('settings:savePermissions')}</button>
    </>}{message && <p role="status">{message}</p>}
  </fieldset>
}
