import { useState } from 'react'
import { t } from '../../../shared/i18n'
import type { AddonRunResult } from '@shared/addons'
import type { AddonRunEvent } from '@shared/ipc-types'
import { CopyButton } from '../components/CopyButton'
import { api, errText } from '../api'
import { addonRequest } from './requests'

export function ActivityRun({ run }: { run: AddonRunEvent }) {
  const [error, setError] = useState('')
  return <div className="activity-addon-run">
    <AddonResult addon={run} result={run.result} onStop={() => {
      void addonRequest('중지', () => api.invoke('addons.stop', run.id)).catch(e => setError(errText(e)))
    }} />
    {error && <p className="error-text" role="alert">{error}</p>}
  </div>
}

export function AddonResult({ addon, result, onInput, onClose, onStop }: {
  addon: { name: string }; result?: AddonRunResult
  onInput?: (text: string) => void; onClose?: () => void; onStop: () => void
}) {
  if (!result) return <div className="addon-card addon-edit" role="status">
    <span>{t('workspace:addonRunning', { name: addon.name })}</span>
    <div className="addon-actions"><button className="small" onClick={onStop}>{t('workspace:addonStop')}</button></div>
  </div>
  const output = result.output.trim()
  const failed = !result.stopped && result.exitCode !== 0
  return <div className="addon-card addon-edit" role="status">
    <strong>{result.stopped ? t('workspace:addonStopped', { name: addon.name }) : failed ? t('workspace:addonFailed', { name: addon.name, code: result.exitCode ?? '-' }) : addon.name}</strong>
    {output ? <pre className="addon-output">{output}</pre> : !result.stopped && !failed && <p className="muted">{t('workspace:addonNoOutput')}</p>}
    {result.error.trim() && <pre className="addon-output error-text">{result.error.trim()}</pre>}
    <div className="addon-actions">
      {output && onInput && <button className="small" onClick={() => onInput(output)}>{t('workspace:addonInsert')}</button>}
      {output && <CopyButton text={output} label={t('chat:copy')} className="small" />}
      {onClose && <button className="small" onClick={onClose}>{t('common:close')}</button>}
    </div>
  </div>
}
