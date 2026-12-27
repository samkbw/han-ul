import { t } from '../../shared/i18n'
// Claude가 중단할 때 공식 기록에 사용자 글로 남기는 표시. 공식 VS Code 확장처럼 사용자 말이 아니라 짧은 안내로 보인다.
const LABELS = new Map([
  ['[Request interrupted by user]', 'ai:interrupted' as const],
  ['[Request interrupted by user for tool use]', 'ai:toolInterrupted' as const]
])
export const interruptedLabel = (text: string): string | undefined => {
  const key = LABELS.get(text.trim())
  return key && t(key)
}
