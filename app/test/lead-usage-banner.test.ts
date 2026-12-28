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


test('팀 선택 카드는 입력창 밖에서 표시하고 입력을 가로채지 않는다', () => {
  const card = readFileSync(join(dir, 'components/TeamLimitPrompt.tsx'), 'utf8')
  assert.ok(chat.indexOf('<TeamLimitPrompt') < chat.indexOf('<form className="composer"'))
  assert.doesNotMatch(card, /<dialog|showModal|autoFocus|useLayoutEffect|useEffect|onCancel/)
  assert.match(card, /button:enabled/)
  assert.match(card, /disabled=\{saving \|\| disabled\}/)
  assert.match(card, /!limit.accounts.length && <p>\{t\('ai:teamLimitNone'\)/)
  assert.match(card, /!limit.canContinue/)
  assert.match(card, /!!reason/)
  assert.match(card, /type="button"/)
  assert.match(card, /'team.chooseLimit'/)
  assert.match(css, /\.team-limit-card button \{[^}]*width: 100%/)
})

test('CLI와 미니에서도 같은 선택 카드를 사용한다', () => {
  const column = readFileSync(join(dir, 'components/ChatColumn.tsx'), 'utf8')
  const strip = readFileSync(join(dir, 'components/TeamStrip.tsx'), 'utf8')
  const app = readFileSync(join(dir, 'App.tsx'), 'utf8')
  assert.match(column, /cli.mode === 'resume'[\s\S]*?<TeamStrip combined conversationId=\{conversation.id\}/)
  assert.match(strip, /!onMode && conversationId && mode\?\.limit && <TeamLimitPrompt/)
  assert.match(app, /<ChatPanel[\s\S]*?mini=\{advanced \? undefined/)
  assert.match(chat, /<TeamStrip onMode=\{setTeamMode\}/)
})

test('팀원 한도 안내는 옆 요소와 key가 겹치지 않는다(겹치면 갱신마다 카드가 쌓인다)', () => {
  const chat = readFileSync(join(dir, 'components/ChatPanel.tsx'), 'utf8')
  const composer = chat.slice(chat.indexOf('<ComposerLayout'), chat.indexOf('</ComposerLayout>'))
  assert.match(composer, /<AddonConfirmations [^>]+\/>\s*}\s*<form className="composer"/)
  const key = (name: string) => composer.match(new RegExp(`<${name} key=\\{(.+?)\\}(?=\\s)`))?.[1]
  assert.ok(key('TeamLimitPrompt') && key('AddonConfirmations'))
  assert.notEqual(key('TeamLimitPrompt'), key('AddonConfirmations'))
})
