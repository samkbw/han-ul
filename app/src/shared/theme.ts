// 테마 이름과 밝기·고대비 구분
export const THEMES = ['sky', 'beige', 'gray', 'black', 'hcLight', 'hcDark'] as const
export type ThemeName = typeof THEMES[number]
export const normalizeTheme = (value: unknown): ThemeName => THEMES.includes(value as ThemeName) ? value as ThemeName : 'sky'
export const DARK_THEMES: readonly ThemeName[] = ['gray', 'black', 'hcDark']
export const HIGH_CONTRAST_THEMES: readonly ThemeName[] = ['hcLight', 'hcDark']
export const isHighContrastTheme = (theme: unknown): boolean => HIGH_CONTRAST_THEMES.includes(normalizeTheme(theme))
export const isDarkTheme = (theme: unknown): boolean => DARK_THEMES.includes(normalizeTheme(theme))
