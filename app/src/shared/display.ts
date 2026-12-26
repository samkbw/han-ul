// 화면 설정: 테마 고르기(시스템 따르기·고대비), 확대/축소, 간격, 움직임 줄이기
import { normalizeTheme, isDarkTheme, type ThemeName } from './ipc-types'

/** VS Code window.autoDetectColorScheme·autoDetectHighContrast와 같은 뜻 */
export interface ThemeConfig {
  /** 고른 테마(시스템 따르기를 끈 때) */
  theme: ThemeName
  /** Windows 라이트/다크를 따라 아래 두 테마 중 하나를 쓴다 */
  followSystem: boolean
  lightTheme: ThemeName
  darkTheme: ThemeName
  /** Windows 고대비가 켜지면 고대비 테마(라이트/다크)로 바꾼다. 기본 켬 */
  followHighContrast: boolean
}
export const DEFAULT_THEME_CONFIG: ThemeConfig = { theme: 'sky', followSystem: false, lightTheme: 'sky', darkTheme: 'gray', followHighContrast: true }

export function normalizeThemeConfig(value: unknown, legacyTheme?: unknown): ThemeConfig {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const light = normalizeTheme(raw.lightTheme ?? DEFAULT_THEME_CONFIG.lightTheme)
  const dark = normalizeTheme(raw.darkTheme ?? DEFAULT_THEME_CONFIG.darkTheme)
  return {
    theme: normalizeTheme(raw.theme ?? legacyTheme),
    followSystem: raw.followSystem === true,
    lightTheme: isDarkTheme(light) ? DEFAULT_THEME_CONFIG.lightTheme : light,
    darkTheme: isDarkTheme(dark) ? dark : DEFAULT_THEME_CONFIG.darkTheme,
    followHighContrast: raw.followHighContrast !== false,
  }
}

/** 지금 써야 할 테마. system: Windows 다크·고대비 여부 */
export function resolveTheme(config: ThemeConfig, system: { dark: boolean; highContrast: boolean }): ThemeName {
  if (config.followHighContrast && system.highContrast) return system.dark ? 'hcDark' : 'hcLight'
  if (config.followSystem) return system.dark ? config.darkTheme : config.lightTheme
  return config.theme
}

/** Electron zoomLevel(0=100%, 1단계=약 20%). VS Code처럼 -8~9 */
export type ZoomAction = 'in' | 'out' | 'reset'
export const ZOOM_MIN = -8
export const ZOOM_MAX = 9
export const clampZoom = (level: unknown): number => typeof level === 'number' && Number.isFinite(level) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(level))) : 0
export const nextZoom = (level: number, action: ZoomAction): number => action === 'reset' ? 0 : clampZoom(level + (action === 'in' ? 1 : -1))
/** 화면에 보일 배율(%). Electron: 배율 = 1.2^level */
export const zoomPercent = (level: number): number => Math.round(Math.pow(1.2, level) * 100)

export const DENSITIES = ['compact', 'default', 'comfortable'] as const
export type Density = typeof DENSITIES[number]
/** VS Code workbench.reduceMotion: auto(Windows 설정 따름)·on·off */
export const REDUCE_MOTION = ['auto', 'on', 'off'] as const
export type ReduceMotion = typeof REDUCE_MOTION[number]
export interface DisplayPrefs { density: Density; reduceMotion: ReduceMotion }
export const DEFAULT_DISPLAY: DisplayPrefs = { density: 'default', reduceMotion: 'auto' }

export function normalizeDisplay(value: unknown): DisplayPrefs {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return {
    density: DENSITIES.includes(raw.density as Density) ? raw.density as Density : DEFAULT_DISPLAY.density,
    reduceMotion: REDUCE_MOTION.includes(raw.reduceMotion as ReduceMotion) ? raw.reduceMotion as ReduceMotion : DEFAULT_DISPLAY.reduceMotion,
  }
}
/** 움직임을 줄일지. systemReduce: Windows '애니메이션 효과' 끔(prefers-reduced-motion) */
export const shouldReduceMotion = (setting: ReduceMotion, systemReduce: boolean): boolean => setting === 'auto' ? systemReduce : setting === 'on'
