import { t } from './i18n'
export const UPDATE_STATE_CHANNEL = 'update.state'
export const UPDATE_STATE_EVENT = 'update.changed'
export const UPDATE_CHECK_CHANNEL = 'update.check'
export const UPDATE_DEFER_CHANNEL = 'update.defer'
export const UPDATE_RELEASE_CHANNEL = 'update.release'
export const UPDATE_RESTART_CHANNEL = 'update.restart'
export const UPDATE_CLOSE_CHANNEL = 'update.close'
export const UPDATE_SETTINGS_CHANNEL = 'update.settings'
export const UPDATE_MODES = ['default', 'start', 'manual', 'none'] as const
export interface UpdateSettings {
  mode: typeof UPDATE_MODES[number]
  allowPrerelease: boolean
  enableWindowsBackgroundUpdates: boolean
  showReleaseNotes: boolean
}
export function normalizeUpdateSettings(value?: Partial<UpdateSettings> | null): UpdateSettings {
  return {
    mode: value?.mode && UPDATE_MODES.includes(value.mode) ? value.mode : 'default',
    allowPrerelease: value?.allowPrerelease === true,
    enableWindowsBackgroundUpdates: value?.enableWindowsBackgroundUpdates !== false,
    showReleaseNotes: value?.showReleaseNotes !== false
  }
}
export function quietUpdate(settings: UpdateSettings): boolean {
  return settings.mode === 'default' && settings.enableWindowsBackgroundUpdates
}
export interface UpdateReleaseNotes { version: string; notes: string }

// 릴리스 노트의 English·한국어 제목으로 나눠 한 언어만 고른다(Links 제목부터는 제외). 나뉘지 않은 노트는 그대로 돌려준다.
export function releaseNotesFor(text: string, language: string): string {
  const sections: Record<string, string[]> = {}
  let current: string[] | undefined
  for (const line of text.split(/\r?\n/)) {
    const title = /^[\s#*]*(English|한국어|Links)[\s*]*$/.exec(line)?.[1]
    if (title) current = sections[title] = []
    else current?.push(line)
  }
  const picked = language.toLowerCase().startsWith('ko') ? sections['한국어'] : sections.English
  return picked?.join('\n').trim() || text
}

export interface UpdateState {
  settings?: UpdateSettings
  releaseNotes?: UpdateReleaseNotes
  currentVersion: string
  status: 'idle' | 'checking' | 'development' | 'latest' | 'downloading' | 'staging' | 'ready' | 'error'
  version?: string
  percent?: number
  message?: string
  deferred?: boolean
  popup?: boolean
  preparing?: boolean
  installerFallback?: boolean
}

// 새 버전을 받거나 미리 설치하는 중(메뉴의 진행 표시)
export function updateInProgress(state: UpdateState | undefined): boolean {
  return state?.settings?.mode !== 'none' && (state?.status === 'downloading' || state?.status === 'staging')
}

export function updateMenuLabel(state: UpdateState | undefined): string {
  if (updateInProgress(state)) return state?.status === 'staging' ? t('update:stagingMenu') : t('update:downloadMenu')
  return state?.settings?.mode !== 'none' && state?.status === 'ready' ? (state.installerFallback ? t('update:installer') : t('update:restartMenu')) : t('update:checkMenu')
}
