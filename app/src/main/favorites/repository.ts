import { t } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { favoriteTitle, type Favorite, type FavoriteDraft } from '../../shared/favorites'
import { logOpSync } from '../log'
import type { DB } from '../store/db'

export class FavoritesRepository {
  constructor(private db: DB) {}

  list(): Favorite[] {
    return logOpSync('favorites', '즐겨찾기 목록 읽기', () => {
      const rows = this.db.prepare(`SELECT id,title,form,content,skill,conversation_id AS conversationId,
        created_at AS createdAt,position FROM favorites ORDER BY position`).all() as (Omit<Favorite, 'skill'> & { skill: number })[]
      return rows.map(row => ({ ...row, skill: row.skill === 1 }))
    })
  }

  add(draft: FavoriteDraft, conversationId: string): void {
    logOpSync('favorites', '즐겨찾기 저장', () => {
      this.db.prepare(`INSERT INTO favorites(id,title,form,content,skill,conversation_id,created_at,position)
        VALUES(?,?,?,?,?,?,?,(SELECT COALESCE(MAX(position),0)+1 FROM favorites))`)
        .run(randomUUID(), draft.title, draft.form, draft.content, Number(draft.skill), conversationId, Date.now())
    })
  }

  rename(id: string, title: unknown): void {
    logOpSync('favorites', '즐겨찾기 이름 변경', () => {
      const result = this.db.prepare('UPDATE favorites SET title=? WHERE id=?').run(favoriteTitle(title), id)
      if (!result.changes) throw new Error(t('main:favoriteMissing'))
    })
  }

  remove(id: string): void {
    logOpSync('favorites', '즐겨찾기 삭제', () => { this.db.prepare('DELETE FROM favorites WHERE id=?').run(id) })
  }
}
