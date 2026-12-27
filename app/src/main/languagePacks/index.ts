// Settings > General > Display language: choose a language, and create, add or remove language packs.
import { writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { activeLanguage, t } from '../../shared/i18n'
import type { AddPackResult, LanguageView } from '../../shared/i18n/packTypes'
import { resources } from '../../shared/i18n/resources'
import type { ConfirmAsk } from '../confirm'
import { log } from '../log'
import type { DB } from '../store/db'
import { getDisplayLanguage, setDisplayLanguage } from '../store/settings'
import { selectLanguage } from './select'
import { deletePack, errorCode, listPacks, readPack, readPackBytes, savePack } from './storage'
import { packTemplate } from './template'
import { checkPack, isBuiltin } from './validate'

const SHOWN_PROBLEMS = 20
const BUILTIN_NAMES: Record<keyof typeof resources, string> = { en: 'English', ko: '한국어' }

export interface LanguagePackDeps {
  db: DB
  dir: string
  preferred(): readonly string[]
  openFile(): Promise<string | null>
  saveFile(defaultName: string): Promise<string | null>
  confirm: ConfirmAsk
  changed(): void
}

/** Logs start, end and errors without file paths, and shows an error without them. */
function fileStep<T>(name: string, message: (code: string) => string, run: () => T): T {
  const started = performance.now()
  log.info('i18n', `${name} start`)
  try {
    const result = run()
    log.info('i18n', `${name} done ${Math.round(performance.now() - started)}ms`)
    return result
  } catch (error) {
    log.error('i18n', `${name} error ${Math.round(performance.now() - started)}ms: ${errorCode(error)}`)
    throw new Error(message(errorCode(error)))
  }
}
const readFailed = (code: string): string => t('settings:packReadFailed', { code })
const writeFailed = (code: string): string => t('settings:packWriteFailed', { code })

export function createLanguagePacks({ db, dir, preferred, openFile, saveFile, confirm, changed }: LanguagePackDeps) {
  const view = (): LanguageView => {
    const selected = selectLanguage(db, dir, preferred())
    return {
      // A pack file that is gone or unusable runs as English, so show that
      setting: getDisplayLanguage(db) === 'system' ? 'system' : selected.code,
      languages: [
        ...Object.entries(BUILTIN_NAMES).map(([code, name]) => ({ code, name, builtin: true })),
        ...listPacks(dir).map(({ code, name }) => ({ code, name, builtin: false }))
      ],
      restartNeeded: !isDeepStrictEqual(selected, activeLanguage())
    }
  }
  return {
    view,
    setLanguage(setting: string): LanguageView {
      if (setting !== 'system' && !(typeof setting === 'string' && (isBuiltin(setting) || readPack(dir, setting)))) throw new Error(t('settings:packMissing'))
      setDisplayLanguage(db, setting)
      log.info('i18n', `display language saved ${setting}`)
      changed()
      return view()
    },
    /** false when the save window is canceled */
    async createTemplate(): Promise<boolean> {
      const file = await saveFile('han-ul-language-pack.json')
      if (!file) return false
      fileStep('language pack sample', writeFailed, () => writeFileSync(file, packTemplate(), 'utf8'))
      return true
    },
    /** null when canceled */
    async add(): Promise<AddPackResult | null> {
      const file = await openFile()
      if (!file) return null
      const { pack, problems } = fileStep('language pack check', readFailed, () => checkPack(readPackBytes(file)))
      if (!pack || problems.length) {
        log.warn('i18n', `language pack rejected: ${problems.length} problems`)
        return { status: 'invalid', problems: problems.slice(0, SHOWN_PROBLEMS), more: Math.max(0, problems.length - SHOWN_PROBLEMS) }
      }
      const current = readPack(dir, pack.code)
      if (current && !await confirm({
        title: t('settings:replacePackTitle', { name: current.name }),
        message: t('settings:replacePackMessage', { code: pack.code }),
        confirmLabel: t('settings:replacePack'), cancelLabel: t('common:cancel')
      })) return null
      fileStep(`language pack save ${pack.code}`, writeFailed, () => savePack(dir, pack))
      changed()
      return { status: 'added', code: pack.code, name: pack.name, view: view() }
    },
    remove(code: string): LanguageView {
      if (!readPack(dir, code)) throw new Error(t('settings:packMissing'))
      fileStep(`language pack remove ${code}`, writeFailed, () => deletePack(dir, code))
      if (getDisplayLanguage(db) === code) {
        setDisplayLanguage(db, 'system')
        log.info('i18n', 'display language back to system')
      }
      changed()
      return view()
    }
  }
}
