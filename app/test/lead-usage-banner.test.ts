import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(__dirname, '../src/renderer/src')
const chat = readFileSync(join(dir, 'components/ChatPanel.tsx'), 'utf8')
const css = readFileSync(join(dir, 'styles.css'), 'utf8')

test('리드 사용량 안내는 입력창(form) 밖, 바로 위에 있다', () => {
  const banner = chat.indexOf('<LeadUsageBanner')
  const form = chat.indexOf('<form className="composer"')
  assert.ok(banner > 0 && form > banner)
  assert.doesNotMatch(chat.slice(banner, form), /<form|<\/form>/)
})

test('안내 카드는 둥근 카드, 버튼은 오른쪽 묶음', () => {
  assert.match(css, /\.lead-usage-banner \{[^}]*border-radius/)
  assert.match(css, /\.lead-usage-banner-actions \{[^}]*flex-shrink: 0/)
})

test('부드러운 스크롤 중에도 높이가 바뀌면 새 바닥으로 이어 간다', () => {
  assert.doesNotMatch(chat, /followsLatest\.current \|\| claudeGlide\.current/)
  // 이동 중 높이가 바뀌면 이동이 끝날 때(onScrollEnd) 새 바닥으로 이어 간다
  assert.match(chat, /onScrollEnd:[\s\S]{0,400}claudeScrollToBottom\(body, [\s\S]{0,120}, top\)/)
})
