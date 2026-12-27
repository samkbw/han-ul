import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import { favoriteAction, type Favorite } from '../../../shared/favorites'
import type { Provider } from '@shared/ipc-types'
import { api, errText } from '../api'

export async function favoriteRequest<T>(label: string, work: () => T | Promise<T>): Promise<T> {
  const started = performance.now()
  console.info(`[즐겨찾기] ${label} 시작`)
  try {
    const value = await work()
    console.info(`[즐겨찾기] ${label} 완료 ${Math.round(performance.now() - started)}ms`)
    return value
  } catch (error) {
    console.info(`[즐겨찾기] ${label} 오류 ${Math.round(performance.now() - started)}ms`, error)
    throw error
  }
}

export function useFavoriteItems<T>(read: () => Promise<T[]>) {
  const [items, setItems] = useState<T[]>([])
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let active = true
    let latest = 0
    const refresh = () => {
      const request = ++latest
      void favoriteRequest('목록 읽기', read).then(items => {
        if (active && request === latest) { setItems(items); setError(''); setLoaded(true) }
      }).catch(e => { if (active && request === latest) setError(errText(e)) })
    }
    const off = api.onFavoritesChanged(refresh)
    refresh()
    return () => { active = false; off() }
  }, [read])
  return { items, error, loaded }
}

export const readFavorites = () => api.invoke('favorites.list')

export async function executeFavorite(item: Favorite, { provider, projectId, accountId, onInput, preserveSkillSpacing }: {
  provider?: Provider; projectId?: string | null; accountId?: string; onInput: (text: string) => void
  preserveSkillSpacing?: boolean
}): Promise<void> {
  await favoriteRequest('실행 열기', async () => {
    const action = favoriteAction(item)
    switch (action.type) {
      case 'link': return api.invoke('links.openWeb', action.content)
      case 'file':
        if (!projectId) throw new Error(t('workspace:favoriteNeedsFolder'))
        return api.invoke('fs.openExternal', projectId, action.content, true)
      case 'app': throw new Error(t('workspace:miniAppUnavailable'))
      case 'input': {
        if (!action.skill) return onInput(action.content)
        if (!provider || !projectId) throw new Error(t('workspace:skillNeedsChat'))
        const commands = await api.invoke('commands.list', provider, projectId, accountId)
        const command = commands.find(command => command.name === action.content &&
          (command.source === 'claude-command' || command.source === 'codex-skill'))
        if (!command?.insert) throw new Error(t('workspace:skillMissing'))
        // 일반 모드에서는 명령 뒤 공백을 유지해 입력 칸의 명령 검색창이 열리지 않게 한다.
        return onInput(preserveSkillSpacing ? command.insert : command.insert.trimEnd())
      }
    }
  })
}
