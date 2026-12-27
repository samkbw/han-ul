import { t } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { checkFavoriteDraft, type FavoriteProposal } from '../../shared/favorites'
import { logOpSync } from '../log'
import type { FavoritesRepository } from './repository'

export class FavoriteProposals {
  private pending = new Map<string, { conversationId: string; draft: FavoriteProposal }>()

  constructor(private repository: FavoritesRepository, private resolve: (id: string) => string) {}

  propose(conversationId: string, input: unknown): void {
    logOpSync('favorites', '즐겨찾기 초안 만들기', () => {
      const draft = { ...checkFavoriteDraft(input), id: randomUUID() }
      this.pending.set(draft.id, { conversationId, draft })
    })
  }

  list(conversationId: string): FavoriteProposal[] {
    const current = this.resolve(conversationId)
    return [...this.pending.values()].filter(item => this.resolve(item.conversationId) === current).map(item => item.draft)
  }

  decide(conversationId: string, id: string, save: boolean): void {
    logOpSync('favorites', save ? '즐겨찾기 초안 확인' : '즐겨찾기 초안 취소', () => {
      const item = this.pending.get(id)
      const current = this.resolve(conversationId)
      if (!item || this.resolve(item.conversationId) !== current) throw new Error(t('main:favoriteDraftMissing'))
      if (save === true) this.repository.add(item.draft, current)
      this.pending.delete(id)
    })
  }
}
