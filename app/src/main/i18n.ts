import { app } from 'electron'
import { initI18n } from '../shared/i18n'
import { resolveLanguage } from '../shared/i18n/language'
import type { DB } from './store/db'
import { getDisplayLanguage } from './store/settings'

export async function initStartupLanguage(): Promise<void> {
  await initI18n(resolveLanguage('system', app.getPreferredSystemLanguages()))
}

export async function initAppLanguage(db: DB): Promise<void> {
  const setting = getDisplayLanguage(db)
  const language = resolveLanguage(setting, setting === 'system' ? app.getPreferredSystemLanguages() : [])
  // Phase 5: remove this pin when the language selector and translations are ready.
  const pinnedLanguage: string | undefined = 'ko'
  await initI18n(pinnedLanguage ?? language)
}
