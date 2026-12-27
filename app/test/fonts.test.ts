import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { normalizeFonts, fontCssVars, codeFont, DEFAULT_MONO, FONT_SIZE_MAX, FONT_SIZE_MIN } from '../src/shared/fonts'
import { uniqueFamilies } from '../src/renderer/src/settings/localFonts'

test('글꼴 설정은 이상한 값을 버리고 크기를 범위 안으로 맞춘다', () => {
  assert.deepEqual(normalizeFonts(null), {})
  assert.deepEqual(normalizeFonts({ ui: '  나눔고딕 ', mono: 'D2Coding', chatSize: 15, codeSize: 14 }), { ui: '나눔고딕', mono: 'D2Coding', chatSize: 15, codeSize: 14 })
  assert.deepEqual(normalizeFonts({ ui: 'a";}body{x', chatSize: 99 }), { ui: 'abodyx', chatSize: FONT_SIZE_MAX })
  assert.deepEqual(normalizeFonts({ ui: 'Foo\\' }), { ui: 'Foo' }, '역슬래시도 뺀다')
  assert.deepEqual(normalizeFonts({ ui: '', codeSize: 2 }), { codeSize: FONT_SIZE_MIN })
  assert.deepEqual(normalizeFonts({ chatSize: 13, size: 16 }), {}, '기본 크기·예전 전체 크기는 저장하지 않는다')
})

test('비어 있으면 CSS 변수를 지워 기본값을 쓰고, 코드 글꼴은 편집기·터미널에 넘긴다', () => {
  assert.deepEqual(fontCssVars({}), { '--font': null, '--mono': null, '--chat-font-size': null, '--code-font-size': null })
  const vars = fontCssVars({ ui: '나눔고딕', mono: 'D2Coding', chatSize: 15 })
  assert.match(vars['--font']!, /^"나눔고딕", 'Pretendard'/)
  assert.match(vars['--mono']!, /^"D2Coding", Consolas/)
  assert.equal(vars['--chat-font-size'], '15px')
  assert.deepEqual(codeFont({}), { family: DEFAULT_MONO, size: 13 })
  assert.match(codeFont({ mono: 'D2Coding', codeSize: 16 }).family, /^"D2Coding", /)
  assert.equal(codeFont({ codeSize: 16 }).size, 16)
})

test('채팅 글자 크기·간격·움직임 줄이기를 CSS가 받는다', async () => {
  const css = await readFile(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  assert.match(css, /\.chat-message {[^}]*font-size: var\(--chat-font-size, inherit\)/)
  assert.match(css, /:root\[data-density="compact"\]/)
  assert.match(css, /:root\[data-motion="reduce"\]/)
  assert.doesNotMatch(css, /prefers-reduced-motion/, '움직임은 설정(자동=Windows)으로만 정한다')
})

test('설치된 글꼴 목록은 패밀리 이름만 중복 없이 정렬한다', () => {
  assert.deepEqual(uniqueFamilies([{ family: 'Arial' }, { family: '맑은 고딕' }, { family: 'Arial' }, { family: '' }]), ['맑은 고딕', 'Arial'])
})

test('Pretendard 글꼴을 앱에 넣고 @font-face와 OFL 고지를 연결한다', async () => {
  const css = await readFile(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  assert.match(css, /@font-face\s*{[^}]*font-family: 'Pretendard';[^}]*PretendardVariable\.woff2/)
  assert.ok((await stat(new URL('../src/renderer/src/assets/fonts/PretendardVariable.woff2', import.meta.url))).size > 100_000)
  const ofl = await readFile(new URL('../src/renderer/src/assets/fonts/Pretendard-OFL.txt', import.meta.url), 'utf8')
  assert.match(ofl, /SIL OPEN FONT LICENSE Version 1\.1/)
  const notices = await readFile(new URL('../src/main/licenses/bundledAssets.ts', import.meta.url), 'utf8')
  assert.match(notices, /Pretendard-OFL\.txt\?raw/)
  assert.match(notices, /OFL-1\.1/)
})

test('제목은 강조색이 아닌 기본 글자색으로, 고급 모드도 같은 스타일', async () => {
  const css = await readFile(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')
  assert.match(css, /\.brand {[^}]*color: var\(--fg\)/)
  assert.doesNotMatch(css, /\.app\.advanced \.brand {/)
})
