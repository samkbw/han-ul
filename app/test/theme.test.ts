import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { THEMES, isDarkTheme, normalizeTheme } from '../src/shared/ipc-types'

const dir = join(__dirname, '../src/renderer/src')
const css = readFileSync(join(dir, 'styles.css'), 'utf8')
const block = (selector: string) => {
  const at = css.indexOf(`${selector} {`)
  assert.ok(at >= 0, selector)
  return css.slice(at, css.indexOf('}', at))
}
const names = (text: string) => [...text.matchAll(/--([\w-]+):/g)].map(m => m[1]).sort()

test('테마 값은 정해진 목록만, 모르면 하늘색', () => {
  assert.deepEqual([...THEMES], ['sky', 'beige', 'gray', 'black', 'hcLight', 'hcDark'])
  assert.equal(normalizeTheme('beige'), 'beige')
  assert.equal(normalizeTheme('gray'), 'gray')
  assert.equal(normalizeTheme(undefined), 'sky')
  assert.equal(normalizeTheme('dark'), 'sky')
})

test('다크 여부: gray·black·고대비 다크만 다크', () => {
  assert.deepEqual(THEMES.filter(isDarkTheme), ['gray', 'black', 'hcDark'])
  assert.equal(isDarkTheme('bogus'), false)
})

test('다크·고대비 묶음도 같은 색 변수를 모두 정의하고 color-scheme이 맞다', () => {
  const sky = names(block(':root, [data-theme="sky"]'))
  for (const [t, scheme] of [['gray', 'dark'], ['black', 'dark'], ['hcDark', 'dark'], ['hcLight', 'light']]) {
    const b = block(`[data-theme="${t}"]`)
    assert.deepEqual(names(b), sky, t)
    assert.match(b, new RegExp(`color-scheme: ${scheme}`), t)
  }
  assert.ok(css.indexOf(':root[data-theme="gray"], :root[data-theme="black"], :root[data-theme="hcDark"] {') >= 0)
})

test('하늘색(기본)과 베이지가 같은 색 변수를 모두 정의한다', () => {
  const sky = block(':root, [data-theme="sky"]')
  const beige = block('[data-theme="beige"]')
  assert.deepEqual(names(sky), names(beige))
  assert.match(sky, /--accent: #4a87b5/)
  assert.match(beige, /--accent: #b0814a/)
  assert.match(css, /--claude: #d97757/)
  assert.match(css, /--codex: #4f7cac/)
  assert.match(css, /--radius: /)
})

test('터미널 배경은 테마의 화면색을 읽고, 글자는 모든 테마에서 읽기 충분하다', () => {
  const xterm = readFileSync(join(dir, 'components/XtermView.tsx'), 'utf8')
  const colors = [...xterm.matchAll(/background: pageBackground\(\), foreground: '(#\w{6})'/g)].map(m => m[1])
  assert.equal(colors.length, 2)
  const [dark, light] = colors
  const luminance = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
  for (const [name, selector, fg] of [['sky', ':root, [data-theme="sky"]', light], ['beige', '[data-theme="beige"]', light],
    ['gray', '[data-theme="gray"]', dark], ['black', '[data-theme="black"]', dark]]) {
    const bg = /--bg: (#\w{6})/.exec(block(selector))![1]
    const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x)
    assert.ok((a + 0.05) / (b + 0.05) >= 7, name)
  }
  // 알림을 받는 쪽이 새 --bg를 읽도록 data-theme을 먼저 바꾼다
  const theme = readFileSync(join(dir, 'theme.ts'), 'utf8')
  assert.match(theme, /current = applyTheme\(document\.documentElement, theme\)\s+window\.dispatchEvent/)
})

test('토큰 밖에는 하드코딩 색이 없다', () => {
  const color = /#[0-9a-fA-F]{3,8}\b|rgba?\(|:\s*(white|black)\b/
  const tokensEnd = css.indexOf('/* 모양 */')
  const componentStyles = ['components', 'workspace'].flatMap(folder =>
    readdirSync(join(dir, folder)).filter(file => file.endsWith('.css')).map(file => join(folder, file)))
  const files: [string, string][] = [['styles.css', css.slice(tokensEnd)],
    ...componentStyles.map(file => [file, readFileSync(join(dir, file), 'utf8')] as [string, string])]
  for (const [file, text] of files) {
    const bad = text.split('\n').filter(line => color.test(line))
    assert.deepEqual(bad, [], file)
  }
})

test('칸 머리(왼쪽·가운데·파일 탭·채팅 머리)는 같은 높이 변수를 쓴다', () => {
  for (const sel of ['.section-head {', '.tabs {', '.side-tabs {', '.center-tabs {', '.app.advanced .chat-head {']) {
    const at = css.indexOf(sel)
    assert.ok(at >= 0, sel)
    assert.match(css.slice(at, css.indexOf('}', at)), /var\(--head-h\)/, sel)
  }
  for (const [file, selector] of [
    ['components/sidePanel.css', '.advanced-side-head'],
    ['workspace/workspace.css', '.app.advanced .workspace-strip'],
    ['components/workerTabs.css', '.app.advanced .worker-tabs']
  ]) {
    const style = readFileSync(join(dir, file), 'utf8')
    const at = style.indexOf(`${selector} {`)
    assert.ok(at >= 0, selector)
    assert.match(style.slice(at, style.indexOf('}', at)), /var\(--head-h\)/, selector)
  }
})

test('네 테마 모두 Git 상태 색 변수를 정의한다', () => {
  for (const head of [':root, [data-theme="sky"]', '[data-theme="beige"]', '[data-theme="gray"]', '[data-theme="black"]'])
    for (const name of ['--git-modified', '--git-added', '--git-deleted', '--git-ignored'])
      assert.match(block(head), new RegExp(`${name}: #[0-9a-f]{6}`), `${head} ${name}`)
})
