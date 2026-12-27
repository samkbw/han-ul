import './helpers/i18n'
// 안 읽음 배지 글자, 끄는 중이 아니면 창이 없어도 알림
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { badgeText } from '../src/main/notify/badge'

test('배지 글자: 0은 없음, 1~9, 10부터 9+', () => {
  assert.equal(badgeText(0), ''); assert.equal(badgeText(-1), '')
  for (let n = 1; n <= 9; n++) assert.equal(badgeText(n), String(n))
  assert.equal(badgeText(10), '9+'); assert.equal(badgeText(250), '9+')
})

test('알림 카드는 창이 없어도 띄우고 끄는 중에만 생략한다', () => {
  const src = readFileSync('src/main/notify/popup.ts', 'utf8')
  assert.doesNotMatch(src, /앱 창 없음, 알림 생략/)
  assert.match(src, /if \(quitting\)/)
})
