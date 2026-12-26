// 대화 권한 모드 선택 칸: Claude/Codex 원래 설정 파일과 동기화되어 리드·팀원에 바로 적용. 고를 수 있는 값(state.modes)만 보인다.
import type { ChatPermissionState } from '../../../main/adapters/types'
import { chatPermissionOptions } from '../chatPermissions'

export function ChatPermissionPicker({ state, disabled, onChange }: { state?: ChatPermissionState; disabled?: boolean; onChange: (mode: string) => void }) {
  const options = chatPermissionOptions(state)
  // 공식 기능이 없거나 고를 값이 없으면 칸을 아예 두지 않는다
  if (!state || options.length === 0) return null
  return <label className="select-label chat-permission">권한: <select className="select" aria-label="대화 권한 모드" title="Claude/Codex 원래 설정 파일에 저장되고 리드·팀원에 바로 적용됩니다." value={state.mode} disabled={disabled} onChange={e => onChange(e.target.value)}>
    {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
  </select></label>
}
