import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const previousCss = require.extensions['.css']
require.extensions['.css'] = () => undefined
const previousInfo = console.info
const previousReact = Object.getOwnPropertyDescriptor(globalThis, 'React')
Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
console.info = () => undefined
after(() => {
  if (previousCss) require.extensions['.css'] = previousCss
  else delete require.extensions['.css']
  console.info = previousInfo
  if (previousReact) Object.defineProperty(globalThis, 'React', previousReact)
  else Reflect.deleteProperty(globalThis, 'React')
})
const { confirmDialog, answerConfirm, subscribeConfirm } = require('../src/renderer/src/confirm')
const { ConfirmView, confirmKeyDown } = require('../src/renderer/src/components/ConfirmDialog')

test('팝업이 없으면 바로 취소, 있으면 하나씩 차례로 묻고 답을 돌려준다', async () => {
  assert.equal(await confirmDialog({ title: '없음' }), false)
  const seen: (string | null)[] = []
  const off = subscribeConfirm((r: { id: number; title: string } | null) => seen.push(r?.title ?? null))
  const a = confirmDialog({ title: 'A' }), b = confirmDialog({ title: 'B' })
  let current: { id: number } | null = null
  const off2 = subscribeConfirm((r: { id: number } | null) => { current = r })
  answerConfirm(current!.id, true)
  answerConfirm(current!.id, false)
  assert.deepEqual([await a, await b], [true, false])
  assert.deepEqual(seen, [null, 'A', 'B', null])
  off(); off2()
})

test('제목·본문·긴 목록·위험 버튼을 그린다', () => {
  const html = renderToStaticMarkup(React.createElement(ConfirmView, {
    request: { id: 1, title: '작업 단위 되돌리기', message: '되돌릴까요?', details: ['a.ts', 'b.ts'], confirmLabel: '되돌리기', danger: true, resolve: () => undefined },
    onAnswer: () => undefined
  }))
  assert.match(html, /role="alertdialog"/)
  assert.match(html, /<h3[^>]*>작업 단위 되돌리기<\/h3>/)
  assert.match(html, /class="confirm-details mono"[^>]*><li>a\.ts<\/li><li>b\.ts<\/li>/)
  assert.match(html, /class="confirm-danger"[^>]*>되돌리기/)
  assert.match(html, />취소</)
})

test('맡은 renderer 화면에 window.confirm이 남지 않는다', () => {
  const dir = join(__dirname, '../src/renderer/src/components')
  for (const f of ['GitPanel.tsx', 'RuleChat.tsx', 'RulesSettings.tsx', 'WorkerRules.tsx']) {
    assert.ok(statSync(join(dir, f)).isFile())
    assert.doesNotMatch(readFileSync(join(dir, f), 'utf8'), /window\.confirm/, f)
  }
  assert.ok(readdirSync(dir).includes('ConfirmDialog.tsx'))
})

test('src 전체에 window.confirm·SDK 설치 외 showMessageBox가 남지 않는다', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap(n => statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)])
  const src = join(__dirname, '../src')
  const sdkInstall = join(src, 'main/sdk/index.ts')
  for (const f of walk(src).filter(f => /\.tsx?$/.test(f))) {
    const code = readFileSync(f, 'utf8')
    assert.doesNotMatch(code, /window\.confirm\(/, f)
    // 창 없이 트레이로 시작하는 경우에도 SDK 설치 동의와 실패 후 재설치를 물을 수 있어야 한다.
    if (f !== sdkInstall) assert.doesNotMatch(code, /showMessageBox/, f)
  }
})

test('본체 확인: 창에 요청을 보내고 답을 받으며, 창 없음·닫힘·시간 초과는 취소', async () => {
  const { createMainConfirm } = await import('../src/main/confirm')
  const { EventEmitter } = await import('node:events')
  const sent: { id: string; title: string }[] = []
  const makeWin = () => Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents: { send: (_c: string, p: { id: string; title: string }) => { sent.push(p) } } })
  let win: ReturnType<typeof makeWin> | null = makeWin()
  const c = createMainConfirm(() => win, 50)
  const yes = c.ask({ title: '가' }); c.answer(sent[0].id, true); assert.equal(await yes, true)
  const closed = c.ask({ title: '나' }); win.emit('closed'); assert.equal(await closed, false)
  c.answer(sent[1].id, true) // 끝난 요청 답은 무시
  assert.equal(await c.ask({ title: '다' }), false) // 시간 초과
  assert.equal(win.listenerCount('closed'), 0)
  win = null
  assert.equal(await c.ask({ title: '라' }), false)
})

test('방향키는 활성 버튼만 순환하고 Enter는 선택, Esc는 취소한다', () => {
  const ownerDocument = { activeElement: {} }
  const button = () => ({ disabled: false, focus() { ownerDocument.activeElement = this } })
  const cancel = button(), always = button(), ok = button()
  const answers: boolean[][] = []
  const currentTarget = { ownerDocument, querySelectorAll(selector: string) {
    assert.equal(selector, 'button:enabled')
    return [cancel, always, ok].filter(b => !b.disabled)
  } }
  const press = (key: string) => {
    let handled = false
    confirmKeyDown({ key, currentTarget, preventDefault() { handled = true }, stopPropagation() {} },
      (...values: boolean[]) => answers.push(values), cancel, always, ok)
    return handled
  }
  assert.equal(press('ArrowDown'), false)
  press('Enter')
  assert.deepEqual(answers, [])
  cancel.focus()
  press('Enter')
  press('ArrowRight'); press('Enter')
  press('ArrowDown'); press('Enter')
  always.disabled = true
  press('ArrowLeft'); assert.equal(ownerDocument.activeElement, cancel)
  press('ArrowUp'); assert.equal(ownerDocument.activeElement, ok)
  press('Escape')
  assert.deepEqual(answers, [[false], [true, true], [true], [false]])
})
