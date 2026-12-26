import { useEffect, useRef } from 'react'
import type React from 'react'
import { requestClose } from './closeConfirm'

const typing = (target: EventTarget) => target instanceof HTMLTextAreaElement
  || (target instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'color', 'file'].includes(target.type))

/**
 * 입력 창(모달) 닫기 기준: 배경에서 누르고 뗐을 때(mousedown·click 모두 바깥)와 Esc로 닫는다.
 * confirmTyped면 글을 입력한 적이 있을 때 버릴지 먼저 묻고, disabled(진행 중)면 닫지 않는다.
 * open: 계속 붙어 있는 창은 다시 열릴 때 입력 여부를 지운다.
 */
export function useBackdropDismiss(close: () => void, { confirmTyped = true, disabled = false, open = true } = {}) {
  const edited = useRef(false)
  const pressedOutside = useRef(false)
  const pending = useRef(false)
  useEffect(() => { if (open) edited.current = false }, [open])
  const request = () => {
    if (disabled) return
    void requestClose(pending, confirmTyped && edited.current, close)
  }
  const backdrop = {
    onInput: (e: React.FormEvent) => { if (typing(e.target)) edited.current = true },
    onMouseDown: (e: React.MouseEvent) => { pressedOutside.current = e.target === e.currentTarget },
    onClick: (e: React.MouseEvent) => {
      const outside = pressedOutside.current && e.target === e.currentTarget
      pressedOutside.current = false
      if (outside) request()
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // 바깥 창(설정 등)의 Esc가 같이 닫지 않게 여기서 끝낸다
      e.preventDefault(); e.stopPropagation()
      request()
    },
  }
  return { request, backdrop }
}
