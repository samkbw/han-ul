// 고급 모드 칸 폭(왼쪽 탐색기 | 편집기 | 대화창). 본체(저장 검사)와 화면(끌기)이 같이 쓴다.
import type { PaneWidths } from './ipc-types'

export const DEFAULT_PANES: PaneWidths = { sidebar: 260, chat: 380 }
// 왼쪽 패널은 책갈피 제목과 Git 파일 이름·버튼이 한 줄에 읽히는 폭까지만 줄인다
export const PANE_MIN = { sidebar: 212, chat: 300, editor: 320 }
export const PANE_MAX = { sidebar: 600, chat: 4000 } // 대화창은 창 폭(편집기 최소 폭 남김)까지 넓힐 수 있다
/** 키보드로 한 번에 움직이는 폭 */
export const PANE_STEP = 16

const num = (v: unknown, fallback: number): number => typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback
/** 최소·최대 폭을 지키고, 창 폭(total)이 주어지면 편집기 최소 폭이 남도록 줄인다 */
export function clampPanes(widths: Partial<PaneWidths> | null | undefined, total?: number): PaneWidths {
  let sidebar = Math.min(PANE_MAX.sidebar, Math.max(PANE_MIN.sidebar, num(widths?.sidebar, DEFAULT_PANES.sidebar)))
  let chat = Math.min(PANE_MAX.chat, Math.max(PANE_MIN.chat, num(widths?.chat, DEFAULT_PANES.chat)))
  if (total && total > 0) {
    let over = sidebar + chat + PANE_MIN.editor - total
    if (over > 0) { const cut = Math.min(over, chat - PANE_MIN.chat); chat -= cut; over -= cut }
    if (over > 0) sidebar -= Math.min(over, sidebar - PANE_MIN.sidebar)
  }
  return { sidebar, chat }
}
/** 창 크기 변화: 사용자가 정한 폭(chosen)에서 매번 다시 맞춘다(줄인 폭에서 계산하지 않아 창을 키우면 원래 폭으로 돌아온다) */
export function fitPanes(chosen: PaneWidths, total?: number): PaneWidths { return clampPanes(chosen, total) }
/** 끌기·화살표: which 칸 경계를 delta(px, 오른쪽 +)만큼 옮긴다. 대화창 경계는 오른쪽으로 끌면 대화창이 좁아진다 */
export function movePane(widths: PaneWidths, which: 'sidebar' | 'chat', delta: number, total?: number): PaneWidths {
  return clampPanes(which === 'sidebar' ? { ...widths, sidebar: widths.sidebar + delta } : { ...widths, chat: widths.chat - delta }, total)
}
