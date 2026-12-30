import { useEffect, useState } from 'react'
import type { IpcChannels } from '@shared/ipc-types'
import { t } from '../../../shared/i18n'
import { api, errText } from '../api'
import { AccountCard } from './AccountsSettings'
import { RulePair } from './RulesSettings'

type Rules = ReturnType<IpcChannels['rules.get']>
type Rows = ReturnType<IpcChannels['accounts.list']>

export function needsRules(r: Rules) {
  return !!r.legacy.trim() || (r.state !== 'merged' && r.state !== 'mergedKeep')
}

export function FirstRun({ rules, onClose }: { rules: Rules; onClose: () => void }) {
  const [rows, setRows] = useState<Rows | null>(null)
  const [step, setStep] = useState(0)
  const [error, setError] = useState('')
  const withRules = needsRules(rules)
  const signedIn = !!rows?.some(row => row.login === 'ok')
  const canContinue = signedIn || rows?.some(row => row.installed && row.login === 'unknown')
  const refresh = async () => setRows(await api.invoke('accounts.list'))
  useEffect(() => { void refresh().catch(e => { setRows([]); setError(errText(e)) }) }, [])
  const later = async () => { await api.invoke('rules.merge', 'skip'); onClose() }
  const finish = () => void later().catch(e => setError(errText(e)))
  return <div className="modal-backdrop"><div className="modal settings-first" role="dialog" aria-modal="true" aria-labelledby="welcome">
    <h2 id="welcome">{t('settings:welcome')}</h2>
    {!step ? <>
      <p>{withRules ? t('settings:welcomeRules') : t('settings:welcomeAccounts')}</p>
      <section className="settings-section"><h3>{withRules && '1. '}{t('settings:connectAi')}</h3><p>{t('settings:signInOne')}</p></section>
      {withRules && <section className="settings-section"><h3>2. {t('settings:optionalRules')}</h3><p>{t('settings:everyChat')}</p></section>}
      <p className="muted">{t('settings:laterHint')}</p>
    </> : <section className="settings-section">
      <h3>{withRules && step + '/2 · '}{step === 1 ? t('settings:connectAi') : t('settings:optionalRules')}</h3>
      {step === 1 ? <><p>{t('settings:signInOne')}</p>{rows === null && <div className="skeleton-card" />}{rows?.map(row => <AccountCard key={row.account.id} row={row} refresh={refresh} />)}</> :
        <RulePair title={t('rules:globalRules')} pair={rules} legacy={rules.legacy} aiScope="Global rules" projectId={null}
          signedIn={signedIn} onDone={onClose} reload={later} save={async (text, target, expected) => { const saved = await api.invoke('rules.save', text, target, expected); if (saved) await later(); return saved }} />}
    </section>}
    {error && <p role="alert">{error}</p>}
    <div className="card-row">
      <button onClick={finish}>{t('rules:later')}</button>
      {step > 0 && <button onClick={() => setStep(step - 1)}>{t('settings:back')}</button>}
      {step < 2 && <button className="primary" onClick={step === 1 && !withRules ? finish : () => setStep(step + 1)}>
        {!step ? t('settings:start') : !canContinue ? t('settings:skip') : withRules ? t('settings:next') : t('common:done')}
      </button>}
    </div>
  </div></div>
}
