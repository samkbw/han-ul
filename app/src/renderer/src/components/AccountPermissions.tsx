import { useEffect, useState } from 'react'
import type { PermissionSettings } from '../../../main/accounts/permissions'
import { api, errText } from '../api'

export function AccountPermissions({ id, provider }: { id: string; provider: 'claude' | 'codex' }) {
  const [settings, setSettings] = useState<PermissionSettings | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { void api.invoke('accounts.permissions', id).then(setSettings).catch(e => setMessage(errText(e))) }, [id])
  const modes = provider === 'claude' ? [['default', '기본 · 필요한 작업 확인'], ['acceptEdits', '파일 수정 허용'], ['plan', '계획만'], ['auto', '자동 판단'], ['bypassPermissions', '모두 허용'], ['dontAsk', '묻지 않고 거부']]
    : [['', 'Codex 기본값'], ['untrusted', '신뢰하는 명령만 허용'], ['on-request', 'AI가 요청할 때 확인'], ['never', '확인 없이 실행']]
  if (settings && !modes.some(([value]) => value === settings.mode)) modes.push([settings.mode, settings.mode === 'manual' ? '기본 · 필요한 작업 확인' : '사용자 세부 설정'])
  return <fieldset className="account-permissions"><legend>권한</legend>
    {settings && <><p className="config-path">{settings.file}</p>
      <label>권한 모드 <select aria-label="권한 모드" value={settings.mode} onChange={e => setSettings({ ...settings, mode: e.target.value })}>{modes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {provider === 'codex' && <label> 실행 범위 <select aria-label="실행 범위" value={settings.sandbox} onChange={e => setSettings({ ...settings, sandbox: e.target.value })}>
        <option value="">Codex 기본값</option><option value="read-only">읽기만</option><option value="workspace-write">프로젝트에서 수정</option><option value="danger-full-access">일반 실행 · 격리 없음</option>
      </select></label>}
      <p>원래 AI 설정에 저장되어 다른 프로그램에도 적용됩니다. 처음 바꾸기 전에 백업합니다. 실행 중인 대화에는 다시 열 때 적용됩니다.</p>
      <button disabled={busy} onClick={() => { setBusy(true); setMessage(''); void api.invoke('accounts.savePermissions', id, settings.mode, settings.sandbox).then(s => { setSettings(s); setMessage('저장했습니다.') }).catch(e => setMessage(errText(e))).finally(() => setBusy(false)) }}>권한 저장</button>
    </>}{message && <p role="status">{message}</p>}
  </fieldset>
}
