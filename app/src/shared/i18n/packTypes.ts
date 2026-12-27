import type { LanguagePacks, resources } from './resources'

export type BuiltinLanguage = keyof typeof resources

/** The running language and the added pack it needs. Main sends this to every window. */
export interface ActiveLanguage { code: string; packs: LanguagePacks }

export interface LanguageView {
  /** 'system' or a language code */
  setting: string
  selectedCode: string
  activeCode: string
  languages: { code: string; name: string; builtin: boolean; hasPack: boolean }[]
  /** The saved choice differs from the running language */
  restartNeeded: boolean
}

export type AddPackResult =
  | { status: 'added'; code: string; name: string; view: LanguageView }
  | { status: 'invalid'; problems: string[]; more: number }
