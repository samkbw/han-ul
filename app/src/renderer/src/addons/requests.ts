import { t } from '../../../shared/i18n'
import { createContext, useEffect, useState } from 'react'
import type { Addon, AddonKind } from '@shared/addons'
import type { Provider } from '@shared/ipc-types'
import { api, errText } from '../api'

export async function addonRequest<T>(label: string, work: () => T | Promise<T>): Promise<T> {
  const started = performance.now()
  console.info(`[애드온] ${label} 시작`)
  try {
    const value = await work()
    console.info(`[애드온] ${label} 완료 ${Math.round(performance.now() - started)}ms`)
    return value
  } catch (error) {
    console.info(`[애드온] ${label} 오류 ${Math.round(performance.now() - started)}ms`, error)
    throw error
  }
}

/** 애드온이 바뀔 때마다 다시 읽는다. 늦게 온 이전 답은 버린다 */
export function useAddonData<T>(read: () => Promise<T>): { data?: T; error: string } {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    let latest = 0
    const refresh = () => {
      const request = ++latest
      void addonRequest('목록 읽기', read).then(value => {
        if (active && request === latest) { setData(value); setError('') }
      }).catch(e => { if (active && request === latest) setError(errText(e)) })
    }
    const off = api.onAddonsChanged(refresh)
    refresh()
    return () => { active = false; off() }
  }, [read])
  return { data, error }
}

export const readAddons = () => api.invoke('addons.list')

export function addonKindLabel(kind: AddonKind): string {
  return { page: t('workspace:addonPage'), script: t('workspace:addonScript'), prompt: t('workspace:addonPrompt'), link: t('main:link'), file: t('main:file') }[kind]
}

export const SavedAddonPage = createContext<((page: Pick<Addon, 'id' | 'name'>) => void) | undefined>(undefined)

export type AddonContext = {
  provider?: Provider; projectId?: string | null; accountId?: string
  onInput: (text: string, make?: boolean) => void
  /** 가운데 탭이 있는 창에서만 준다. 없으면 새 창으로 연다 */
  onOpenPage?: (addon: Addon) => void
  preserveSkillSpacing?: boolean
}

/** script를 뺀 나머지를 연다(script는 결과를 보여 줄 패널이 실행한다) */
export async function openAddon(addon: Addon, { provider, projectId, accountId, onInput, onOpenPage, preserveSkillSpacing }: AddonContext): Promise<void> {
  await addonRequest('열기', async () => {
    if (addon.kind === 'page') {
      if (onOpenPage) return onOpenPage(addon)
      await api.invoke('addons.openWindow', addon.id)
      return
    }
    if (!await api.invoke('addons.allow', addon.id)) return
    const content = addon.content!
    if (addon.kind === 'link') return api.invoke('links.openWeb', content)
    if (addon.kind === 'file') {
      if (!projectId) throw new Error(t('workspace:addonNeedsFolder'))
      return api.invoke('fs.openExternal', projectId, content, true)
    }
    if (!addon.skill) return onInput(content)
    if (!provider || !projectId) throw new Error(t('workspace:skillNeedsChat'))
    const commands = await api.invoke('commands.list', provider, projectId, accountId)
    const command = commands.find(command => command.name === content &&
      (command.source === 'claude-command' || command.source === 'codex-skill'))
    if (!command?.insert) throw new Error(t('workspace:skillMissing'))
    // 일반 모드에서는 명령 뒤 공백을 유지해 입력 칸의 명령 검색창이 열리지 않게 한다.
    return onInput(preserveSkillSpacing ? command.insert : command.insert.trimEnd())
  })
}
