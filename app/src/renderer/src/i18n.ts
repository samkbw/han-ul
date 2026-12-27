import { initReactI18next } from 'react-i18next'
import { i18n, initI18n, t } from '../../shared/i18n'
import type { ActiveLanguage } from '../../shared/i18n/packTypes'
import type { NoticeApi } from '../../preload/notice'

declare global {
  interface Window {
    noticeApi?: NoticeApi
  }
}

/** The update window has no preload, so its text arrives in the address. */
export function languageFromAddress(search: string): ActiveLanguage {
  const query = new URLSearchParams(search)
  const code = query.get('lang') ?? 'en', pack = query.get('pack')
  return { code, packs: pack ? { [code]: JSON.parse(pack) } : {} }
}

export async function startRenderer(render: () => void): Promise<void> {
  try {
    const bridge = window.api ?? window.noticeApi
    const { code, packs } = bridge ? await bridge.displayLanguage() : languageFromAddress(location.search)
    i18n.use(initReactI18next)
    await initI18n(code, packs)
    document.documentElement.lang = i18n.language
    const page = location.pathname.split('/').pop()
    if (page === 'index.html') document.title = t('common:appName')
    if (page === 'schedule-detail.html') document.title = t('schedule:detail')
    if (page === 'update.html') document.title = t('update:windowTitle')
    if (page === 'notice.html') document.title = t('notify:windowTitle')
    render()
  } catch (error) {
    console.error('[i18n] startup failed', error)
  }
}
