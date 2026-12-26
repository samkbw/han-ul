// 화면 설정(본체): 테마 고르기(시스템 라이트/다크·고대비 따르기), 확대/축소(Ctrl +/-/0, webContents zoom), 간격·움직임 저장
import { app, nativeTheme, type BrowserWindow } from 'electron'
import type { DB } from './store/db'
import { readSetting, saveSetting } from './store/settings'
import { normalizeTheme, type SettingsChange, type ThemeName } from '../shared/ipc-types'
import { clampZoom, nextZoom, normalizeDisplay, normalizeThemeConfig, resolveTheme, zoomPercent, type DisplayPrefs, type ThemeConfig, type ZoomAction } from '../shared/display'
import { errMsg, log } from './log'

const readJson = (db: DB, key: string): unknown => {
  try { return JSON.parse(readSetting(db, key) ?? 'null') } catch (e) {
    log.error('display', `${key} 읽기 오류: ${errMsg(e)}`)
    return null
  }
}

/** Ctrl + / Ctrl - / Ctrl 0 (숫자패드 포함). VS Code·Slack과 같은 키 */
export function zoomKey(input: { type: string; control: boolean; alt: boolean; meta: boolean; code: string }): ZoomAction | undefined {
  if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return undefined
  if (input.code === 'Equal' || input.code === 'NumpadAdd') return 'in'
  if (input.code === 'Minus' || input.code === 'NumpadSubtract') return 'out'
  if (input.code === 'Digit0' || input.code === 'Numpad0') return 'reset'
  return undefined
}

export function readThemeConfig(db: DB): ThemeConfig {
  return normalizeThemeConfig(readJson(db, 'themeConfig'), readSetting(db, 'theme'))
}
/** 지금 써야 할 테마(시스템 따르기·고대비 반영) */
export function effectiveTheme(db: DB): ThemeName {
  return resolveTheme(readThemeConfig(db), { dark: nativeTheme.shouldUseDarkColors, highContrast: nativeTheme.shouldUseHighContrastColors })
}

export function createDisplay(db: DB, windows: () => BrowserWindow[], changed: (change: SettingsChange) => void) {
  let zoom = clampZoom(Number(readSetting(db, 'zoomLevel') ?? 0))
  const applyZoom = (win: BrowserWindow) => { if (!win.isDestroyed()) win.webContents.setZoomLevel(zoom) }
  const setZoom = (action: ZoomAction): number => {
    const before = zoom
    zoom = nextZoom(zoom, action)
    saveSetting(db, 'zoomLevel', String(zoom))
    for (const win of windows()) applyZoom(win)
    changed('zoom')
    log.info('display', `확대/축소 ${action}: ${zoomPercent(before)}% → ${zoomPercent(zoom)}%`)
    return zoom
  }
  app.on('browser-window-created', (_event, win) => {
    win.webContents.on('did-finish-load', () => { if (windows().includes(win)) applyZoom(win) })
    win.webContents.on('before-input-event', (event, input) => {
      const action = zoomKey(input)
      if (!action || !windows().includes(win)) return
      event.preventDefault()
      setZoom(action)
    })
  })
  let lastTheme = effectiveTheme(db)
  nativeTheme.on('updated', () => {
    const next = effectiveTheme(db)
    log.info('display', `Windows 테마 바뀜 다크=${nativeTheme.shouldUseDarkColors} 고대비=${nativeTheme.shouldUseHighContrastColors} → ${next}`)
    if (next !== lastTheme) { lastTheme = next; changed('theme') }
  })
  return {
    theme: (): ThemeName => effectiveTheme(db),
    /** 테마 하나 고르기(시스템 따르기 끔) */
    setTheme: (theme: ThemeName): ThemeName => {
      const config = { ...readThemeConfig(db), theme: normalizeTheme(theme), followSystem: false }
      saveSetting(db, 'themeConfig', JSON.stringify(config))
      saveSetting(db, 'theme', config.theme)
      lastTheme = effectiveTheme(db)
      changed('theme')
      log.info('display', `테마 바꿈: ${config.theme} → 실제 ${lastTheme}`)
      return lastTheme
    },
    themeConfig: (config?: ThemeConfig): ThemeConfig => {
      if (!config) return readThemeConfig(db)
      const next = normalizeThemeConfig(config)
      saveSetting(db, 'themeConfig', JSON.stringify(next))
      saveSetting(db, 'theme', next.theme)
      lastTheme = effectiveTheme(db)
      changed('theme')
      log.info('display', `테마 설정 바꿈: 시스템=${next.followSystem} 라이트=${next.lightTheme} 다크=${next.darkTheme} 고대비=${next.followHighContrast} → 실제 ${lastTheme}`)
      return next
    },
    zoom: (action?: ZoomAction): number => action ? setZoom(action) : zoom,
    display: (prefs?: DisplayPrefs): DisplayPrefs => {
      if (!prefs) return normalizeDisplay(readJson(db, 'display'))
      const next = normalizeDisplay(prefs)
      saveSetting(db, 'display', JSON.stringify(next))
      changed('display')
      log.info('display', `간격=${next.density} 움직임 줄이기=${next.reduceMotion}`)
      return next
    },
  }
}
