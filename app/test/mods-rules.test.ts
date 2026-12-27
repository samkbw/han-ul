import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { resources } from '../src/shared/i18n/resources'

const read = (name: string) => readFileSync(new URL(`../src/renderer/src/components/${name}`, import.meta.url), 'utf8')

test('MOD 높이: MOD마다 제한 없이 내용대로, 바깥만 50vh(공식 .abovePrompt_*와 같게)', () => {
  const css = read('claudeMods.css'), tsx = read('ClaudeMods.tsx')
  assert.doesNotMatch(css, /max-height:\s*180px/)
  assert.match(css, /\.claude-mods \{[^}]*max-height: 50vh; overflow-y: auto;/)
  assert.match(css, /\.claude-mods > \* \{ flex-shrink: 0; \}/)
  assert.match(css, /\.claude-mod-drawing\.docked \{[^}]*overflow: auto;/, '옆 칸은 스스로 스크롤')
  // 공식 webview/index.js: 대화 안 Pane rKt=12, AbovePrompt maxRows poe=12, 화면 줄 수는 body를 잰 값
  assert.match(tsx, /INLINE_ROWS = 12, ABOVE_PROMPT_ROWS = 12/)
  assert.match(tsx, /document\.body\.clientHeight \/ line/)
  assert.doesNotMatch(tsx, /docked \? rows : 9/)
})

test('사용량 규칙은 변경과 기본값을 검토한 뒤에만 적용한다', () => {
  const rules = read('RulesSettings.tsx'), usage = read('UsageRules.tsx')
  assert.match(rules, /<UsageRules\b[^>]*leadProvider=\{leadProvider\}/)
  assert.doesNotMatch(rules, /USAGE_RULE_ASK|사용량 권장 규칙/)
  assert.doesNotMatch(JSON.stringify(resources.ko.rules), /사용량 권장 규칙/)
  assert.match(usage, /entries\.map\(/)
  assert.match(usage, /onChange=\{e => editRule\(index, prefix, e\.target\.value\)\}/)
  assert.match(usage, /api\.invoke\('rules\.reviewUsage', projectId, provider, draft\)/)
  assert.match(usage, /inspect\(null\)/)
  assert.match(usage, /const canApply = review !== null && review\.result\.unresolved\.length === 0 &&/)
  assert.match(usage, /if \(busy \|\| !review \|\| !canApply\) return/)
  assert.match(usage, /api\.invoke\('rules\.applyUsage', review\.result\.id\)/)
})
