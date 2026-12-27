import { app } from 'electron'
import { join } from 'node:path'
import { i18n, initI18n } from '../shared/i18n'
import { resolveLanguage } from '../shared/i18n/language'
import { selectLanguage } from './languagePacks/select'
import { PACK_FOLDER } from './languagePacks/storage'
import { log } from './log'
import type { DB } from './store/db'

export const languagePackDir = (): string => join(app.getPath('userData'), PACK_FOLDER)

export async function initStartupLanguage(): Promise<void> {
  await initI18n(resolveLanguage('system', app.getPreferredSystemLanguages()))
}

export async function initAppLanguage(db: DB): Promise<void> {
  const started = performance.now()
  const { code, packs } = selectLanguage(db, languagePackDir(), app.getPreferredSystemLanguages())
  await initI18n(code, packs)
  log.info('i18n', `display language ${i18n.language}${Object.keys(packs).length ? ' (added pack)' : ''} ${Math.round(performance.now() - started)}ms`)
}
