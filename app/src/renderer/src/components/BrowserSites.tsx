// 설정 › 규칙·권한: AI가 항상 볼 수 있게 허용한 사이트
import { useEffect, useState } from 'react'
import { api, errText } from '../api'

export function BrowserSites({ onError }: { onError: (message: string) => void }) {
  const [sites, setSites] = useState<string[] | null>(null)
  const run = (remove?: string) => void api.invoke('browser.sites', remove).then(setSites).catch(e => onError(errText(e)))
  const [siteDefault, setSiteDefault] = useState<'ask' | 'allow' | null>(null)
  const saveDefault = (value?: 'ask' | 'allow') => void api.invoke('browser.siteDefault', value).then(setSiteDefault).catch(e => onError(errText(e)))
  useEffect(() => { run(); saveDefault() }, [])
  return <div className="settings-card">
    <strong>AI 브라우저</strong>
    <label className="inline">새 사이트 기본 권한 <select className="select" value={siteDefault ?? 'ask'} disabled={!siteDefault} onChange={e => saveDefault(e.target.value as 'ask' | 'allow')}>
      <option value="ask">처음에 묻기</option>
      <option value="allow">항상 허용</option>
    </select></label>
    <p className="muted">한울 AI 브라우저(리드·팀원 Claude·Codex 공통)에만 적용되고 Claude in Chrome과는 별도입니다. 항상 허용으로 통과한 사이트는 아래 목록에 적지 않으며, 다시 묻기로 바꾸면 직접 허용한 사이트만 남습니다. 비밀번호 입력·파일 고르기는 계속 사용자가 합니다.</p>
    <p className="muted">AI가 묻지 않고 쓸 수 있는 사이트입니다. 내 PC의 개발 서버(localhost)는 늘 쓸 수 있습니다.</p>
    {sites?.length === 0 && <p className="muted">항상 허용한 사이트가 없습니다.</p>}
    {sites?.map(site => <div key={site} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <span>{site}</span><button type="button" className="small" onClick={() => run(site)}>지우기</button>
    </div>)}
  </div>
}
