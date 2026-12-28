// 브라우저 칸에 탭이 하나도 없을 때: 새 탭 첫 화면과 같은 모양으로 주소를 받아 연다
import { t } from '../../../shared/i18n'
import { useState } from 'react'
import { addressOrSearch } from '@shared/browserUrl'
import { errText } from '../api'
import { BookmarkBar, useBookmarks } from './Bookmarks'
import { BrowserIcon } from './browserIcons'
import './browser.css'

export function EmptyBrowser({ onOpen }: { onOpen: (url: string) => void }) {
  const [address, setAddress] = useState('')
  const [error, setError] = useState('')
  const bookmarks = useBookmarks(true, setError)
  return <div className="browser-tab" style={{ width: '100%' }}>
    {!!bookmarks.items.length && <BookmarkBar {...bookmarks} go={onOpen} open={onOpen} />}
    <form className="browser-empty-start" onSubmit={e => {
    e.preventDefault()
    if (!address.trim()) return
    try { onOpen(addressOrSearch(address)); console.info('[브라우저] 빈 칸에서 열기') }
    catch (err) { setError(errText(err)) }
  }}>
    <BrowserIcon name="globe" />
    <strong>{t('workspace:enterUrlPrompt')}</strong>
    <label className="browser-address"><input aria-label={t('workspace:newBrowserUrl')} value={address} placeholder={t('workspace:urlExample')} spellCheck={false}
      onChange={e => { setAddress(e.target.value); setError('') }} /></label>
    {error && <p role="alert" className="error-text">{error}</p>}
  </form></div>
}
