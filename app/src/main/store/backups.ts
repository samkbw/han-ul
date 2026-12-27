import { readdirSync, statSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { log } from '../log'

export const KEEP_BACKUPS = 5

/** Keep only the newest `keep` files in `dir` whose names match `isBackup` (Han-ul-made backups of one kind); delete older ones. Never throws. */
export function pruneBackups(dir: string, isBackup: (name: string) => boolean, scope: string, keep = KEEP_BACKUPS): string[] {
  const started = Date.now(), removed: string[] = []
  try {
    const files = readdirSync(dir).filter(isBackup).map(name => {
      const file = path.join(dir, name)
      return { file, time: statSync(file).mtimeMs, name }
    }).sort((a, b) => b.time - a.time || b.name.localeCompare(a.name, 'en'))
    for (const old of files.slice(keep)) {
      try { unlinkSync(old.file); removed.push(old.file) }
      catch (error) { log.warn(scope, `backup prune: could not delete ${old.file}: ${error}`) }
    }
    if (removed.length) log.info(scope, `backup prune: deleted ${removed.length} old backups in ${dir} (kept ${keep}) in ${Date.now() - started}ms`)
  } catch (error) { log.warn(scope, `backup prune failed in ${dir}: ${error}`) }
  return removed
}
