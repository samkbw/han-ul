// 설정 › 규칙·권한: AI가 항상 볼 수 있게 허용한 사이트
import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import { api, errText } from '../api'

export function BrowserSites({ onError }: { onError: (message: string) => void }) {
  const [sites, setSites] = useState<string[] | null>(null)
  const run = (remove?: string) => void api.invoke('browser.sites', remove).then(setSites).catch(e => onError(errText(e)))
  const [siteDefault, setSiteDefault] = useState<'ask' | 'allow' | null>(null)
  const saveDefault = (value?: 'ask' | 'allow') => void api.invoke('browser.siteDefault', value).then(setSiteDefault).catch(e => onError(errText(e)))
  useEffect(() => { run(); saveDefault() }, [])
  return <div className="settings-card">
    <strong>{t('settings:aiBrowser')}</strong>
    <label className="inline">{t('settings:siteDefault')}{' '}<select className="select" value={siteDefault ?? 'ask'} disabled={!siteDefault} onChange={e => saveDefault(e.target.value as 'ask' | 'allow')}>
      <option value="ask">{t('settings:askFirst')}</option>
      <option value="allow">{t('settings:alwaysAllow')}</option>
    </select></label>
    <p className="muted">{t('settings:browserHint')}</p>
    <p className="muted">{t('settings:sitesHint')}</p>
    {sites?.length === 0 && <p className="muted">{t('settings:noSites')}</p>}
    {sites?.map(site => <div key={site} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <span>{site}</span><button type="button" className="small" onClick={() => run(site)}>{t('settings:clearSite')}</button>
    </div>)}
  </div>
}
