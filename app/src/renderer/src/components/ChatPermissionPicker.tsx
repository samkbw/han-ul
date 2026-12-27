import { t } from '../../../shared/i18n'
// 대화 권한 모드 선택 칸: Claude/Codex 원래 설정 파일과 동기화되어 리드·팀원에 바로 적용. 고를 수 있는 값(state.modes)만 보인다.
import type { ChatPermissionState } from '../../../main/adapters/types'
import { chatPermissionOptions } from '../chatPermissions'

export function ChatPermissionPicker({ state, disabled, onChange }: { state?: ChatPermissionState; disabled?: boolean; onChange: (mode: string) => void }) {
  const options = chatPermissionOptions(state)
  // 공식 기능이 없거나 고를 값이 없으면 칸을 아예 두지 않는다
  if (!state || options.length === 0) return null
  return <label className="select-label chat-permission">{t('chat:permissionPrefix')} <select className="select" aria-label={t('chat:permissionMode')} title={t('chat:permissionHint')} value={state.mode} disabled={disabled} onChange={e => onChange(e.target.value)}>
    {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
  </select></label>
}
