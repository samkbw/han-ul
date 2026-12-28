import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addressOrSearch } from '../src/shared/browserUrl'
import { browserUrl, normalizeUrl, openOutside, openUrlRoute, matchingFileUrl, webUrl } from '../src/main/browser/url'
import { initialWorkspace, workspaceReducer as reduce } from '../src/renderer/src/workspace/store'
import { validateWorkspace } from '../src/main/store/workspaceTabs'
import { fetchIcon } from '../src/main/browser/favicon'
import { Bookmarks } from '../src/main/browser/bookmarks'
import { SiteAccess } from '../src/main/browser/siteAccess'
test('addresses use host normalization and allow only supported schemes', () => {
  for (const host of ['localhost:8080/a', '127.0.0.1:3000', 'example.com', 'server:8080', '[::1]:9000']) assert.equal(normalizeUrl(host), `http://${host}`)
  for (const value of ['https://example.com/a', 'file:///C:/a%20b.html', 'two words']) assert.equal(normalizeUrl(value), value)
  for (const value of ['javascript:alert(1)', 'data:text/html,hi', 'two words']) assert.throws(() => browserUrl(value))
})
test('open_url routing covers all mode, window and explicit external combinations', () => {
  for (const external of [false, true]) for (const advanced of [false, true]) for (const window of [false, true]) assert.equal(openUrlRoute(external, advanced, window), !external && advanced && window ? 'workspace' : 'external')
})
test('browser tabs update persisted URL, deduplicate, split, restore and close', () => {
  let s = reduce(initialWorkspace(), { type: 'open', id: 'b', tab: { kind: 'browser', key: 'http://localhost/', title: 'page', state: { url: 'http://localhost/' } } })
  s = reduce(s, { type: 'updateBrowser', id: 'b', url: 'https://example.com/', title: 'Example' })
  assert.deepEqual(s.tabs.b.state, { url: 'https://example.com/' }); assert.equal(s.tabs.b.title, 'Example')
  s = reduce(s, { type: 'split', groupId: 'root', newGroup: 'right', dir: 'row' })
  s = reduce(s, { type: 'open', id: 'duplicate', tab: { kind: 'browser', key: 'https://example.com/', title: 'Example' } })
  assert.equal(Object.keys(s.tabs).length, 1); assert.equal(s.kinds.browser.groups.right.active, 'b'); validateWorkspace(s)
  assert.deepEqual(reduce(initialWorkspace(), { type: 'restore', state: s }), s)
  s = reduce(s, { type: 'close', id: 'b' }); assert.equal(Object.keys(s.tabs).length, 0)
})
test('saving matches file URLs including anchor navigation and excludes other pages', () => {
  assert.equal(matchingFileUrl('file:///C:/a%20b.html#section', 'file:///C:/a%20b.html'), true)
  assert.equal(matchingFileUrl('file:///C:/other.html', 'file:///C:/a%20b.html'), false)
  assert.equal(matchingFileUrl('https://example.com/', 'https://example.com/'), false)
  assert.equal(matchingFileUrl('bad', 'file:///C:/a.html'), false)
})

test('webUrl allows only http(s) for external open', () => {
  assert.equal(webUrl('https://a.test/x'), 'https://a.test/x'); assert.equal(webUrl('HTTP://a.test'), 'HTTP://a.test')
  for (const bad of ['file:///C:/x.exe', 'javascript:alert(1)', 'ms-settings:', undefined]) assert.throws(() => webUrl(bad))
})

test('바깥 열기: 웹 주소는 openExternal, 파일은 openPath(한글 경로 그대로), openPath 오류는 던진다', async () => {
  const calls: string[] = []
  const shell = { openExternal: async (u: string) => { calls.push(`ext ${u}`) }, openPath: async (p: string) => { calls.push(`path ${p}`); return p.includes('없음') ? '찾을 수 없음' : '' } }
  await openOutside('https://example.com', shell)
  await openOutside('file:///C:/%EA%B4%80%EB%A0%A8/a.html', shell)
  assert.deepEqual(calls, ['ext https://example.com/', `path ${process.platform === 'win32' ? ['C:', '관련', 'a.html'].join(String.fromCharCode(92)) :'/C:/관련/a.html'}`])
  await assert.rejects(openOutside('file:///C:/%EC%97%86%EC%9D%8C.html', shell), /찾을 수 없음/)
})

test('새 탭: 빈 탭은 서로 겹치지 않고, 주소를 열면 그 주소 탭이 된다', () => {
  let s = reduce(initialWorkspace(), { type: 'open', id: 'n1', tab: { kind: 'browser', key: 'new:1', title: '새 탭', state: { url: '' } } })
  s = reduce(s, { type: 'open', id: 'n2', tab: { kind: 'browser', key: 'new:2', title: '새 탭', state: { url: '' } } })
  assert.equal(Object.keys(s.tabs).length, 2); validateWorkspace(s)
  s = reduce(s, { type: 'updateBrowser', id: 'n1', url: 'https://example.com/' })
  assert.equal(s.tabs.n1.key, 'https://example.com/'); assert.deepEqual(s.tabs.n1.state, { url: 'https://example.com/' })
})
test('new-site default allow skips the question without recording sites; back to ask keeps only saved sites', async () => {
  let saved: string | undefined = JSON.stringify(['https://kept.com'])
  let mode: string | undefined
  const access = new SiteAccess({ read: () => saved, save: v => { saved = v } }, { read: () => mode, save: v => { mode = v } })
  let asked = 0
  const ask = async () => { asked++; return 'deny' as const }
  assert.equal(access.siteDefault(), 'ask')
  assert.equal(await access.allowed(1, 'c', 'https://new.com', ask), false); assert.equal(asked, 1)
  assert.equal(access.setSiteDefault('allow'), 'allow')
  assert.equal(await access.allowed(1, 'c', 'https://new.com', ask), true); assert.equal(asked, 1)
  assert.deepEqual(access.list(), ['https://kept.com'])
  access.setSiteDefault('ask')
  assert.equal(await access.allowed(1, 'c', 'https://kept.com', ask), true)
  assert.equal(await access.allowed(1, 'c', 'https://new.com', ask), false); assert.equal(asked, 2)
})

test('bookmarks persist across instances, reject invalid changes and order by drop target', () => {
  let data: string | undefined
  const store = { read: () => data, save: (value: string) => { data = value } }
  const bookmarks = new Bookmarks(store)
  const url = 'http://localhost/'
  const other = 'https://example.org/'
  const add = (url: string, name = 'A') => bookmarks.change({ action: 'add', url, name, icon: 'https://example.org/icon.png' })
  assert.deepEqual(bookmarks.list(), [])
  add('http://user:pass@localhost')
  assert.equal(add(url, 'duplicate').length, 1)
  assert.equal(bookmarks.list()[0].name, 'A')
  assert.ok(!data?.includes('pass') && !data?.includes('icon.png'))
  add(other)
  bookmarks.change({ action: 'rename', url, name: ' Local ' })
  bookmarks.change({ action: 'move', url, target: other })
  for (const bad of ['file:///x', 'javascript:x', 'https://', 'ftp://host', 'https://bad host', 'http://localhost/' + 'x'.repeat(4096)]) assert.throws(() => add(bad))
  for (const name of ['', '   ', 'x'.repeat(121)]) assert.throws(() => bookmarks.change({ action: 'rename', url, name }))
  const restored = new Bookmarks(store)
  assert.deepEqual(restored.list().map(b => [b.url, b.name]), [[other, 'A'], [url, 'Local']])
  restored.change({ action: 'remove', url })
  assert.deepEqual(bookmarks.list().map(b => b.url), [other])
})

test('bookmark icons use content, enforce size and ignore deleted entries', async () => {
  const source = 'data:text/plain,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  assert.match(await fetchIcon(source, fetch), /^data:image\/svg/)
  await assert.rejects(fetchIcon('data:image/png,not-image', fetch), /invalid image/)
  await assert.rejects(fetchIcon('data:text/plain,' + 'x'.repeat(65537), fetch), /too large/)
  await assert.rejects(fetchIcon('file:///secret', fetch), /invalid URL/)
  let data: string | undefined
  let finish!: (icon: string) => void
  const pending = new Promise<string>(resolve => { finish = resolve })
  const list = new Bookmarks({ read: () => data, save: value => { data = value } }, {
    fetch: () => pending, changed: () => assert.fail(), failed: () => assert.fail()
  })
  const url = 'http://localhost/'
  list.change({ action: 'add', name: 'Local', url, icon: source })
  assert.equal(list.list()[0].icon, undefined)
  list.change({ action: 'remove', url })
  finish('data:image/png;base64,AA==')
  await pending
  assert.deepEqual(list.list(), [])
})

test('주소창은 주소면 열고 아니면 Google에서 검색한다', () => {
  for (const [value, url] of [['example.com', 'http://example.com/'], ['localhost:3000/a', 'http://localhost:3000/a'], ['https://example.com/a b', 'https://example.com/a%20b'], ['C:\\a b.html', 'file:///C:/a%20b.html']]) assert.equal(addressOrSearch(value), url)
  for (const value of ['오늘 날씨', '한울', 'site:github.com a&b', 'example.com 후기', 'javascript:alert(1)']) assert.equal(addressOrSearch(` ${value} `), `https://www.google.com/search?q=${encodeURIComponent(value)}`)
  assert.throws(() => addressOrSearch('http://'))
})
