import './helpers/i18n'
// 여러 창: 창 목록·이벤트 보내기·닫기 정리(권한 창·터미널)·두 번째 실행 = 새 창
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { WindowRegistry, type RoutedWindow } from '../src/main/windowRegistry'
import { PermissionQueue } from '../src/main/permission'
import { Terminals, type PtyLike } from '../src/main/terminal'
import { claimSingleInstance } from '../src/main/singleInstance'
import { WindowRoles } from '../src/main/window'
import type { PermissionRequest } from '../src/main/adapters/types'
import { fixture } from './fakes'

class FakeWin implements RoutedWindow {
  static next = 1
  readonly id = FakeWin.next++
  focused = false; destroyed = false; minimized = false
  actions: string[] = []
  sent: { channel: string; payload: unknown }[] = []
  webContents = { id: this.id + 1000, send: (channel: string, payload: unknown) => { this.sent.push({ channel, payload }) } }
  isDestroyed() { return this.destroyed }
  isFocused() { return this.focused }
  isMinimized() { return this.minimized }
  restore() { this.actions.push('restore'); this.minimized = false }
  show() { this.actions.push('show') }
  focus() { this.actions.push('focus') }
}

test('opening a project already shown in another window focuses that window, no takeover', () => {
  const reg = new WindowRegistry<FakeWin>()
  const a = new FakeWin(), b = new FakeWin()
  reg.add(a, true); reg.add(b)
  assert.equal(reg.setProject(a, 'A', true), undefined)
  assert.equal(reg.setProject(b, 'B', true), undefined)
  a.minimized = true
  assert.equal(reg.setProject(b, 'A', true), a)
  assert.deepEqual(a.actions, ['restore', 'show', 'focus'])
  assert.equal(reg.projectOf(b), 'B')
  assert.deepEqual(reg.windowsFor('A'), [a])
  // 기본 모드 작업 폴더(공유)는 여러 창이 같이 보일 수 있다
  assert.equal(reg.setProject(b, 'A', false), undefined)
  assert.deepEqual(reg.windowsFor('A'), [a, b])
  assert.equal(reg.ownedProject(b), null); assert.equal(reg.ownedProject(a), 'A')
  assert.equal(reg.restores(a), true); assert.equal(reg.restores(b), false)
  assert.equal(reg.fromSender({ id: b.webContents.id }), b)
})

test('events go only to the project window; unknown project and app-wide events go to all', () => {
  const reg = new WindowRegistry<FakeWin>()
  const a = new FakeWin(), b = new FakeWin()
  reg.add(a); reg.add(b)
  reg.setProject(a, 'A', true); reg.setProject(b, 'B', true)
  reg.sendToProject('B', 'chat', 1)
  assert.equal(a.sent.length, 0); assert.deepEqual(b.sent, [{ channel: 'chat', payload: 1 }])
  reg.sendToProject(undefined, 'chat', 2)
  reg.broadcast('accounts', 3)
  assert.deepEqual(a.sent.map(x => x.payload), [2, 3]); assert.deepEqual(b.sent.map(x => x.payload), [1, 2, 3])
  b.destroyed = true
  reg.broadcast('accounts', 4)
  assert.equal(b.sent.length, 3)
  reg.remove(b)
  assert.deepEqual(reg.all(), [a])
})

test('permission target: project window, else focused, else last focused window', () => {
  const reg = new WindowRegistry<FakeWin>()
  const a = new FakeWin(), b = new FakeWin(), c = new FakeWin()
  reg.add(a); reg.add(b); reg.add(c)
  reg.setProject(a, 'A', true)
  assert.equal(reg.targetFor('A'), a)
  b.focused = true
  assert.equal(reg.targetFor('Z'), b)
  b.focused = false
  reg.markFocused(c); reg.markFocused(b)
  assert.equal(reg.targetFor(undefined), b)
  reg.remove(b)
  assert.equal(reg.targetFor('Z'), c)
})

const request = (id: string, sessionId: string): PermissionRequest => ({ id, provider: 'claude', accountId: 'acc', sessionId, kind: 'command', tool: 'Bash', detail: 'echo hi', raw: {} })

test('permission prompts show per window; closing one window denies only its prompts', async () => {
  const shown: [string | null, number | undefined][] = []
  const windowOf: Record<string, number> = { s1: 1, s2: 2 }
  const queue = new PermissionQueue((r, target) => shown.push([r?.id ?? null, target]), 60_000, r => windowOf[r.sessionId])
  const p1 = queue.request(request('r1', 's1')), p2 = queue.request(request('r2', 's2')), p3 = queue.request(request('r3', 's1'))
  // 창마다 첫 요청이 바로 보인다(다른 창의 요청을 기다리지 않는다)
  assert.deepEqual(shown, [['r1', 1], ['r2', 2]])
  assert.equal(queue.current(1)?.id, 'r1'); assert.equal(queue.current(2)?.id, 'r2')
  queue.denyTarget(1, 'window closed')
  assert.equal(await p1, 'deny'); assert.equal(await p3, 'deny')
  assert.equal(queue.current(1), null); assert.equal(queue.current(2)?.id, 'r2')
  queue.answer('r2', 'allow')
  assert.equal(await p2, 'allow')
  assert.deepEqual(shown.at(-1), [null, 2])
})

test('permission without a window target is shown to any window and answerable', async () => {
  const queue = new PermissionQueue(() => undefined, 60_000, () => undefined)
  const p = queue.request(request('r9', 'x'))
  assert.equal(queue.current(5)?.id, 'r9')
  queue.answer('r9', 'deny')
  assert.equal(await p, 'deny')
})

test('closing a window re-shows a prompt with no window target to the remaining windows', async () => {
  const shown: [string | null, number | undefined][] = []
  const queue = new PermissionQueue((r, target) => shown.push([r?.id ?? null, target]), 60_000, r => r.sessionId === 's1' ? 1 : undefined)
  const p1 = queue.request(request('r1', 's1')), p2 = queue.request(request('r2', 'unknown'))
  queue.denyTarget(1, 'window closed')
  assert.equal(await p1, 'deny')
  assert.deepEqual(shown.at(-1), ['r2', undefined])
  queue.answer('r2', 'deny'); assert.equal(await p2, 'deny')
})

test('terminal output goes to its window; closing a window closes only its terminals', async () => {
  const sent: [string, number | undefined][] = []
  const ptys: { pid: number; data?: (d: string) => void; killed: boolean }[] = []
  const factory = (): PtyLike => {
    const p = { pid: 100 + ptys.length, killed: false } as { pid: number; data?: (d: string) => void; killed: boolean }
    ptys.push(p)
    return { pid: p.pid, onData(cb) { p.data = cb }, onExit() {}, write() {}, resize() {}, kill() { p.killed = true } }
  }
  const t = new Terminals((e, owner) => sent.push([e.terminalId, owner]), factory, async () => {}, () => false)
  const one = t.open({ file: 'x', args: [], cwd: '.', env: {}, label: 'shell', owner: 1 })
  const two = t.open({ file: 'x', args: [], cwd: '.', env: {}, label: 'shell', owner: 2 })
  ptys[0].data!('a'); ptys[1].data!('b')
  assert.deepEqual(sent, [[one, 1], [two, 2]])
  await t.closeOwned(1)
  assert.equal(t.has(one), false); assert.equal(t.has(two), true)
  assert.equal(ptys[0].killed, true); assert.equal(ptys[1].killed, false)
  await t.closeAll()
})

test('second launch shows the existing window; a new window does not restore the project', () => {
  const reg = new WindowRegistry<FakeWin>()
  const listeners: ((event: unknown, argv: string[]) => void)[] = []
  const app = { requestSingleInstanceLock: () => true, exit: () => undefined, on: (_e: 'second-instance', l: (event: unknown, argv: string[]) => void) => { listeners.push(l) } }
  reg.add(new FakeWin(), true)
  let shown = 0
  claimSingleInstance(app, () => { shown++ }, () => undefined)
  listeners[0]({}, [])
  assert.equal(shown, 1); assert.equal(reg.all().length, 1)
  reg.add(new FakeWin())
  assert.equal(reg.restores(reg.all()[1]), false)
})

class ModeWin extends EventEmitter {
  bounds = { x: 0, y: 0, width: 0, height: 0 }; pinned = false
  getBounds() { return this.bounds } setBounds(b: typeof this.bounds) { this.bounds = b }
  setMinimumSize() {} setAlwaysOnTop(v: boolean) { this.pinned = v } unmaximize() {}
  isMaximized() { return false } isMinimized() { return false }
}

test('window role is fixed per window; mains cascade, mini does not move', async () => {
  const f = fixture()
  try {
    const roles = new WindowRoles(f.db, () => [{ x: 0, y: 0, width: 1920, height: 1080 }])
    const mini = new ModeWin(), a = new ModeWin(), b = new ModeWin()
    roles.attach(mini, 'mini'); roles.attach(a, 'main'); roles.attach(b, 'main')
    assert.equal(b.bounds.x, a.bounds.x + 30); assert.equal(mini.bounds.x, a.bounds.x)
    assert.equal(roles.state(b).mode, 'advanced'); assert.equal(roles.state(mini).mode, 'basic')
    assert.equal(mini.bounds.width, 400); assert.equal(b.bounds.width, 1280)
  } finally { await f.cleanup() }
})
