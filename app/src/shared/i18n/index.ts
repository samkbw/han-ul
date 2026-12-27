import { createInstance } from 'i18next'
import { resources, type LanguagePacks } from './resources'
import { registeredLanguage } from './language'

export const i18n = createInstance()
export const t = i18n.t

export async function initI18n(code: string | null, extra: LanguagePacks = {}): Promise<void> {
  const packs = { ...extra, ...resources }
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
