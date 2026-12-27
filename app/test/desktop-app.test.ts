import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { desktopLink, hasDesktopLink, DESKTOP_SCHEMES } from '../src/shared/desktopLink'
import { appUrl, webUrl } from '../src/main/browser/url'
import { openDesktopApp } from '../src/main/desktopApp'

test('Codex 링크: 폴더를 인코딩해 codex://threads/new?path=', () => {
  assert.equal(desktopLink('codex', 'C:\\Users\\a b\\프로젝트')!.url, 'codex://threads/new?path=C%3A%5CUsers%5Ca%20b%5C%ED%94%84%EB%A1%9C%EC%A0%9D%ED%8A%B8')
  assert.equal(desktopLink('codex', 'C:\\x&prompt=hi')!.url, 'codex://threads/new?path=C%3A%5Cx%26prompt%3Dhi')
})
test('공식 링크 없는 Claude는 숨김', () => {
  assert.equal(desktopLink('claude', 'C:\\x'), null)
  assert.equal(hasDesktopLink('claude'), false)
  assert.equal(hasDesktopLink('codex'), true)
  assert.equal(hasDesktopLink(null), false)
})
test('앱 링크 허용 목록은 따로, 웹 링크는 그대로', () => {
  assert.equal(appUrl('codex://threads/new?path=x', DESKTOP_SCHEMES), 'codex://threads/new?path=x')
  for (const bad of ['file:///c:/x', 'javascript:alert(1)', 'ms-settings://x', 'https://a.com', 'claude://code/new', 1]) assert.throws(() => appUrl(bad, DESKTOP_SCHEMES))
  assert.throws(() => webUrl('codex://threads/new'))
})
test('등록 안 됨 → 알림, 열지 않음 / 등록됨 → 엶', async () => {
  const opened: string[] = []
  const r = await openDesktopApp('codex', 'C:\\p', { protocolApp: () => '', openExternal: async u => { opened.push(u) } })
  assert.deepEqual(r, { opened: false, notice: 'Codex 데스크톱 앱이 설치되어 있지 않습니다.' })
  assert.equal(opened.length, 0)
  const r2 = await openDesktopApp('codex', 'C:\\p', { protocolApp: () => 'Codex', openExternal: async u => { opened.push(u) } })
  assert.equal(r2.opened, true); assert.deepEqual(opened, ['codex://threads/new?path=C%3A%5Cp'])
  await assert.rejects(openDesktopApp('claude', 'C:\\p', { protocolApp: () => 'x', openExternal: async () => {} }))
})
