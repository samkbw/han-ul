import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const explorer = readFileSync(new URL('../src/renderer/src/components/Explorer.tsx', import.meta.url), 'utf8')

test('파일 탭 전환과 탐색기 클릭이 같은 선택을 갱신한다', () => {
  assert.match(explorer, /if \(activePath !== previousActivePath\) \{\s*setPreviousActivePath\(activePath\)\s*if \(activePath\) \{\s*setSelected\(\{ relPath: activePath, isDir: false \}\)/)
  assert.match(explorer, /const pickOne = [^\n]*setSelected\(entry\)[\s\S]*onClick=\{event => \{\s*if \(busy \|\| edit\) return[\s\S]*?\n\s*pickOne\(entry\)/)
  assert.match(explorer, /aria-current=\{\(picked\.size \? picked\.has\(rel\) : rel === selected\?\.relPath\) \|\| undefined\}/)
})

test('새 파일과 새 폴더의 위치는 강조된 선택을 따른다', () => {
  assert.match(explorer, /entry: Selection \| null = selected/)
  assert.match(explorer, /entry\.isDir \? entry\.relPath : parentOf\(entry\.relPath\)/)
})
