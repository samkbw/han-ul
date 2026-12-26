import { useEffect, useState } from 'react'
import type { AccountPrivacy, PrivacyKey } from '@shared/accountPrivacy'
import { api, errText } from '../api'

const trainingSettings = {
  claude: 'https://claude.ai/settings/data-privacy-controls',
  codex: 'https://chatgpt.com/settings/data-controls'
}
const labels: Record<PrivacyKey, string> = {
  analytics: '사용 통계 보내기',
  errorReporting: '오류 보고 허용',
  feedback: '피드백 기능'
}

export function AccountPrivacySettings({ id, provider, installed, loggedIn }: {
  id: string; provider: 'claude' | 'codex'; installed: boolean; loggedIn: boolean
}) {
  const [values, setValues] = useState<AccountPrivacy>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!installed) { setValues({}); return }
    if (saving) return
    let active = true
    let loading = false
    const refresh = async () => {
      if (loading) return
      loading = true
      const current = await api.invoke('accounts.privacy', id).catch(() => ({}))
      loading = false
      if (active) setValues(current)
    }
    void refresh()
    const timer = window.setInterval(() => { if (document.hasFocus()) void refresh() }, 15_000)
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [id, installed, saving])

  async function save(key: PrivacyKey, enabled: boolean) {
    setSaving(true)
    setError('')
    try { await api.invoke('accounts.savePrivacy', id, key, enabled) }
    catch (e) { setError(errText(e)) }
    finally { setSaving(false) }
  }

  return <>
    {installed && loggedIn && <div className="card-row">
      <span>AI 학습에 내 대화 쓰기</span>
      <button onClick={() => {
        setError('')
        void api.invoke('links.openWeb', trainingSettings[provider]).catch(e => setError(errText(e)))
      }}>{provider === 'claude' ? 'Claude 개인정보 설정' : 'ChatGPT 데이터 제어'} 열기</button>
    </div>}
    {installed && Object.keys(values).length > 0 && <div>
      <div className="card-row">
        {(Object.keys(labels) as PrivacyKey[]).map(key => {
          const value = values[key]
          return value === undefined ? null : <label key={key} className="inline">
            <input type="checkbox" ref={input => { if (input) input.indeterminate = value === 'mixed' }}
              checked={value !== false} disabled={saving}
              onChange={e => void save(key, e.target.checked)} />
            {labels[key]}
          </label>
        })}
      </div>
      <small className="muted">변경은 다음 {provider === 'claude' ? 'Claude' : 'Codex'} 실행부터 적용됩니다.</small>
    </div>}
    {error && <p role="alert" className="error-text">{error}</p>}
  </>
}
