import { useLayoutEffect, useRef } from 'react'

/** 선택한 탭을 × 같은 옆 버튼까지 모두 보이게 민다. 선택이 바뀔 때, 줄의 너비나 선택한 탭의 자리·너비가 바뀔 때 맞춘다. */
export function useRevealTab<T extends HTMLElement>(active: string | null | undefined) {
  const strip = useRef<T>(null)
  useLayoutEffect(() => {
    const box = strip.current
    // role="tab"은 이름 버튼에만 붙기도 하므로 줄의 바로 아래 칸을 탭 전체로 본다
    const tab = box && [...box.children].find((child): child is HTMLElement => child instanceof HTMLElement &&
      (child.matches('[aria-selected="true"]') || !!child.querySelector('[aria-selected="true"]')))
    if (!box || !tab) return
    let last = ''
    // 다른 탭만 바뀌고 선택한 탭이 그대로면 사용자가 민 위치를 건드리지 않는다
    const reveal = () => {
      const place = [box.clientWidth, tab.offsetLeft, tab.offsetWidth].join()
      if (place === last) return
      last = place
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    const sizes = new ResizeObserver(reveal)
    const watch = () => { for (const element of [box, ...box.children]) sizes.observe(element) }
    const order = new MutationObserver(() => { watch(); reveal() })
    watch()
    order.observe(box, { childList: true })
    return () => { sizes.disconnect(); order.disconnect() }
  }, [active])
  return strip
}
