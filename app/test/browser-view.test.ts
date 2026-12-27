import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SiteAccess, siteOf } from '../src/main/browser/siteAccess'
import { Bridge, leadTools, workerTools } from '../src/main/bridge'
import { ToolContent } from '../src/main/bridge/toolContent'
import { viewPane } from '../src/main/browser/viewPage'
import { createMainConfirm } from '../src/main/confirm'
import { webTab } from '../src/renderer/src/workspace/browserViews'
import { initialWorkspace, workspaceReducer } from '../src/renderer/src/workspace/store'

const memory = () => { let saved: string | undefined; return { read: () => saved, save: (v: string) => { saved = v } } }

test('localhost만 묻지 않고 비슷한 주소는 묻는다', () => {
  for (const url of ['http://localhost:3000/a', 'http://127.0.0.1/', 'http://[::1]:5/', 'http://a.localhost/']) assert.equal(siteOf(url)?.local, true, url)
  for (const url of ['https://localhost.evil.com/', 'http://localhost@evil.com/', 'http://127.0.0.1.nip.io/']) assert.equal(siteOf(url)?.local, false, url)
  for (const url of ['file:///C:/a', 'about:blank', 'data:text/html,x', '']) assert.equal(siteOf(url), undefined)
})

test('이번만은 그 탭·대화·사이트에만, 항상은 저장되고 지울 수 있다', async () => {
  const access = new SiteAccess(memory()); const site = 'https://a.com'
  let asked = 0
  const ask = (answer: 'once' | 'always' | 'deny') => async () => { asked++; return answer }
  assert.equal(await access.allowed(1, 'c', site, ask('deny')), false)
  const [x, y] = await Promise.all([access.allowed(1, 'c', site, ask('once')), access.allowed(1, 'c', site, ask('once'))])
  assert.ok(x && y); assert.equal(asked, 2)
  access.moved(1, 'https://a.com/next')
  assert.equal(await access.allowed(1, 'c', site, ask('deny')), true)
  assert.equal(await access.allowed(1, 'other', site, ask('deny')), false)
  assert.equal(await access.allowed(2, 'c', site, ask('deny')), false)
  access.moved(1, 'https://b.com/')
  assert.equal(await access.allowed(1, 'c', site, ask('deny')), false)
  assert.equal(await access.allowed(1, 'c', site, ask('always')), true)
  assert.equal(await access.allowed(9, 'z', site, ask('deny')), true)
  assert.deepEqual(access.remove(site), [])
  assert.equal(await access.allowed(1, 'c', site, ask('deny')), false)
})

test('도구는 리드·팀원 모두에 있고 이미지를 그대로 돌려준다', async () => {
  for (const tools of [leadTools, workerTools]) assert.ok(tools.some(t => t.name === 'view_browser'))
  const bridge = new Bridge()
  try {
    const content = [{ type: 'image' as const, data: 'AAAA', mimeType: 'image/jpeg' }]
    const endpoint = await bridge.endpoint('lead', () => new ToolContent(content)) as { url: string }
    const body = await (await fetch(endpoint.url, { method: 'POST', body: JSON.stringify({ id: 1, method: 'tools/call', params: { name: 'view_browser', arguments: { view: 'screenshot' } } }) })).json() as any
    assert.deepEqual(body.result, { content })
  } finally { await bridge.close() }
})

test('본체 확인은 이번만·항상·거부를 구분한다', async () => {
  let id = ''
  const win = { isDestroyed: () => false, webContents: { send: (_c: string, p: { id: string }) => { id = p.id } }, once() {}, removeListener() {} }
  const c = createMainConfirm(() => null)
  for (const [ok, always, want] of [[true, false, 'once'], [true, true, 'always'], [false, true, 'deny']] as const) {
    const answer = c.choose(win as never, { title: 't' }); c.answer(id, ok, always)
    assert.equal(await answer, want)
  }
})

test('탭을 지정하지 않으면 보고 있는 브라우저 탭을 고른다', () => {
  let s = initialWorkspace()
  assert.equal(webTab(s), undefined)
  for (const id of ['a', 'b']) s = workspaceReducer(s, { type: 'open', id, tab: { kind: 'browser', key: id, title: id, state: { url: `http://${id}/` } } } as never)
  assert.equal(webTab(s)?.id, 'b'); assert.equal(webTab(s, 'a')?.id, 'a'); assert.equal(webTab(s, 'zzz'), undefined)
})

test('Preview를 보고 있으면 그 탭을 고르고, 브라우저 탭은 번호로 고른다', () => {
  let s = workspaceReducer(initialWorkspace(), { type: 'open', id: 'a', tab: { kind: 'browser', key: 'a', title: 'a', state: { url: 'http://a/' } } } as never)
  s = workspaceReducer(s, { type: 'showPreview', tab: { key: '소개.md', title: 'Preview', state: { format: 'markdown' } } } as never)
  assert.equal(webTab(s)?.kind, 'preview'); assert.equal(webTab(s, 'a')?.id, 'a')
})

test('Markdown Preview는 화면과 글만 본다', async () => {
  const areas: unknown[] = []
  const host = { getZoomFactor: () => 1.5, capturePage: async (area: unknown) => { areas.push(area); return { isEmpty: () => false, getSize: () => ({ width: 10 }), toJPEG: () => Buffer.from('x') } } } as never
  const place = { pane: { x: 10, y: 20, width: 100, height: 50 }, text: '# 제목' }
  await viewPane(host, place, 'screenshot')
  assert.deepEqual(areas, [{ x: 15, y: 30, width: 150, height: 75 }])
  assert.match(JSON.stringify((await viewPane(host, place, 'text')).content), /# 제목/)
  await assert.rejects(viewPane(host, place, 'console'))
})
