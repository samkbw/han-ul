import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { normalizeThemeConfig, resolveTheme, nextZoom, clampZoom, zoomPercent, normalizeDisplay, shouldReduceMotion, DEFAULT_THEME_CONFIG } from '../src/shared/display'
import { isDarkTheme, isHighContrastTheme, normalizeTheme } from '../src/shared/ipc-types'

test('테마 설정: 예전 테마를 이어받고 라이트·다크 칸에 맞지 않는 값은 기본값', () => {
  assert.deepEqual(normalizeThemeConfig(null, 'beige'), { ...DEFAULT_THEME_CONFIG, theme: 'beige' })
  const c = normalizeThemeConfig({ followSystem: true, lightTheme: 'black', darkTheme: 'sky', followHighContrast: false })
  assert.equal(c.lightTheme, 'sky')
  assert.equal(c.darkTheme, 'gray')
  assert.equal(c.followHighContrast, false)
})

test('실제 테마: 고대비 > 시스템 따르기 > 고른 테마 (VS Code와 같은 순서)', () => {
  const config = { ...DEFAULT_THEME_CONFIG, theme: 'beige' as const, followSystem: true, lightTheme: 'beige' as const, darkTheme: 'black' as const }
  assert.equal(resolveTheme(config, { dark: false, highContrast: false }), 'beige')
  assert.equal(resolveTheme(config, { dark: true, highContrast: false }), 'black')
  assert.equal(resolveTheme(config, { dark: true, highContrast: true }), 'hcDark')
  assert.equal(resolveTheme(config, { dark: false, highContrast: true }), 'hcLight')
  assert.equal(resolveTheme({ ...config, followHighContrast: false, followSystem: false }, { dark: true, highContrast: true }), 'beige')
  assert.equal(normalizeTheme('hcDark'), 'hcDark')
  assert.ok(isDarkTheme('hcDark') && !isDarkTheme('hcLight') && isHighContrastTheme('hcLight'))
})

test('확대/축소 단계와 배율', () => {
  assert.equal(nextZoom(0, 'in'), 1)
  assert.equal(nextZoom(3, 'reset'), 0)
  assert.equal(nextZoom(9, 'in'), 9)
  assert.equal(clampZoom('x'), 0)
  assert.equal(zoomPercent(0), 100)
  assert.equal(zoomPercent(1), 120)
})

test('간격·움직임 줄이기 기본값과 Windows 따름', () => {
  assert.deepEqual(normalizeDisplay({ density: 'huge' }), { density: 'default', reduceMotion: 'auto' })
  assert.equal(shouldReduceMotion('auto', true), true)
  assert.equal(shouldReduceMotion('off', true), false)
  assert.equal(shouldReduceMotion('on', false), true)
})

test('확대/축소 키는 Ctrl + / Ctrl - / Ctrl 0만 받는다', async () => {
  const src = await readFile(new URL('../src/main/display.ts', import.meta.url), 'utf8')
  for (const code of ['Equal', 'NumpadAdd', 'Minus', 'NumpadSubtract', 'Digit0', 'Numpad0']) assert.match(src, new RegExp(`'${code}'`))
  assert.match(src, /setZoomLevel/)
  assert.match(src, /nativeTheme\.on\('updated'/)
})
