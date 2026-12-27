// Checks a language pack file. Packs are data only: JSON text, never code.
import { t } from '../../shared/i18n'
import { formatNumber } from '../../shared/i18n/format'
import { resources, type Messages } from '../../shared/i18n/resources'

export const MAX_PACK_BYTES = 2 * 1024 * 1024
const MAX_NAME = 40
const PLURAL = /_(zero|one|two|few|many|other)$/
const english: Messages = resources.en

export interface LanguagePack { code: string; name: string; messages: Messages }
/** pack holds the usable messages when the code and name are valid, even if other entries have problems */
export interface PackCheck { pack?: LanguagePack; problems: string[] }

export const isBuiltin = (code: string): boolean => Object.hasOwn(resources, code)

/** Canonical BCP 47 code, or undefined. Only letters, digits and hyphens can pass. */
export function packCode(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 35) return undefined
  try {
    const [code] = Intl.getCanonicalLocales(value.trim())
    return /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(code) ? code : undefined
  } catch { return undefined }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const clip = (value: string): string => value.length > 80 ? value.slice(0, 80) + '…' : value

function placeholders(text: string): string[] {
  const found = [...text.matchAll(/{{([^{}]*)}}/g)].map(match => `{{${match[1].trim()}}}`)
  // Unfinished braces and i18next nesting count as differences too
  const rest = text.replace(/{{[^{}]*}}/g, '')
  return [...new Set([...found, ...rest.match(/{{|}}|\$t\(/g) ?? []])].sort()
}

function tags(text: string): string[] {
  return (text.match(/<\/?[A-Za-z][^<>]*>/g) ?? []).sort()
}

/** Each closing tag must close the tag opened last */
function balanced(text: string): boolean {
  const open: string[] = []
  for (const [, close, name, self] of text.matchAll(/<(\/?)([A-Za-z][\w-]*)[^<>]*?(\/?)>/g)) {
    if (self) continue
    if (!close) open.push(name)
    else if (open.pop() !== name) return false
  }
  return !open.length
}

const same = (left: string[], right: string[]): boolean => left.join('\n') === right.join('\n')

/** The English text a key is compared with. Plural keys may use the categories of the pack's language. */
function englishText(group: Record<string, string>, key: string, categories: readonly string[]): string | undefined {
  if (Object.hasOwn(group, key)) return group[key]
  const suffix = PLURAL.exec(key)?.[1]
  if (!suffix || !categories.includes(suffix)) return undefined
  const other = key.replace(PLURAL, '_other')
  return Object.hasOwn(group, other) ? group[other] : undefined
}

export function checkPack(bytes: Uint8Array): PackCheck {
  if (bytes.byteLength > MAX_PACK_BYTES) return { problems: [t('settings:packTooLarge', { size: formatNumber(MAX_PACK_BYTES / 1024 / 1024) })] }
  let data: unknown
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { return { problems: [t('settings:packBadJson')] } }
  if (!isObject(data)) return { problems: [t('settings:packBadJson')] }

  const problems: string[] = []
  for (const field of Object.keys(data)) {
    if (!['instructions', 'code', 'name', 'messages'].includes(field)) problems.push(t('settings:packUnknownField', { field: clip(field) }))
  }
  const code = packCode(data.code)
  if (!code) problems.push(t('settings:packBadCode'))
  else if (isBuiltin(code)) problems.push(t('settings:packBuiltin', { code }))
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  const validName = !!name && name.length <= MAX_NAME && !/\p{C}/u.test(name)
  if (!validName) problems.push(t('settings:packBadName', { max: MAX_NAME }))
  if (!isObject(data.messages)) return { problems: [...problems, t('settings:packNoMessages')] }

  const categories: readonly string[] = code ? new Intl.PluralRules(code).resolvedOptions().pluralCategories : []
  const messages: Messages = {}
  for (const [group, entries] of Object.entries(data.messages)) {
    if (!Object.hasOwn(english, group)) { problems.push(t('settings:packUnknownGroup', { group: clip(group) })); continue }
    if (!isObject(entries)) { problems.push(t('settings:packBadGroup', { group })); continue }
    const accepted: Record<string, string> = {}
    for (const [key, text] of Object.entries(entries)) {
      const label = `${group}:${clip(key)}`
      const source = englishText(english[group], key, categories)
      if (source === undefined) problems.push(t('settings:packUnknownKey', { key: label }))
      else if (typeof text !== 'string') problems.push(t('settings:packNotText', { key: label }))
      else if (!text.trim()) continue // Not translated yet, so English is shown
      else if (!same(placeholders(text), placeholders(source))) problems.push(t('settings:packPlaceholders', { key: label, expected: placeholders(source).join(' ') || '-' }))
      else if (!same(tags(text), tags(source)) || !balanced(text)) problems.push(t('settings:packTags', { key: label, expected: tags(source).join(' ') || '-' }))
      else accepted[key] = text
    }
    messages[group] = accepted
  }
  return { pack: code && !isBuiltin(code) && validName ? { code, name, messages } : undefined, problems }
}
