// 설정 › 한울 미니: 완료한 방·자동 정리·긴 방 안내(권장값 표시, 권장값으로 되돌리기)
import { t } from '../../../shared/i18n'
import { formatNumber } from '../../../shared/i18n/format'
import { providerLabel } from '../team'
import { useEffect, useState } from 'react'
import { RECOMMENDED_MESSENGER_SETTINGS, type MessengerSettings } from '@shared/messenger'
import { api, errText } from '../api'
import { useMessengerSettings } from './useMessenger'

export function MessengerSettingsFields({ onError }: { onError: (m: string) => void }) {
  const settings = useMessengerSettings(onError)
  const [days, setDays] = useState<string | null>(null)
  const [accounts, setAccounts] = useState<{ id: string; label: string }[]>([])
  useEffect(() => {
    void api.invoke('accounts.list').then(rows => setAccounts(rows.filter(row => row.installed && row.login !== 'logged_out')
      .map(({ account }) => ({ id: account.id, label: providerLabel(account.provider) + ' · ' + account.name })))).catch(e => onError(errText(e)))
  }, [onError])
  if (!settings) return <div className="skeleton-lines"><span /><span /></div>
  const save = (patch: Partial<MessengerSettings>) => {
    const started = performance.now()
    console.info('[메신저] 설정 저장 시작', patch)
    void api.invoke('messenger.settings', patch)
      .then(() => { setDays(null); console.info(`[메신저] 설정 저장 완료 ${Math.round(performance.now() - started)}ms`) })
      .catch(e => { console.warn(`[메신저] 설정 저장 오류 ${Math.round(performance.now() - started)}ms`, errText(e)); onError(errText(e)) })
  }
  const R = RECOMMENDED_MESSENGER_SETTINGS
  const mark = (on: boolean) => on ? t('messenger:recommended') : ''
  const seg = <T,>(label: string, value: T, options: [T, string][], onPick: (v: T) => void) =>
    <div className="segmented wide" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => <button key={text} role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onPick(v)}>{text}</button>)}
    </div>
  const custom = settings.autoTidyDays !== 0 && settings.autoTidyDays !== R.autoTidyDays
  return <>
    <div className="field">
      <label className="switch"><input type="checkbox" role="switch" checked={settings.suggest} onChange={e => save({ suggest: e.target.checked })} /><span className="switch-track" aria-hidden="true" />{t('messenger:suggest')}</label>
      <p className="muted">{t('messenger:cost')}</p>
    </div>
    <div className="field">
      <label>{t('messenger:miniLead')} <select disabled={settings.useLast} value={settings.leadAccount}
        onChange={e => save({ leadAccount: e.target.value })}>
        {!accounts.some(row => row.id === settings.leadAccount) && <option disabled value={settings.leadAccount}>{t('main:chooseChatAccount')}</option>}
        {accounts.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </select></label>
      <label className="switch"><input type="checkbox" role="switch" checked={settings.useLast} onChange={e => save({ useLast: e.target.checked })} /><span className="switch-track" aria-hidden="true" />{t('messenger:useLast')}</label>
    </div>
    <div className="field"><span>{t('messenger:completedChats')}</span>
      {seg(t('messenger:completedChats'), settings.readOnly, [[true, t('messenger:readOnly', { hint: mark(R.readOnly) })], [false, t('messenger:keepWriting', { hint: mark(!R.readOnly) })]], v => save({ readOnly: v }))}
      <p className="muted">{t('messenger:readOnlyHint')}</p></div>
    <div className="field"><span>{t('messenger:autoTidy')}</span>
      {seg(t('messenger:autoTidy'), custom ? 'custom' : settings.autoTidyDays === 0 ? 'off' : 'rec', [['rec', t('messenger:recommendedDays', { days: formatNumber(R.autoTidyDays) })], ['off', t('messenger:off')], ['custom', t('messenger:enterDays')]],
        v => { if (v === 'rec') save({ autoTidyDays: R.autoTidyDays }); else if (v === 'off') save({ autoTidyDays: 0 }); else setDays(String(custom ? settings.autoTidyDays : 14)) })}
      {(custom || days !== null) && <p className="card-row"><input type="number" min={1} max={3650} aria-label={t('messenger:tidyDays')} value={days ?? String(settings.autoTidyDays)}
        onChange={e => setDays(e.target.value)} /><span>{t('messenger:days')}</span>
        <button className="small" onClick={() => { const n = Number(days ?? settings.autoTidyDays); if (!Number.isSafeInteger(n) || n < 1) onError(t('messenger:invalidDays')); else save({ autoTidyDays: n }) }}>{t('common:save')}</button></p>}
      <p className="muted">{t('messenger:tidyHint')}</p></div>
    <div className="field"><span>{t('messenger:longChatHint')}</span>
      {seg(t('messenger:longChatHint'), settings.longHint, [[true, t('messenger:enabled', { hint: mark(R.longHint) })], [false, t('messenger:disabled', { hint: mark(!R.longHint) })]], v => save({ longHint: v }))}</div>
    <button className="small" onClick={() => save(R)}>{t('messenger:reset')}</button>
  </>
}
