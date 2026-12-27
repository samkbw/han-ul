import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatHanulInfo, type HanulInfo } from '@shared/help'
import { api, errText } from '../api'
import { holdTitleBar } from '../menuDismiss'
import { useBackdropDismiss } from '../useBackdropDismiss'
import { DialogHead } from '../components/DialogHead'
import './licenses.css'

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<HanulInfo>()
  const [error, setError] = useState('')
  const [license, setLicense] = useState<string>()
  const dismiss = useBackdropDismiss(onClose, { confirmTyped: false })
  useEffect(() => {
    void api.invoke('help.info').then(setInfo).catch(e => setError(errText(e)))
    return holdTitleBar()
  }, [])
  const versionText = info ? formatHanulInfo(info) : ''
  return createPortal(<div className="modal-backdrop" {...dismiss.backdrop} onDoubleClick={e => e.stopPropagation()}>
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="hanul-info-title" onKeyDown={e => {
      if (e.key !== 'Tab') return
      e.preventDefault()
      const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
      buttons[(index + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus()
    }}>
      <DialogHead onClose={onClose}><h3 id="hanul-info-title">{t('menu:about')}</h3></DialogHead>
      <p className="confirm-message">{versionText}{info && <> <button type="button" onClick={() => {
        if (license !== undefined) setLicense(undefined)
        else void api.invoke('help.hanulLicense').then(setLicense).catch(e => setError(errText(e)))
      }}>{license === undefined ? t('menu:viewLicense') : t('menu:hideLicense')}</button></>}</p>
      {license !== undefined && <pre className="license-text">{license}</pre>}
      {error && <p role="alert" className="error-text">{error}</p>}
      <div className="modal-buttons">
        <button type="button" disabled={!info} onClick={() => void navigator.clipboard.writeText(versionText).catch(e => setError(errText(e)))}>{t('menu:copy')}</button>
        <button type="button" autoFocus onClick={onClose}>{t('common:close')}</button>
      </div>
    </div>
  </div>, document.body)
}
