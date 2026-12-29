// 공용 확인 팝업: 앱 루트에 한 번 두고 confirmDialog() 요청을 하나씩 보여 준다
import { t } from '../../../shared/i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { answerConfirm, confirmChoice, subscribeConfirm, type ConfirmRequest } from '../confirm'
import './confirmDialog.css'

export function ConfirmDialog() {
  const [request, setRequest] = useState<ConfirmRequest | null>(null)
  useLayoutEffect(() => {
    const unsubscribe = subscribeConfirm(setRequest)
    // 입력 창의 window 캡처 Esc 처리보다 먼저 확인 창의 Esc를 처리한다.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const dialog = document.querySelector<HTMLDialogElement>('dialog.confirm-dialog:modal')
      if (!dialog || !(event.target instanceof Node) || !dialog.contains(event.target)) return
      event.preventDefault(); event.stopImmediatePropagation()
      dialog.requestClose()
    }
    window.addEventListener('keydown', escape, true)
    return () => { unsubscribe(); window.removeEventListener('keydown', escape, true) }
  }, [])
  // 본체(main)가 보낸 확인 요청도 같은 팝업으로 묻고 답을 돌려준다
  useEffect(() => globalThis.window?.api?.onConfirmRequest?.(({ id, ...options }) => {
    void confirmChoice(options).then(({ ok, always }) => window.api.invoke('confirm.answer', id, ok, always))
      .catch(e => console.error(`[확인] 본체 답 보내기 실패 ${String(e)}`))
  }), [])
  return request ? <ConfirmView key={request.id} request={request} onAnswer={(ok, always) => answerConfirm(request.id, ok, always)} /> : null
}

export function ConfirmView({ request, onAnswer }: { request: ConfirmRequest; onAnswer: (ok: boolean, always?: boolean) => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const alwaysRef = useRef<HTMLButtonElement>(null)
  const okRef = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    const dialog = box.current
    const previous = document.activeElement as HTMLElement | null
    dialog?.showModal()
    // 다른 일을 하다 누른 Enter로 허용되지 않게 한다
    ;((request.defaultFocus ?? (request.danger || request.alwaysLabel ? 'cancel' : 'confirm')) === 'cancel' ? cancelRef : okRef).current?.focus()
    return () => { dialog?.close(); if (previous?.isConnected) previous.focus() }
  }, [request])

  return <dialog ref={box} className="modal confirm-dialog" role="alertdialog" aria-modal="true"
      aria-labelledby={`confirm-title-${request.id}`} onKeyDown={e => confirmKeyDown(e, onAnswer, cancelRef.current, alwaysRef.current, okRef.current)}
      onCancel={event => { event.preventDefault(); onAnswer(false) }}>
      <h3 id={`confirm-title-${request.id}`}>{request.title}</h3>
      {request.message && <p className="confirm-message">{request.message}</p>}
      {!!request.details?.length && <ul className="confirm-details mono" tabIndex={0} aria-label={t('workspace:details')}>
        {request.details.map((d, i) => <li key={i}>{d}</li>)}
      </ul>}
      <div className="modal-buttons">
        <button ref={cancelRef} type="button" onClick={() => onAnswer(false)}>{request.cancelLabel ?? t('common:cancel')}</button>
        {request.alwaysLabel && <button ref={alwaysRef} type="button" onClick={() => onAnswer(true, true)}>{request.alwaysLabel}</button>}
        <button ref={okRef} type="button" className={request.danger ? 'confirm-danger' : 'primary'} onClick={() => onAnswer(true)}>
          {request.confirmLabel ?? t('workspace:ok')}
        </button>
      </div>
  </dialog>
}

export function confirmKeyDown(e: React.KeyboardEvent<HTMLDialogElement>, onAnswer: (ok: boolean, always?: boolean) => void,
  cancel: HTMLButtonElement | null, always: HTMLButtonElement | null, ok: HTMLButtonElement | null): void {
  const active = e.currentTarget.ownerDocument.activeElement
  const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0
  if (step) {
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
    const index = buttons.findIndex(button => button === active)
    if (index < 0) return
    e.preventDefault(); e.stopPropagation()
    buttons[(index + step + buttons.length) % buttons.length].focus()
    return
  }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onAnswer(false); return }
  if (e.key === 'Enter') {
    if (!active || (active !== cancel && active !== always && active !== ok)) return
    e.preventDefault(); e.stopPropagation()
    if (always && active === always) onAnswer(true, true)
    else onAnswer(active === ok)
    return
  }
  if (e.key === 'Tab') {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button, [tabindex="0"]')]
    if (!items.length) return
    const first = items[0], last = items[items.length - 1]
    if (e.shiftKey && active === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus() }
  }
}
