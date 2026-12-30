import './helpers/i18n'
// 창 역할(미니 창 하나·본창 여러 개): 역할별 위치·최대화 기억, 실행할 때 열 창, 트레이·다시 실행·✕ 대상
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { WindowRoles, LOGIN_FLAG, launchRole, trayToggle, windowToBring, closeDecision, kindMode } from '../src/main/window'
import { readSetting, saveSetting } from '../src/main/store/settings'
import { clampPanes, fitPanes } from '../src/shared/panes'
import { fixture } from './fakes'

class Win extends EventEmitter {
  bounds = { x: 0, y: 0, width: 0, height: 0 }; max = false; visible = false; pinned = false; actions: string[] = []
  getBounds() { return this.bounds } setBounds(b: typeof this.bounds) { this.bounds = b }
  setMinimumSize() {} setAlwaysOnTop(v: boolean) { this.pinned = v }
  maximize() { this.max = true; this.visible = true; this.actions.push('maximize') }
  unmaximize() { this.max = false; this.actions.push('unmaximize') }
  show() { this.visible = true; this.actions.push('show') }
  isMaximized() { return this.max } isMinimized() { return false } isVisible() { return this.visible }
}
const displays = () => [{ x: 0, y: 0, width: 1920, height: 1080 }]
const shut = (w: Win) => { w.emit('close'); w.emit('closed') }

test('main window maximized on close -> next main shows maximized; normal bounds kept', async () => {
  const f = fixture()
  try {
    const m1 = new WindowRoles(f.db, displays)
    const a = new Win(); m1.attach(a, 'main'); m1.show(a)
    assert.deepEqual(a.actions, ['show'])
    a.setBounds({ x: 100, y: 100, width: 900, height: 700 }); shut(a)
    const b = new Win(); m1.attach(b, 'main'); m1.show(b)
    assert.equal(b.bounds.width, 900)
    b.maximize(); shut(b)
    assert.equal(readSetting(f.db, 'window.maximized.advanced'), '1')
    const m2 = new WindowRoles(f.db, displays)
    const c = new Win(); m2.attach(c, 'main')
    assert.equal(c.bounds.width, 900)
    m2.show(c)
    assert.deepEqual(c.actions, ['maximize'])
    c.unmaximize(); shut(c)
    assert.equal(readSetting(f.db, 'window.maximized.advanced'), '0')
  } finally { await f.cleanup() }
})

test('roles are fixed per window: mini basic+pinned, main advanced, bounds per role, mains cascade', async () => {
  const f = fixture()
  try {
    const m = new WindowRoles(f.db, displays)
    const mini = new Win(), a = new Win(), b = new Win()
    m.attach(mini, 'mini'); m.attach(a, 'main'); m.attach(b, 'main')
    assert.equal(m.state(mini).mode, 'basic'); assert.equal(m.state(a).mode, 'advanced'); assert.equal(m.kindOf(b), 'main')
    assert.equal(mini.bounds.width, 400); assert.equal(a.bounds.width, 1280); assert.equal(b.bounds.x, a.bounds.x + 30)
    m.setPinned(true); assert.equal(mini.pinned, true); assert.equal(a.pinned, false)
    mini.bounds = { x: 10, y: 20, width: 410, height: 690 }
    mini.emit('close') // 미니 ✕는 숨김: 위치는 저장, 역할은 그대로
    assert.equal(m.kindOf(mini), 'mini')
    assert.deepEqual(JSON.parse(readSetting(f.db, 'window.bounds.basic')!), { x: 10, y: 20, width: 410, height: 690 })
    mini.emit('closed'); assert.equal(m.kindOf(mini), undefined)
    const room = new Win(); m.attach(room, 'room'); assert.equal(m.state(room).mode, 'basic'); assert.equal(room.pinned, false)
    assert.equal(kindMode('room'), 'basic')
  } finally { await f.cleanup() }
})

test('window settings: defaults, open-on-launch migration from old start mode (not deleted)', async () => {
  const f = fixture()
  try {
    const m = new WindowRoles(f.db, displays)
    const s = m.state()
    assert.equal(s.openOnLaunch, 'main'); assert.equal(s.launchAtLogin, true); assert.equal(s.loginShowMini, false); assert.equal(m.setLoginShowMini(true).loginShowMini, true); assert.equal(s.closeAction, 'tray')
    saveSetting(f.db, 'window.startMode', 'advanced'); assert.equal(m.openOnLaunch(), 'main')
    saveSetting(f.db, 'window.startMode', 'last'); assert.equal(m.openOnLaunch(), 'mini')
    saveSetting(f.db, 'window.startMode', 'basic'); assert.equal(m.openOnLaunch(), 'mini')
    saveSetting(f.db, 'window.startMode', 'advanced')
    assert.equal(m.setOpenOnLaunch('mini').openOnLaunch, 'mini')
    assert.equal(readSetting(f.db, 'window.startMode'), 'advanced')
    assert.throws(() => m.setOpenOnLaunch('basic' as never))
    assert.equal(m.setLaunchAtLogin(false).launchAtLogin, false)
    assert.equal(m.setCloseAction('quit').closeAction, 'quit')
    assert.throws(() => m.setCloseAction('x' as never))
  } finally { await f.cleanup() }
})

test('startup choice: login launch is tray only (mini if set), otherwise the chosen window', () => {
  assert.equal(launchRole(['han-ul.exe', LOGIN_FLAG], 'main', false), null)
  assert.equal(launchRole(['han-ul.exe', LOGIN_FLAG], 'main', true), 'mini')
  assert.equal(launchRole(['han-ul.exe', LOGIN_FLAG], 'mini', false), null)
  assert.equal(launchRole(['han-ul.exe'], 'main', false), 'main')
  assert.equal(launchRole(['han-ul.exe'], 'mini', true), 'mini')
})

test('tray toggle target, second-instance/bring target, close decision', () => {
  assert.equal(trayToggle(undefined), 'create')
  assert.equal(trayToggle({ isVisible: () => true, isMinimized: () => false }), 'hide')
  assert.equal(trayToggle({ isVisible: () => false, isMinimized: () => false }), 'show')
  assert.equal(trayToggle({ isVisible: () => true, isMinimized: () => true }), 'show')
  assert.equal(windowToBring('mini', 'M', ['A', 'B']), 'M')
  assert.equal(windowToBring('main', 'M', ['A', 'B']), 'A')
  assert.equal(windowToBring('main', 'M', []), undefined)
  assert.equal(windowToBring('mini', undefined, ['A']), undefined)
  assert.equal(closeDecision('mini', true, 'tray', false), 'hide')
  assert.equal(closeDecision('main', false, 'tray', false), 'close')
  assert.equal(closeDecision('main', false, 'quit', false), 'quit')
  assert.equal(closeDecision('mini', true, 'quit', false), 'hide')
  assert.equal(closeDecision(undefined, true, 'tray', false), 'close')
  assert.equal(closeDecision('mini', false, 'tray', true), 'close')
})

test('pane widths return to chosen widths when window grows', () => {
  const chosen = clampPanes({ sidebar: 300, chat: 600 })
  const small = fitPanes(chosen, 1000)
  assert.ok(small.chat < 600)
  assert.deepEqual(fitPanes(chosen, 1900), { sidebar: 300, chat: 600 })
})

test('a window across two displays returns to the display Electron says it mostly covered', async () => {
  const f = fixture()
  try {
    const left = { x: 0, y: 0, width: 1920, height: 1080 }, right = { ...left, x: 1920 }
    const roles = new WindowRoles(f.db, () => [left, right], bounds => bounds.x + bounds.width / 2 < 1920 ? left : right)
    const a = new Win(); roles.attach(a, 'main'); a.setBounds({ x: 1919, y: 50, width: 1200, height: 800 }); shut(a)
    const b = new Win(); roles.attach(b, 'main')
    assert.deepEqual(b.bounds, { x: 1920, y: 50, width: 1200, height: 800 })
  } finally { await f.cleanup() }
})

test('작업 관리자에서 끄면 화면만 꺼지고 내부 설정은 유지된다', async () => {
  const f = fixture()
  try {
    let reads = 0
    const roles = new WindowRoles(f.db, displays, undefined, () => { reads++; return false })
    assert.equal(roles.state().launchAtLogin, true)
    assert.equal(reads, 0)
    assert.equal(roles.forDisplay(roles.state()).launchAtLogin, false)
    assert.equal(reads, 1)
  } finally { await f.cleanup() }
})
