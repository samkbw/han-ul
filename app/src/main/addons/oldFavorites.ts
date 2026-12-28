import type { DB } from '../store/db'
import type { OldFavorite } from './repository'

/** 애드온 전에 임시로 쓰던 즐겨찾기. 표는 지우지 않고 읽기만 한다 */
export function readOldFavorites(db: DB): OldFavorite[] {
  const rows = db.prepare('SELECT id,title,form,content,skill FROM favorites ORDER BY position').all() as (Omit<OldFavorite, 'skill'> & { skill: number })[]
  return rows.map(row => ({ ...row, skill: row.skill === 1 }))
}
