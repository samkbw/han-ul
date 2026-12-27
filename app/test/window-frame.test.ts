import './helpers/i18n'
import { t } from '../src/shared/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FRAME_OPTIONS, controlWindow } from '../src/main/window'

function fakeWin(max = false) {
  const calls: string[] = []
  return { calls, id: 7, minimize: () => calls.push('min'), maximize: () => { max = true; calls.push('max') }, unmaximize: () => { max = false; calls.push('unmax') }, isMaximized: () => max, close: () => calls.push('close') }
}

test('창은 공식 titleBarStyle hidden으로 제목줄을 없앤다', () => {
  assert.deepEqual(FRAME_OPTIONS, { titleBarStyle: 'hidden' })
  assert.match(readFileSync('src/main/index.ts', 'utf8'), /\.\.\.FRAME_OPTIONS/)
})

test('창 버튼은 부른 창에만: 최소화·최대화/복원·닫기', () => {
  const w = fakeWin()
  controlWindow(w, 'minimize'); controlWindow(w, 'toggleMaximize'); controlWindow(w, 'toggleMaximize'); controlWindow(w, 'close')
  assert.deepEqual(w.calls, ['min', 'max', 'unmax', 'close'])
  const other = fakeWin()
  assert.deepEqual(other.calls, [])
  assert.doesNotThrow(() => controlWindow(undefined, 'close'))
})

test('머리줄은 끌기 영역, 버튼·입력은 no-drag, 설정은 창 버튼 바로 앞에 표시', () => {
  const css = readFileSync('src/renderer/src/styles.css', 'utf8')
  assert.match(css, /\.app-header \{[^}]*-webkit-app-region: drag/)
  assert.match(css, /\.app-header button[^{]*\{ -webkit-app-region: no-drag/)
  assert.match(css, /\.window-controls \{[^}]*no-drag/)
  const header = readFileSync('src/renderer/src/components/Header.tsx', 'utf8')
  assert.match(header, /onDoubleClick/)
  assert.match(header, /onWindowFrame/)
  assert.match(header, /<button className="icon-btn" title=\{t\('common:settings'\)\}[\s\S]*?<span className="window-controls">/)
  assert.equal(header.match(/aria-label=\{t\('common:settings'\)\}/g)?.length, 1)
  assert.equal(t('common:settings'), '설정')
  assert.doesNotMatch(readFileSync('src/renderer/src/components/ChatColumn.tsx', 'utf8'), /chat-settings/)
})

test('고급 모드 터미널 버튼은 창 제목줄 대신 작업 영역 종류 탭에 있다', () => {
  const app = readFileSync('src/renderer/src/App.tsx', 'utf8')
  const workspace = readFileSync('src/renderer/src/workspace/Workspace.tsx', 'utf8')
  assert.doesNotMatch(app, /terminal-toggle/)
  assert.match(workspace, /workspace-kinds[\s\S]*?className="terminal-toggle"/)
  assert.match(app, /useShortcut\('terminal'/)
})
