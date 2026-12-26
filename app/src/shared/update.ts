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
  if (updateInProgress(state)) return state?.status === 'staging' ? '업데이트 미리 설치 중…' : '업데이트 다운로드 중…'
  return state?.settings?.mode !== 'none' && state?.status === 'ready' ? (state.installerFallback ? '설치 파일로 업데이트' : '다시 시작하여 업데이트') : '업데이트 확인…'
}
