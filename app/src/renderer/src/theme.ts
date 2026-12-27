import { t } from '../../shared/i18n'
import { useCallback, useEffect, useState } from 'react'
import { isDarkTheme, isHighContrastTheme, normalizeTheme, type ThemeName } from '@shared/ipc-types'
import { api, errText } from './api'

// 화면 테마: 한울 설정에 저장하고 <html data-theme>로 바로 적용한다(색은 styles.css 변수 묶음).
export const THEME_OPTIONS: { value: ThemeName; label: string }[] = [
  { value: 'sky', get label() { return t('settings:themeSky') } },
  { value: 'beige', get label() { return t('settings:themeBeige') } },
  { value: 'gray', get label() { return t('settings:themeGray') } },
  { value: 'black', get label() { return t('settings:themeBlack') } },
  { value: 'hcLight', get label() { return t('settings:themeHcLight') } },
  { value: 'hcDark', get label() { return t('settings:themeHcDark') } },
]

/** Monaco 기본 테마: 고대비는 Monaco 공식 hc-light·hc-black(VS Code High Contrast와 같은 색) */
export const monacoTheme = (theme: ThemeName): string =>
  isHighContrastTheme(theme) ? (isDarkTheme(theme) ? 'hc-black' : 'hc-light') : isDarkTheme(theme) ? 'vs-dark' : 'vs'

const EVENT = 'hanul.theme'
let current: ThemeName = 'sky'
let loading: Promise<void> | undefined

export function applyTheme(root: { dataset: DOMStringMap }, theme: unknown): ThemeName {
  const next = normalizeTheme(theme)
  root.dataset.theme = next
  console.debug(`[테마] 적용 ${next} 다크=${isDarkTheme(next)}`)
  return next
}

const publish = (theme: ThemeName) => {
  current = applyTheme(document.documentElement, theme)
  window.dispatchEvent(new CustomEvent(EVENT, { detail: current }))
}

/** 앱 시작 때 저장된 테마를 읽어 적용한다. */
export const loadTheme = (): Promise<void> => loading ??= (async () => {
  const started = performance.now()
  try {
    publish(await api.invoke('settings.theme'))
    console.info(`[테마] 읽기 완료 ${current} ${Math.round(performance.now() - started)}ms`)
  } catch (e) { console.error(`[테마] 읽기 실패: ${errText(e)}`) }
})()

export async function changeTheme(theme: ThemeName): Promise<void> {
  const started = performance.now()
  const before = current
  publish(theme) // 즉시 적용
  try {
    publish(await api.invoke('settings.setTheme', theme))
    console.info(`[테마] 바꿈 ${before} → ${current} ${Math.round(performance.now() - started)}ms`)
  } catch (e) {
    publish(before)
    console.error(`[테마] 바꾸기 실패: ${errText(e)}`)
    throw e
  }
}

export function useTheme(): [ThemeName, (theme: ThemeName) => Promise<void>] {
  const [theme, setTheme] = useState<ThemeName>(current)
  useEffect(() => {
    const onChange = (e: Event) => setTheme((e as CustomEvent<ThemeName>).detail)
    window.addEventListener(EVENT, onChange)
    setTheme(current)
    void loadTheme()
    // 다른 창(설정 창)에서 테마를 바꾸면 다시 읽는다
    const off = api.onSettingsChanged(change => {
      if (change === 'theme') void api.invoke('settings.theme').then(publish).catch(e => console.error(`[테마] 다시 읽기 실패: ${errText(e)}`))
    })
    return () => { window.removeEventListener(EVENT, onChange); off() }
  }, [])
  return [theme, useCallback(changeTheme, [])]
}

/** 지금 테마가 다크인지(Mermaid 색 선택용). 테마를 바꾸면 바로 다시 그린다. */
export function useDarkTheme(): boolean {
  const [theme] = useTheme()
  return isDarkTheme(theme)
}

/** 지금 테마에 맞는 Monaco 테마 이름. 테마를 바꾸면 바로 다시 그린다. */
export function useMonacoTheme(): string {
  const [theme] = useTheme()
  return monacoTheme(theme)
}

/** React 밖(xterm 등)에서 테마 바뀜을 듣는다. 돌려준 함수로 해제. */
export function onThemeChange(fn: (theme: ThemeName) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<ThemeName>).detail)
  window.addEventListener(EVENT, handler)
  return () => window.removeEventListener(EVENT, handler)
}

export const currentDark = (): boolean => isDarkTheme(current)
export const currentTheme = (): ThemeName => current
