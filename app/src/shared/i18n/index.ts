import { createInstance } from 'i18next'
import { resources, type LanguagePacks } from './resources'
import { registeredLanguage } from './language'
import type { ActiveLanguage } from './packTypes'

export const i18n = createInstance()
export const t = i18n.t
let extraPacks: LanguagePacks = {}

/** What another window or process needs to show the same text */
export const activeLanguage = (): ActiveLanguage => ({ code: i18n.language, packs: extraPacks })

export async function initI18n(code: string | null, extra: LanguagePacks = {}): Promise<void> {
  const packs: LanguagePacks = { ...resources, ...extra }
  for (const [language, defaults] of Object.entries(resources)) {
    const overrides = extra[language]
    if (!overrides) continue
    packs[language] = Object.fromEntries(Object.entries(defaults).map(([group, entries]) => [
      group, { ...entries, ...overrides[group] }
    ]))
  }
  extraPacks = extra
  await i18n.init({
    resources: packs,
    lng: registeredLanguage(code, packs),
    fallbackLng: 'en',
    supportedLngs: Object.keys(packs),
    load: 'currentOnly',
    ns: Object.keys(resources.en),
    defaultNS: 'common',
    keySeparator: false,
    returnEmptyString: false,
    interpolation: { escapeValue: false }
  })
}
