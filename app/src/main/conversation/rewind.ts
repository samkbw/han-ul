import { t } from '../../shared/i18n'
/** 공식 기능이 없다는 답(없는 제어 요청·없는 SDK 함수): 화면에서 숨긴다. 그 밖의 오류는 사용자에게 보인다 */
export function rewindUnsupported(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return (error as NodeJS.ErrnoException)?.code === 'UNSUPPORTED_METHOD' || /unsupported control request|unknown (control )?(request|subtype)|not supported/i.test(text)
}
/** 코드 되돌린 뒤 대화에 남기는 알림(VS Code 확장 문구와 같은 뜻) */
export function codeRewindNotice(skippedLinks?: number): string {
  if (!skippedLinks) return t('ai:codeRestored')
  return t('ai:skippedFiles', { count: skippedLinks })
}
