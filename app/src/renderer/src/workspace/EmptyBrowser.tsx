// 브라우저 칸에 탭이 하나도 없을 때: 새 탭 첫 화면과 같은 모양으로 주소를 받아 연다
import { useState } from 'react'
import { browserUrl } from '@shared/browserUrl'
import { errText } from '../api'
import { BrowserIcon } from './browserIcons'
import './browser.css'

export function EmptyBrowser({ onOpen }: { onOpen: (url: string) => void }) {
  const [address, setAddress] = useState('')
  const [error, setError] = useState('')
  return <form className="browser-empty-start" onSubmit={e => {
    e.preventDefault()
    if (!address.trim()) return
    try { onOpen(browserUrl(address)); console.info('[브라우저] 빈 칸에서 열기') }
    catch (err) { setError(errText(err)) }
  }}>
    <BrowserIcon name="globe" />
    <strong>웹 주소를 입력하세요</strong>
    <label className="browser-address"><input aria-label="새 브라우저 주소" value={address} placeholder="예: localhost:3000 · example.com" spellCheck={false}
      onChange={e => { setAddress(e.target.value); setError('') }} /></label>
    {error && <p role="alert" className="error-text">{error}</p>}
  </form>
}
