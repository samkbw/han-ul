// 사용자가 바꾼 단축키 저장
import { cleanKeys, type ShortcutKeys } from '../../shared/shortcuts'
import { readSetting, saveSetting } from './settings'

type Db = Parameters<typeof readSetting>[0]

export function readShortcutKeys(db: Db): ShortcutKeys {
  try { return cleanKeys(JSON.parse(readSetting(db, 'shortcuts') ?? '{}')) }
  catch (error) { console.error('[설정] 단축키 읽기 오류', error); return {} }
}

export function saveShortcutKeys(db: Db, keys: ShortcutKeys): ShortcutKeys {
  const next = cleanKeys(keys)
  saveSetting(db, 'shortcuts', JSON.stringify(next))
  return next
}
