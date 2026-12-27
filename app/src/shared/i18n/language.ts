import { resources, type LanguagePacks } from './resources'

export function registeredLanguage(code: string | null, packs: LanguagePacks = resources): string {
  return code && Object.hasOwn(packs, code) ? code : 'en'
}

export function resolveLanguage(setting: string, preferred: readonly string[], packs: LanguagePacks = resources): string {
  if (setting === 'system') return /^ko(?:-|$)/i.test(preferred[0] ?? '') ? 'ko' : 'en'
  return registeredLanguage(setting, packs)
}
