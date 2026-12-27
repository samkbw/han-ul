import type { ActiveLanguage } from '../../shared/i18n/packTypes'
import { resolveLanguage } from '../../shared/i18n/language'
import { resources } from '../../shared/i18n/resources'
import type { DB } from '../store/db'
import { getDisplayLanguage } from '../store/settings'
import { readPack } from './storage'

/** The language the saved setting gives at startup, with its pack when it is an added one */
export function selectLanguage(db: DB, dir: string, preferred: readonly string[]): ActiveLanguage {
  const setting = getDisplayLanguage(db)
  const pack = setting === 'system' ? undefined : readPack(dir, setting)
  const packs = pack ? { [pack.code]: pack.messages } : {}
  return { code: resolveLanguage(setting, preferred, { ...packs, ...resources }), packs }
}
