import { useLayoutEffect, useRef } from 'react'

/** 선택한 탭을 × 같은 옆 버튼까지 모두 보이게 민다. 선택이 바뀔 때와 줄·탭의 너비가 바뀔 때 맞춘다. */
export function useRevealTab<T extends HTMLElement>(active: string | null | undefined) {
  const strip = useRef<T>(null)
  useLayoutEffect(() => {
    const box = strip.current
    // role="tab"은 이름 버튼에만 붙기도 하므로 줄의 바로 아래 칸을 탭 전체로 본다
    const tab = box && [...box.children].find(child => child.matches('[aria-selected="true"]') || child.querySelector('[aria-selected="true"]'))
    if (!box || !tab) return
    const observer = new ResizeObserver(() => tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
    observer.observe(box)
    observer.observe(tab)
    return () => observer.disconnect()
  }, [active])
  return strip
}
