let openPopups = 0
// 시험(Node)에서도 불러오므로 DOM 타입 없이 쓴다
const body = () => (globalThis as { document?: { body: { classList: { add(name: string): void; remove(name: string): void } } } }).document?.body
/**
 * 바깥을 누르면 닫히는 팝업이 열려 있는 동안 제목줄 끌기를 끈다(styles.css의 body.popup-open).
 * 끌기 영역에서는 누르기 이벤트가 오지 않아, 끄지 않으면 제목줄을 눌러도 팝업이 닫히지 않는다.
 */
export function holdTitleBar(): () => void {
  openPopups++
  body()?.classList.add('popup-open')
  let released = false
  return () => {
    if (released) return
    released = true
    if (--openPopups === 0) body()?.classList.remove('popup-open')
  }
}

export function bindMenuDismiss(target: EventTarget, inside: (event: Event) => boolean, close: () => void): () => void {
  const release = holdTitleBar()
  const pointer = (event: Event) => { if (!inside(event)) close() }
  const key = (event: Event) => { if ((event as Event & { key?: string }).key === 'Escape') close() }
  target.addEventListener('pointerdown', pointer, true)
  target.addEventListener('keydown', key)
  // 사용자가 직접 굴릴 때만 닫는다(답이 올라오며 생기는 자동 스크롤로는 닫지 않음)
  const userScroll = (event: Event) => { if (!inside(event)) close() }
  target.addEventListener('wheel', userScroll, { capture: true, passive: true })
  target.addEventListener('touchmove', userScroll, { capture: true, passive: true })
  target.addEventListener('blur', close)
  return () => {
    release()
    target.removeEventListener('pointerdown', pointer, true)
    target.removeEventListener('keydown', key)
    target.removeEventListener('wheel', userScroll, true)
    target.removeEventListener('touchmove', userScroll, true)
    target.removeEventListener('blur', close)
  }
}
