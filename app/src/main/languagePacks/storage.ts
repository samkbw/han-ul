// Added packs live in the app data folder, one file per language.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '../log'
import { MAX_PACK_BYTES, checkPack, isBuiltin, packCode, type LanguagePack } from './validate'

export const PACK_FOLDER = 'language-packs'
/** Error code only. File system messages contain the user's folder names. */
export const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.name : 'unknown')

/** The prefix avoids Windows device names, because "con" and "aux" are also language codes. */
function packFile(dir: string, code: string): string {
  if (packCode(code) !== code || isBuiltin(code)) throw new RangeError('Invalid language pack code')
  return join(dir, `pack-${code}.json`)
}

/** Reads at most the size limit, so a huge file is rejected without loading it. */
export function readPackBytes(file: string): Uint8Array {
  return statSync(file).size > MAX_PACK_BYTES ? new Uint8Array(MAX_PACK_BYTES + 1) : readFileSync(file)
}

/** Messages that no longer match this version of Han-ul are left out and appear in English. */
export function readPack(dir: string, code: string): LanguagePack | undefined {
  if (packCode(code) !== code || isBuiltin(code)) return undefined
  try {
    const { pack, problems } = checkPack(readPackBytes(packFile(dir, code)))
    if (problems.length) log.warn('i18n', `language pack ${code}: ${problems.length} entries not used`)
    if (pack?.code === code) return pack
    log.error('i18n', `language pack ${code}: unusable file`)
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') log.error('i18n', `language pack ${code} read: ${errorCode(error)}`)
  }
  return undefined
}

export function listPacks(dir: string): LanguagePack[] {
  let files: string[]
  try { files = readdirSync(dir) } catch (error) {
    if (errorCode(error) !== 'ENOENT') log.error('i18n', `language pack list: ${errorCode(error)}`)
    return []
  }
  return files.flatMap(file => {
    const code = /^pack-([A-Za-z0-9-]+)\.json$/.exec(file)?.[1]
    return (code && readPack(dir, code)) || []
  })
}

export function savePack(dir: string, pack: LanguagePack): void {
  const file = packFile(dir, pack.code)
  mkdirSync(dir, { recursive: true })
  writeFileSync(file + '.tmp', JSON.stringify(pack, null, 2) + '\n', 'utf8')
  renameSync(file + '.tmp', file)
}

export function deletePack(dir: string, code: string): void {
  rmSync(packFile(dir, code))
}
