import { t } from '../../shared/i18n'
import { formatNumber } from '../../shared/i18n/format'
import type { Message, Provider, RewindMode, RewindPreview } from '../../shared/ipc-types'

/** 메시지 작업 메뉴(VS Code 확장의 사용자 메시지 메뉴와 같은 순서·뜻) */
export const REWIND_ACTIONS: { mode: RewindMode; label: string }[] = [
  { mode: 'conversation', get label() { return t('chat:forkHere') } },
  { mode: 'code', get label() { return t('chat:rewindHere') } },
  { mode: 'both', get label() { return t('chat:forkAndRewind') } }
]

/** 공식 기능이 없다고 확인된 것(앱을 다시 켤 때까지 숨긴다) */
const hidden = new Set<'code' | 'conversation'>()
export function hideRewind(kind: 'code' | 'conversation'): void {
  if (!hidden.has(kind)) console.warn(`[되돌리기] 공식 기능 없음: ${kind} 숨김`)
  hidden.add(kind)
}
export function rewindActions(): typeof REWIND_ACTIONS {
  return REWIND_ACTIONS.filter(a => !(a.mode !== 'conversation' && hidden.has('code')) && !(a.mode !== 'code' && hidden.has('conversation')))
}
/** 되돌리기는 Claude 리드 대화의 사용자 메시지에만(Codex에는 만들지 않는다) */
export function canRewind(message: Message, leadProvider: Provider | null | undefined, active: boolean, sessionId: string | null | undefined): boolean {
  return !!sessionId && message.sessionId === sessionId && !active && leadProvider === 'claude' && message.role === 'user' && message.provider === 'claude' && rewindActions().length > 0
}
/** 미리 보기 요약(VS Code: "N lines will be removed and M lines will be added across K files:") */
export function rewindSummary(p: Extract<RewindPreview, { supported: true }>): string | null {
  const files = p.filesChanged?.length ?? 0
  if (!files) return null
  const deletions = p.deletions ?? 0, insertions = p.insertions ?? 0
  return t('chat:rewindSummary', {
    removed: t('chat:linesRemoved', { count: deletions, value: formatNumber(deletions) }),
    added: t('chat:linesAdded', { count: insertions, value: formatNumber(insertions) }),
    count: files
  })
}
/** 되돌리기 버튼을 누를 수 있는지(VS Code와 같음: 바뀐 파일이 있거나, 대화 분기도 하는 경우) */
export function rewindReady(p: RewindPreview | null, willFork: boolean): boolean {
  return !!p && p.supported && p.canRewind && ((p.filesChanged?.length ?? 0) > 0 || willFork)
}

/** 되돌린 뒤 입력창에 다시 넣을 글(VS Code: 분기한 대화의 입력창에 그 메시지를 넣는다). target null = 새 대화 화면 */
let prefill: { target: string | null; text: string } | null = null
export function setPrefill(target: string | null, text: string): void { prefill = { target, text } }
export function takePrefill(target: string | null): string {
  if (!prefill || prefill.target !== target) return ''
  const text = prefill.text; prefill = null
  return text
}
