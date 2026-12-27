import { initReactI18next } from 'react-i18next'
import { i18n, initI18n, t } from '../../shared/i18n'
import type { NoticeApi } from '../../preload/notice'

declare global {
  interface Window {
    noticeApi?: NoticeApi
  }
}

export async function startRenderer(render: () => void): Promise<void> {
  try {
    const bridge = window.api ?? window.noticeApi
    const language = bridge ? await bridge.displayLanguage() : new URLSearchParams(location.search).get('lang')
    i18n.use(initReactI18next)
    await initI18n(language)
    document.documentElement.lang = i18n.language
    const page = location.pathname.split('/').pop()
    if (page === 'schedule-detail.html') document.title = t('schedule:detail')
    if (page === 'update.html') document.title = t('update:windowTitle')
    if (page === 'notice.html') document.title = t('notify:windowTitle')
    render()
  } catch (error) {
    console.error('[i18n] startup failed', error)
  }
}
