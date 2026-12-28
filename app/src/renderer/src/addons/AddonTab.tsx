// 가운데 탭의 애드온 화면. 전용 세션·window.hanul은 본체의 will-attach-webview가 붙인다.
import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import { api, errText } from '../api'
import { addonRequest, readAddons, useAddonData } from './requests'
import './addons.css'

type Page = { url: string; partition: string }

export function AddonTab({ id }: { id: string }) {
  const { data, error: listError } = useAddonData(readAddons)
  const revision = data?.items.find(item => item.id === id)?.revision
  const [opened, setOpened] = useState<{ revision: string; page: Page | null; error?: string }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!revision) return
    let active = true
    setOpened(undefined)
    void addonRequest('탭 열기', () => api.invoke('addons.openPage', id))
      .then(page => { if (active) setOpened({ revision, page }) })
      .catch(e => { if (active) setOpened({ revision, page: null, error: errText(e) }) })
    return () => { active = false }
  }, [id, revision, attempt])

  if (data && !revision) return <div className="empty" role="status">{t('main:addonMissing')}</div>
  if (opened?.page) return <webview key={`${opened.revision}:${attempt}`} className="addon-view" src={opened.page.url} partition={opened.page.partition} />
  if (!opened) return listError ? <div className="empty error-text" role="alert">{listError}</div> : <div className="addon-view" />
  return <div className="empty addon-closed">
    {opened.error ? <p className="error-text" role="alert">{opened.error}</p> : <p>{t('workspace:addonNotAllowed')}</p>}
    <button className="small" onClick={() => setAttempt(value => value + 1)}>{t('workspace:addonOpen')}</button>
  </div>
}
