import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ElectronLicense, PackageLicense } from '@shared/help'
import { api, errText } from '../api'
import { holdTitleBar } from '../menuDismiss'
import { useBackdropDismiss } from '../useBackdropDismiss'
import { DialogHead } from '../components/DialogHead'
import './licenses.css'

export function OpenSourceLicensesDialog({ onClose }: { onClose: () => void }) {
  const [packages, setPackages] = useState<PackageLicense[]>()
  const [error, setError] = useState('')
  const dismiss = useBackdropDismiss(onClose, { confirmTyped: false })
  useEffect(() => {
    void api.invoke('help.openSourceLicenses').then(setPackages).catch(e => setError(errText(e)))
    return holdTitleBar()
  }, [])
  const open = (kind: ElectronLicense) => void api.invoke('help.openElectronLicense', kind).catch(e => setError(errText(e)))
  return createPortal(<div className="modal-backdrop" {...dismiss.backdrop} onDoubleClick={e => e.stopPropagation()}>
    <div className="modal licenses-modal" role="dialog" aria-modal="true" aria-labelledby="licenses-title" onKeyDown={e => {
      if (e.key !== 'Tab') return
      const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), summary')]
      const index = items.indexOf(document.activeElement as HTMLElement)
      if (index === (e.shiftKey ? 0 : items.length - 1)) {
        e.preventDefault()
        items[e.shiftKey ? items.length - 1 : 0]?.focus()
      }
    }}>
      <DialogHead onClose={onClose}><h3 id="licenses-title">{t('menu:licenses')}</h3></DialogHead>
      <div className="license-links">
        <button type="button" onClick={() => open('electron')}>{t('menu:electronLicense')}</button>
        <button type="button" onClick={() => open('chromium')}>{t('menu:chromiumLicense')}</button>
      </div>
      {error && <p role="alert" className="error-text">{error}</p>}
      {!packages && !error && <p>{t('menu:loadingLicenses')}</p>}
      {packages?.map((pkg, index) => <details key={`${pkg.name}@${pkg.version}:${index}`}>
        <summary>{pkg.name} {pkg.version} · {pkg.license}</summary>
        {pkg.documents.map(doc => <section key={doc.file}>
          <h4>{doc.file}</h4>
          <pre className="license-text">{doc.text}</pre>
        </section>)}
      </details>)}
      <div className="modal-buttons"><button type="button" autoFocus onClick={onClose}>{t('common:close')}</button></div>
    </div>
  </div>, document.body)
}
