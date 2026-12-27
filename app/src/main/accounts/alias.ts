// 계정 별칭: 앞뒤 공백을 빼고, 대소문자를 무시해 모든 계정에서 같은 이름을 막는다.
// 별칭은 accounts.name 칼럼을 그대로 쓴다(기존 사용자 지정 이름 보존).
import { t } from '../../shared/i18n'
import type { DB } from '../store/db'
import type { Provider } from '../adapters/types'

export const ALIAS_MAX = 30

/** 저장·비교에 쓸 별칭. 앞뒤 공백을 빼고 길이·빈 값을 확인한다 */
export function cleanAlias(input: unknown): string {
  const alias = typeof input === 'string' ? input.trim() : ''
  if (!alias) throw new Error(t('main:enterAlias'))
  if (alias.length > ALIAS_MAX) throw new Error(t('main:aliasLimit', { max: ALIAS_MAX }))
  return alias
}

/** 중복 비교 키: 앞뒤 공백 제거 + 소문자 */
export function aliasKey(alias: string): string {
  return alias.trim().toLowerCase()
}

/** 다른 계정이 이미 쓰는 별칭이면 던진다. exceptId는 자기 자신(이름 바꾸기) 제외용 */
export function assertAliasFree(db: DB, alias: string, exceptId?: string): void {
  const key = aliasKey(alias)
  const rows = db.prepare('SELECT id, name FROM accounts').all() as { id: string; name: string }[]
  if (rows.some(r => r.id !== exceptId && aliasKey(r.name) === key)) throw new Error(t('main:aliasTaken'))
}

/** 기본 이름(base)이 비어 있으면 그대로, 쓰는 중이면 ' 2', ' 3'…을 붙여 빈 이름을 고른다 */
export function freeAlias(db: DB, base: string, exceptId?: string): string {
  const rows = db.prepare('SELECT id, name FROM accounts').all() as { id: string; name: string }[]
  const taken = new Set(rows.filter(r => r.id !== exceptId).map(r => aliasKey(r.name)))
  let alias = base, n = 2
  while (taken.has(aliasKey(alias))) alias = `${base} ${n++}`
  return alias
}

/** 추가 계정 기본 이름(별칭을 안 넣었을 때): 'Claude 추가 계정', 쓰는 중이면 번호를 붙인다 */
export function addedAccountAlias(db: DB, provider: Provider): string {
  return freeAlias(db, t('main:addedAccount', { provider: provider === 'claude' ? 'Claude' : 'Codex' }))
}
