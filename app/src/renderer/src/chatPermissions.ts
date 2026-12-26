import type { ChatPermissionState } from '../../shared/ipc-types'

const labels: Record<string, string> = {
  default: '기본 · 필요한 작업 확인',
  acceptEdits: 'Accept edits · 파일 수정 허용',
  plan: 'Plan mode · 계획만',
  auto: 'Auto mode · 자동 판단',
  bypassPermissions: 'Bypass permissions · 모두 허용',
  dontAsk: '묻지 않고 거부',
  '': 'Codex 기본값',
  untrusted: '신뢰하는 명령만 허용',
  'on-request': 'AI가 요청할 때 확인',
  never: '확인 없이 실행',
}

export function chatPermissionOptions(state: ChatPermissionState | undefined): { value: string; label: string }[] {
  return (state?.modes ?? []).map(value => ({ value, label: labels[value] ?? value }))
}
