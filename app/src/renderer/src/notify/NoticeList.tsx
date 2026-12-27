// 한울 알림 창 화면: 앱과 같은 테마 변수로 카드를 그리고, 높이를 메인에 알려 창 크기를 맞춘다.
import { t } from '../../../shared/i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import iconUrl from '../../../../build/icon.svg?url'
import type { NoticeItem } from '@shared/notice'
import type { NoticeApi } from '../../../preload/notice'

const noticeApi = (window as unknown as { noticeApi: NoticeApi }).noticeApi
const NOTICE_SHOW_MS = 5_000

function NoticeCard({ item }: { item: NoticeItem }) {
  const [hover, setHover] = useState(false)
  useEffect(() => {
    if (hover) return
    const timer = setTimeout(() => noticeApi.close(item.id), NOTICE_SHOW_MS)
    return () => clearTimeout(timer)
  }, [hover, item.id])
  return <div className={`notice-card${item.urgent ? ' urgent' : ''}`} role="alert"
    onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onClick={() => noticeApi.click(item.id)}>
    <img className="notice-icon" src={iconUrl} alt="" width={28} height={28} />
    <div className="notice-text">
      <div className="notice-head"><span className="notice-app">{t('common:appName')}</span></div>
      <strong className="notice-title">{item.title}</strong>
      <p className="notice-body-text">{item.body}</p>
      {item.action && <button type="button" className="small notice-action" onClick={e => { e.stopPropagation(); noticeApi.click(item.id) }}>{item.action}</button>}
    </div>
    <button type="button" className="icon-btn notice-close" aria-label={t('common:closeNotice')} title={t('common:close')}
      onClick={e => { e.stopPropagation(); noticeApi.close(item.id) }}>×</button>
  </div>
}

export function NoticeList() {
  const [items, setItems] = useState<NoticeItem[]>([])
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    noticeApi.onItems((next, theme) => {
      document.documentElement.dataset.theme = theme
      setItems(next)
      // 실제로 적용된 테마와 카드 배경색(앱 로그에 남음)
      requestAnimationFrame(() => console.info(`[알림] 적용 theme=${document.documentElement.dataset.theme} bg=${getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()} card=${getComputedStyle(document.querySelector('.notice-card') ?? document.body).backgroundColor}`))
    })
    void noticeApi.theme().then(theme => { document.documentElement.dataset.theme = theme }).finally(() => noticeApi.ready())
  }, [])
  useLayoutEffect(() => {
    // 카드가 바뀔 때마다 실제 높이로 창을 맞춘다(그림자 여백 포함)
    noticeApi.height(items.length && root.current ? root.current.getBoundingClientRect().height : 0)
  }, [items])
  return <div ref={root} className="notice-stack">{items.map(item => <NoticeCard key={item.id} item={item} />)}</div>
}
