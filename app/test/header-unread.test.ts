import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { t } from '../src/shared/i18n'
import { badgeText } from '../src/main/notify/badge'

test('미니 버튼 배지는 본창에서만 트레이와 같은 글자를 표시한다', () => {
  const header = readFileSync('src/renderer/src/components/Header.tsx', 'utf8')
  const ipc = readFileSync('src/main/ipc.ts', 'utf8')
  assert.match(header, /const unreadText = mode === 'advanced' \? unread\.text : ''/)
  assert.match(header, /\{unreadText && <span className="mode-switch-unread"/)
  assert.match(header, /aria-label=\{unreadText \? t\('workspace:miniUnread', \{ total: unread\.total \}\)/)
  assert.equal(t('workspace:miniUnread', { total: 3 }), '한울 미니 · 안 읽음 3')
  assert.match(ipc, /'messenger\.unreadBadge': \(\) => \{\s*const total = messenger\.unreadTotal\(\)\s*return \{ total, text: badgeText\(total\) \}/)
  assert.deepEqual([0, 1, 9, 10, 50].map(badgeText), ['', '1', '9', '9+', '9+'])
})

test('처음 열 때와 메신저 변경 때 갱신하고 이전 응답은 무시한다', () => {
  const header = readFileSync('src/renderer/src/components/Header.tsx', 'utf8')
  const ipc = readFileSync('src/main/ipc.ts', 'utf8')
  assert.match(header, /api\.onMessengerChanged\(load\)\s*load\(\)/)
  assert.match(header, /if \(current === revision\) setUnread\(value\)/)
  assert.match(header, /return \(\) => \{ revision\+\+; off\(\) \}/)
  assert.match(ipc, /const messengerChanged = \(\) => \{\s*registry\.broadcast\(MESSENGER_EVENT, undefined\)[\s\S]*?opener\.unreadChanged\(total\)/)
  assert.match(ipc, /if \(messenger\.unreadTotal\(\) !== lastUnreadTotal\) messengerChanged\(\)/)
})
