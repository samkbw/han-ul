// 머리줄(창 제목줄 대신): 앱 아이콘·이름 · (본창) 글자 메뉴·가운데 프로젝트 이름, (미니 창) 고정, 설정, 다른 창 열기 버튼, 창 버튼(본창: 최소화·최대화·닫기, 미니 창: 닫기)
// 끌면 창 이동, 빈 곳 더블클릭은 최대화/복원.
import { t } from '../../../shared/i18n'
import { useEffect, useState, type ReactNode, type MouseEvent } from 'react'
import { api } from '../api'
import type { ScreenMode } from '@shared/ipc-types'
import iconUrl from '../../../../build/icon.svg?url'

export function Header({ mode, pinned, showOther = true, onOther, onPin, onSettings, start, menu, title, aiPanel }: {
  mode: ScreenMode; pinned: boolean; onPin: (p: boolean) => void; onSettings: () => void
  /** 미니 창 [크게]는 본창, 본창 [미니]는 미니 창을 연다(이 창은 그대로) */ onOther: () => Promise<void>
  /** 미니 대화방 안에서는 [크게]를 숨긴다 */ showOther?: boolean
  /** 맨 왼쪽 */ start?: ReactNode
  /** 로고 옆(본창 글자 메뉴) */ menu?: ReactNode
  /** 가운데(본창 프로젝트 이름) */ title?: ReactNode
  aiPanel?: { open: boolean; waiting: boolean; onToggle: () => void }
}) {
  const [maximized, setMaximized] = useState(false)
  const [opening, setOpening] = useState(false)
  const [unread, setUnread] = useState({ total: 0, text: '' })
  useEffect(() => {
    if (mode !== 'advanced') return
    let revision = 0
    const load = () => {
      const current = ++revision
      void api.invoke('messenger.unreadBadge').then(value => {
        if (current === revision) setUnread(value)
      }).catch(e => console.error('[메신저] 안 읽음 배지 읽기 오류', e))
    }
    const off = api.onMessengerChanged(load)
    load()
    return () => { revision++; off() }
  }, [mode])
  const unreadText = mode === 'advanced' ? unread.text : ''
  const aiLabel = aiPanel?.open ? t('workspace:collapseAi') : aiPanel?.waiting ? t('workspace:openAiWaiting') : t('workspace:openAi')
  const openOther = async () => {
    if (opening) return
    setOpening(true)
    try { await onOther() } finally { setOpening(false) }
  }
  useEffect(() => {
    void api.invoke('window.maximized').then(setMaximized).catch(e => console.error('[창] 최대화 상태 읽기 오류', e))
    return api.onWindowFrame(setMaximized)
  }, [])
  const control = (action: 'minimize' | 'toggleMaximize' | 'close'): void => {
    console.info(`[창] ${action}`)
    void api.invoke('window.control', action).catch(e => console.error(`[창] ${action} 오류`, e))
  }
  const onDoubleClick = (e: MouseEvent): void => { if (mode === 'advanced' && !(e.target as HTMLElement).closest('button, input, select, textarea, a, [role="menu"]')) control('toggleMaximize') }
  return <header className="app-header" onDoubleClick={onDoubleClick}>
    {start}
    <span className="brand"><img src={iconUrl} alt="" width={20} height={20} /><span>{t('common:appName')}</span></span>
    {menu}
    {title}
    <span className="header-actions">
      {aiPanel && <button type="button" className={`icon-btn ai-panel-toggle${aiPanel.open ? ' on' : ''}`}
        aria-controls="advanced-ai-panel" aria-expanded={aiPanel.open} aria-label={aiLabel} title={aiLabel} onClick={aiPanel.onToggle}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2v4l5-4h5a2 2 0 0 0 2-2z" />
        </svg>
        AI{!aiPanel.open && aiPanel.waiting && <span className="ai-panel-waiting" aria-hidden="true" />}
      </button>}
      {mode === 'basic' && <button className={`icon-btn ${pinned ? 'on' : ''}`} aria-pressed={pinned} title={pinned ? t('workspace:pinnedOnTop') : t('workspace:pinOnTop')} onClick={() => onPin(!pinned)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="M9 3h6l-1 6 4 4H6l4-4-1-6zM12 13v8" /></svg>
      </button>}
      <button className="icon-btn" title={t('common:settings')} aria-label={t('common:settings')} onClick={onSettings}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
      </button>
    </span>
    {/* 다른 창 열기(2026-12-13 두 창 구조): 창 버튼 바로 왼쪽에 세로선으로 나눠 둔다 */}
    {showOther && <button className="mode-switch" title={opening ? t('workspace:openingWindow') : mode === 'basic' ? t('workspace:openAppHint') : t('main:openMini')}
      aria-label={unreadText ? t('workspace:miniUnread', { total: unread.total }) : undefined} aria-busy={opening} disabled={opening} onClick={openOther}>
      {opening ? <span className="spinner" aria-hidden="true" />
        : <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true">
          <rect x="0.5" y="0.5" width="11" height="11" rx="1.5" />
          {mode === 'advanced' && <rect x="6" y="6" width="4.5" height="4.5" rx="0.8" fill="currentColor" />}
        </svg>}
      {mode === 'basic' ? t('workspace:expand') : t('workspace:mini')}
      {unreadText && <span className="mode-switch-unread" aria-hidden="true">{unreadText}</span>}
    </button>}
    <span className="window-controls">
      {mode === 'advanced' && <><button className="win-btn" title={t('workspace:minimize')} aria-label={t('workspace:minimize')} onClick={() => control('minimize')}>
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 5h10" stroke="currentColor" /></svg>
      </button>
      <button className="win-btn" title={maximized ? t('workspace:restore') : t('workspace:maximize')} aria-label={maximized ? t('workspace:restore') : t('workspace:maximize')} onClick={() => control('toggleMaximize')}>
        {maximized
          ? <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor"><path d="M0.5 2.5h7v7h-7zM2.5 2.5V0.5h7v7h-2" /></svg>
          : <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor"><path d="M0.5 0.5h9v9h-9z" /></svg>}
      </button></>}
      <button className="win-btn close" title={mode === 'basic' ? t('workspace:closeMini') : t('common:close')} aria-label={t('common:close')} onClick={() => control('close')}>
        <svg width="10" height="10" viewBox="0 0 10 10" stroke="currentColor"><path d="M0 0l10 10M10 0L0 10" /></svg>
      </button>
    </span>
  </header>
}

/** 설정 창·방 창 머리줄: 한울 머리줄과 같은 모양으로 제목과 최소화·닫기만 */
export function FrameHeader({ title }: { title: string }) {
  const control = (action: 'minimize' | 'close'): void => {
    console.info(`[창] ${action}`)
    void api.invoke('window.control', action).catch(e => console.error(`[창] ${action} 오류`, e))
  }
  return <header className="app-header frame-header">
    <span className="brand"><img src={iconUrl} alt="" width={20} height={20} /><span title={title}>{title}</span></span>
    <span className="window-controls">
      <button className="win-btn" title={t('workspace:minimize')} aria-label={t('workspace:minimize')} onClick={() => control('minimize')}>
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 5h10" stroke="currentColor" /></svg>
      </button>
      <button className="win-btn close" title={t('common:close')} aria-label={t('common:close')} onClick={() => control('close')}>
        <svg width="10" height="10" viewBox="0 0 10 10" stroke="currentColor"><path d="M0 0l10 10M10 0L0 10" /></svg>
      </button>
    </span>
  </header>
}
