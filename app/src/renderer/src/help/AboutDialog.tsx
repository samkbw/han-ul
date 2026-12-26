import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatHanulInfo, type HanulInfo } from '@shared/help'
import { api, errText } from '../api'
import { holdTitleBar } from '../menuDismiss'
import { useBackdropDismiss } from '../useBackdropDismiss'
import './licenses.css'

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<HanulInfo>()
  const [error, setError] = useState('')
  const [license, setLicense] = useState<string>()
  const licenseButton = useRef<HTMLButtonElement>(null)
  const copy = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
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
      const buttons = [licenseButton.current, copy.current, close.current].filter((button): button is HTMLButtonElement => !!button && !button.disabled)
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
      buttons[(index + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus()
    }}>
      <h3 id="hanul-info-title">한울 정보</h3>
      <p className="confirm-message">{versionText}{info && <> <button ref={licenseButton} type="button" onClick={() => {
        if (license !== undefined) setLicense(undefined)
        else void api.invoke('help.hanulLicense').then(setLicense).catch(e => setError(errText(e)))
      }}>{license === undefined ? '라이선스 보기' : '라이선스 닫기'}</button></>}</p>
      {license !== undefined && <pre className="license-text">{license}</pre>}
      {error && <p role="alert" className="error-text">{error}</p>}
      <div className="modal-buttons">
        <button ref={copy} type="button" disabled={!info} onClick={() => void navigator.clipboard.writeText(versionText).catch(e => setError(errText(e)))}>복사</button>
        <button ref={close} type="button" autoFocus onClick={onClose}>닫기</button>
      </div>
    </div>
  </div>, document.body)
}
