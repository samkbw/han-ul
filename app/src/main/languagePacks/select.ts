import type { ActiveLanguage } from '../../shared/i18n/packTypes'
import { resolveLanguage } from '../../shared/i18n/language'
import { resources } from '../../shared/i18n/resources'
import type { DB } from '../store/db'
import { getDisplayLanguage } from '../store/settings'
import { readPack } from './storage'

/** The language the saved setting gives at startup, with its installed pack */
export function selectLanguage(db: DB, dir: string, preferred: readonly string[]): ActiveLanguage {
  const setting = getDisplayLanguage(db)
  const requested = setting === 'system' ? resolveLanguage(setting, preferred) : setting
  const pack = readPack(dir, requested)
  const packs = pack ? { [pack.code]: pack.messages } : {}
  return { code: resolveLanguage(requested, preferred, { ...packs, ...resources }), packs }
}
