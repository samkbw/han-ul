// 터미널 패널 위치·크기(고급 모드). 본체(저장 검사)와 화면(끌기)이 같이 쓴다.
import type { TerminalLayout, TerminalPosition } from './ipc-types'

export const TERMINAL_POSITIONS: TerminalPosition[] = ['bottom', 'right', 'tab']
export const DEFAULT_TERMINAL: TerminalLayout = { position: 'bottom', size: 260 }
/** size: 아래쪽이면 높이, 오른쪽이면 폭(px). 편집기 탭이면 쓰지 않지만 값은 남긴다 */
export const TERMINAL_SIZE = { min: 120, max: 1200 }

export function clampTerminal(value: Partial<TerminalLayout> | null | undefined): TerminalLayout {
  const position = TERMINAL_POSITIONS.includes(value?.position as TerminalPosition) ? value!.position! : DEFAULT_TERMINAL.position
  const raw = typeof value?.size === 'number' && Number.isFinite(value.size) ? Math.round(value.size) : DEFAULT_TERMINAL.size
  return { position, size: Math.min(TERMINAL_SIZE.max, Math.max(TERMINAL_SIZE.min, raw)) }
}
