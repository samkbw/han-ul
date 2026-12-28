// 한 줄에 다 들어가지 않을 때만 버튼([data-fold])을 ⋯ 메뉴로 합친다. 합쳐진 버튼도 자리만 비우고 남겨 길이를 계속 잰다.
const NAME_WIDTH = 90
const MORE_TABS_WIDTH = 31
const SPACING = 32

/** 선택된 탭(없으면 파일 이름 일부)과 버튼이 모두 들어가는 데 필요한 폭 */
function neededWidth(row: HTMLElement): number {
  const tab = row.querySelector<HTMLElement>('[data-workspace-tab][aria-selected="true"]')
  const name = row.querySelector<HTMLElement>('[data-fold-name]')
  const keep = tab?.offsetWidth ?? (name ? Math.min(name.scrollWidth, NAME_WIDTH) : 0)
  const more = row.querySelectorAll('[data-workspace-tab]').length > 1 ? MORE_TABS_WIDTH : 0
  const gap = parseFloat(getComputedStyle(row).columnGap) || 0
  let width = keep + more + SPACING
  for (const button of row.querySelectorAll<HTMLElement>('[data-fold], [data-fold-stay]')) width += button.offsetWidth + gap
  return width
}

export function foldRow(row: HTMLElement | null) {
  if (!row) return
  const check = () => { if (row.clientWidth) row.toggleAttribute('data-folded', neededWidth(row) > row.clientWidth) }
  const size = new ResizeObserver(check)
  const content = new MutationObserver(check)
  size.observe(row)
  content.observe(row, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-selected'] })
  check()
  return () => { size.disconnect(); content.disconnect() }
}

export const isFolded = (button: HTMLElement) => !!button.closest('[data-folded]')
